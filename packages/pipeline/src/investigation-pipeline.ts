import type {
  EvidenceSpan,
  InvestigationInput,
  InvestigationReport,
  PipelineError,
  PipelineRun,
  PipelineStageName,
  StageExecutionRecord,
  StatementFramingAssessment,
} from '@ghostwriter/core';
import type { IDatabaseClient } from '@ghostwriter/db';
import {
  createSearchProvider,
  GeminiLLMProvider,
  type IContentFetchProvider,
  type ILLMProvider,
  type ISearchProvider,
  SafeContentFetchProvider,
  ProviderBudgetCoordinator,
  type SharedProviderLimiter,
  CoordinatedLLMProvider,
  type ProviderBudgetTelemetry,
  GeminiRateLimitError,
  BudgetReservedError,
  BudgetExhaustedError,
  InvestigationTimeoutError,
  DEFAULT_PRODUCTION_BUDGET_CONFIG,
} from '@ghostwriter/providers';
import { ClaimExtractionStage } from './stages/claim-extraction';
import { ClaimRelationshipAnalysisStage } from './stages/claim-relationship-analysis';
import {
  ClaimSourceComparisonStage,
  type ClaimSourceComparisonMetrics,
  type SafeComparisonDiagnostic,
} from './stages/claim-source-comparison';
import { DeterministicVerificationStage } from './stages/deterministic-verification';
import { EvidenceCollectionStage } from './stages/evidence-collection';
import { InputIngestionStage } from './stages/input-ingestion';
import { MissingContextDetectionStage } from './stages/missing-context-detection';
import { ReportReconstructionStage } from './stages/report-reconstruction';
import { SourceDiscoveryStage } from './stages/source-discovery';
import { SourceQualityAnalysisStage } from './stages/source-quality-analysis';
import { StatementFramingStage } from './stages/statement-framing';
import { persistInvestigation } from './persistence';

export interface InvestigationPipelineOptions {
  llmProvider?: ILLMProvider;
  searchProvider?: ISearchProvider;
  fetchProvider?: IContentFetchProvider;
  dbClient?: IDatabaseClient;
  maxCandidatesPerClaim?: number;
  fetchTimeoutMs?: number;
  comparisonConcurrency?: number;
  maxComparisonsPerClaim?: number;
  budgetCoordinator?: ProviderBudgetCoordinator;
  sharedLimiter?: SharedProviderLimiter;
  investigationTimeoutMs?: number;
  requestPacingMs?: number;
  maxRetries?: number;
  maxTotalBudget?: number;
  protectedComparisonBudget?: number;
  reservedForFraming?: number;
  maxRequestsPerWindow?: number;
  rollingWindowMs?: number;
}

export interface InvestigationExecutionResult {
  investigationId: string;
  statement: string;
  report: InvestigationReport;
  persisted: boolean;
  persistenceStatus: 'PERSISTED' | 'TRANSIENT_NON_PERSISTED' | 'PERSISTENCE_FAILED';
  pipelineRun: PipelineRun;
  diagnostics?: SafeComparisonDiagnostic[];
  comparisonMetrics?: ClaimSourceComparisonMetrics;
  statementFraming?: StatementFramingAssessment;
  providerTelemetry?: ProviderBudgetTelemetry;
}

export interface InvestigationRunOptions {
  signal?: AbortSignal;
  deadlineMs?: number;
  budgetCoordinator?: ProviderBudgetCoordinator;
  metadata?: Record<string, unknown>;
}

export class InvestigationPipeline {
  private llmProvider: ILLMProvider;
  private searchProvider: ISearchProvider;
  private fetchProvider: IContentFetchProvider;
  private dbClient?: IDatabaseClient;
  private maxCandidatesPerClaim: number;
  private fetchTimeoutMs: number;
  private comparisonConcurrency?: number;
  private maxComparisonsPerClaim?: number;
  private budgetCoordinator?: ProviderBudgetCoordinator;

  constructor(options: InvestigationPipelineOptions = {}) {
    const rawLlm = options.llmProvider ?? new GeminiLLMProvider();
    if (rawLlm instanceof CoordinatedLLMProvider) {
      this.llmProvider = rawLlm;
      this.budgetCoordinator = rawLlm.getCoordinator();
    } else if (options.budgetCoordinator) {
      this.budgetCoordinator = options.budgetCoordinator;
      this.llmProvider = this.budgetCoordinator.wrapProvider(rawLlm);
    } else {
      const isMock = rawLlm.name === 'mock-llm';
      this.budgetCoordinator = new ProviderBudgetCoordinator({
        maxConcurrency:
          options.comparisonConcurrency ?? DEFAULT_PRODUCTION_BUDGET_CONFIG.maxConcurrency,
        minIntervalMs: isMock
          ? 0
          : (options.requestPacingMs ?? DEFAULT_PRODUCTION_BUDGET_CONFIG.minIntervalMs),
        maxRetries: isMock
          ? (options.maxRetries ?? 0)
          : (options.maxRetries ?? DEFAULT_PRODUCTION_BUDGET_CONFIG.maxRetries),
        baseDelayMs: isMock ? 0 : DEFAULT_PRODUCTION_BUDGET_CONFIG.baseDelayMs,
        maxDelayMs: DEFAULT_PRODUCTION_BUDGET_CONFIG.maxDelayMs,
        sleepFn: isMock ? () => Promise.resolve() : undefined,
        deadlineMs: options.investigationTimeoutMs
          ? Date.now() + options.investigationTimeoutMs
          : isMock
            ? undefined
            : Date.now() + DEFAULT_PRODUCTION_BUDGET_CONFIG.investigationTimeoutMs,
        maxTotalBudget:
          options.maxTotalBudget !== undefined
            ? options.maxTotalBudget
            : isMock
              ? undefined
              : DEFAULT_PRODUCTION_BUDGET_CONFIG.maxTotalBudget,
        protectedComparisonBudget:
          options.protectedComparisonBudget ??
          DEFAULT_PRODUCTION_BUDGET_CONFIG.protectedComparisonBudget,
        reservedForFraming:
          options.reservedForFraming ?? DEFAULT_PRODUCTION_BUDGET_CONFIG.reservedForFraming,
        maxRequestsPerWindow:
          options.maxRequestsPerWindow !== undefined
            ? options.maxRequestsPerWindow
            : isMock
              ? undefined
              : DEFAULT_PRODUCTION_BUDGET_CONFIG.maxRequestsPerWindow,
        rollingWindowMs:
          options.rollingWindowMs ?? DEFAULT_PRODUCTION_BUDGET_CONFIG.rollingWindowMs,
        sharedLimiter: options.sharedLimiter,
      });
      this.llmProvider = this.budgetCoordinator.wrapProvider(rawLlm);
    }

    this.searchProvider = options.searchProvider ?? createSearchProvider();
    this.fetchProvider = options.fetchProvider ?? new SafeContentFetchProvider();
    this.dbClient = options.dbClient;
    this.maxCandidatesPerClaim = options.maxCandidatesPerClaim ?? 5;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? 15000;
    this.comparisonConcurrency = options.comparisonConcurrency;
    this.maxComparisonsPerClaim = options.maxComparisonsPerClaim;
  }

  async runInvestigation(
    inputOrStatement: string | InvestigationInput,
    runOptions: InvestigationRunOptions = {},
  ): Promise<InvestigationExecutionResult> {
    if (this.llmProvider instanceof CoordinatedLLMProvider) {
      this.llmProvider.setSignal(runOptions.signal);
    }
    const investigationId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const startEpoch = Date.now();
    const startTime = new Date(startEpoch).toISOString();

    const assertWithinDeadlineBudget = () => {
      if (runOptions.signal?.aborted) {
        const deadlineErr = new Error(
          'Investigation execution was aborted due to deadline or cancellation.',
        );
        deadlineErr.name = 'InvestigationDeadlineExceededError';
        throw deadlineErr;
      }
      if (runOptions.deadlineMs) {
        const elapsed = Date.now() - startEpoch;
        if (elapsed >= runOptions.deadlineMs) {
          const deadlineErr = new Error(
            `Investigation exceeded allocated deadline of ${runOptions.deadlineMs}ms.`,
          );
          deadlineErr.name = 'InvestigationDeadlineExceededError';
          throw deadlineErr;
        }
      }
    };

    let input: InvestigationInput;
    if (typeof inputOrStatement === 'string') {
      input = {
        id: crypto.randomUUID(),
        type: 'text',
        rawContent: inputOrStatement,
        origin: 'USER_INPUT',
        receivedAt: startTime,
      };
    } else {
      input = inputOrStatement;
    }

    const stageHistory: StageExecutionRecord[] = [];
    const pipelineRun: PipelineRun = {
      id: runId,
      investigationId,
      stageHistory,
      isCompleted: false,
      hasFailed: false,
      createdAt: startTime,
      updatedAt: startTime,
    };

    const recordStage = async <T>(
      stageName: PipelineStageName,
      fn: () => Promise<T>,
    ): Promise<T> => {
      assertWithinDeadlineBudget();
      pipelineRun.currentStage = stageName;
      pipelineRun.updatedAt = new Date().toISOString();
      const stageStart = new Date().toISOString();

      const stageRecord: StageExecutionRecord = {
        stage: stageName,
        status: 'RUNNING',
        startedAt: stageStart,
      };
      stageHistory.push(stageRecord);

      try {
        const result = await fn();
        assertWithinDeadlineBudget();
        stageRecord.status = 'COMPLETED';
        stageRecord.completedAt = new Date().toISOString();
        return result;
      } catch (err: unknown) {
        stageRecord.status = 'FAILED';
        stageRecord.completedAt = new Date().toISOString();
        const pipelineError: PipelineError = {
          stage: stageName,
          errorCode: 'STAGE_EXECUTION_FAILED',
          errorMessage: err instanceof Error ? err.message : String(err),
          isRetryable: false,
          occurredAt: new Date().toISOString(),
        };
        stageRecord.error = pipelineError;
        pipelineRun.hasFailed = true;
        pipelineRun.fatalError = pipelineError;
        throw err;
      }
    };

    // Stage 1: Input Ingestion
    const inputStage = new InputIngestionStage();
    const { document } = await recordStage('INPUT_INGESTION', async () =>
      inputStage.execute({ input }),
    );

    // Stage 2: Claim Extraction
    if (this.llmProvider instanceof CoordinatedLLMProvider) {
      this.llmProvider.setPriority('PRELIMINARY');
    }
    const claimStage = new ClaimExtractionStage(this.llmProvider);
    const { claims } = await recordStage('CLAIM_EXTRACTION', async () =>
      claimStage.executeStage({
        documentId: document.id,
        rawContent: document.rawContent,
      }),
    );

    // Stage 3: Claim Relationship Analysis
    const relationshipStage = new ClaimRelationshipAnalysisStage(this.llmProvider);
    const { relationships } = await recordStage('CLAIM_RELATIONSHIP_ANALYSIS', async () =>
      relationshipStage.executeStage({
        documentId: document.id,
        claims,
      }),
    );

    // Stage 4: Source Discovery
    const discoveryStage = new SourceDiscoveryStage(this.llmProvider, this.searchProvider);
    const { candidates } = await recordStage('SOURCE_DISCOVERY', async () =>
      discoveryStage.executeStage(
        {
          claimIds: claims.map((c) => c.id),
          claims,
          statement: document.rawContent,
          maxCandidatesPerClaim: this.maxCandidatesPerClaim,
        },
        {
          signal: runOptions.signal,
          deadlineEpochMs: runOptions.deadlineMs ? startEpoch + runOptions.deadlineMs : undefined,
        },
      ),
    );

    // Stage 5: Evidence Collection
    const collectionStage = new EvidenceCollectionStage(this.fetchProvider);
    const candidateUrls = candidates.map((c) => c.candidateUrl);
    const remainingBeforeFetch = runOptions.deadlineMs
      ? Math.max(0, runOptions.deadlineMs - (Date.now() - startEpoch))
      : undefined;
    const fetchTimeout = remainingBeforeFetch
      ? Math.max(500, Math.min(this.fetchTimeoutMs, remainingBeforeFetch - 2000))
      : this.fetchTimeoutMs;
    const { sources } = await recordStage('EVIDENCE_COLLECTION', async () =>
      collectionStage.executeStage({
        candidateUrls,
        timeoutMs: fetchTimeout,
        candidates,
      }),
    );

    // Stage 6: Source Quality & Lineage Analysis
    const qualityStage = new SourceQualityAnalysisStage();
    await recordStage('SOURCE_QUALITY_ANALYSIS', async () =>
      qualityStage.executeStage({ sources }),
    );

    // Stage 7: Claim-Source Comparison
    if (this.llmProvider instanceof CoordinatedLLMProvider) {
      this.llmProvider.setPriority('COMPARISON');
    }
    const comparisonStage = new ClaimSourceComparisonStage(
      this.llmProvider,
      collectionStage.snapshotsBySourceId,
      {
        concurrency: this.comparisonConcurrency,
        maxComparisonsPerClaim: this.maxComparisonsPerClaim,
        budgetCoordinator: this.budgetCoordinator,
      },
    );
    const { comparisons } = await recordStage('CLAIM_SOURCE_COMPARISON', async () => {
      const output = await comparisonStage.executeStage({
        claims,
        sources,
        candidates,
      });

      // Check if all attempted comparisons failed due to technical provider issues
      const { attemptedComparisons, successfulComparisons, failedComparisons, failureReasons } =
        comparisonStage.metrics;

      if (
        sources.length > 0 &&
        attemptedComparisons > 0 &&
        successfulComparisons === 0 &&
        failedComparisons > 0
      ) {
        const primaryReason = failureReasons[0]?.error ?? 'Upstream AI provider unavailable';
        throw new Error(
          `All ${failedComparisons} evidence comparison(s) failed due to upstream AI provider errors: ${primaryReason}`,
        );
      }

      return output;
    });

    // Stage 8: Missing Context Detection
    const gapStage = new MissingContextDetectionStage();
    const { contextGaps } = await recordStage('MISSING_CONTEXT_DETECTION', async () =>
      gapStage.executeStage({
        claims,
        comparisons,
        sources,
      }),
    );

    // Collect all candidate spans from comparisons
    const candidateSpans: EvidenceSpan[] = [];
    for (const comp of comparisons) {
      candidateSpans.push(...comp.matchedSpans);
      candidateSpans.push(...comp.omittedOriginalSpans);
    }

    // Convert snapshots map to plain record
    const snapshotsRecord: Record<string, string> = {};
    for (const [k, v] of collectionStage.snapshotsBySourceId.entries()) {
      snapshotsRecord[k] = v;
    }

    // Stage 9: Deterministic Verification
    const verificationStage = new DeterministicVerificationStage();
    const verificationResult = await recordStage('DETERMINISTIC_VERIFICATION', async () =>
      verificationStage.executeExtendedStage({
        spans: candidateSpans,
        snapshotsBySourceId: snapshotsRecord,
        comparisons,
        claims,
        sources,
        statement: document.rawContent,
      }),
    );

    const verifiedSpans = candidateSpans.filter((s) =>
      verificationResult.verifications.some(
        (v) =>
          v.spanId === s.id &&
          (v.status === 'EXACT_MATCH_VERIFIED' || v.status === 'NORMALIZED_MATCH_VERIFIED'),
      ),
    );

    const hasResolvableVerdict = verificationResult.updatedClaims.some(
      (c) =>
        c.factualStatus === 'FACTUALLY_ACCURATE' ||
        c.factualStatus === 'FACTUALLY_INACCURATE' ||
        c.factualStatus === 'PARTIALLY_ACCURATE',
    );
    const allClaimsUnverifiable =
      verificationResult.updatedClaims.length === 0 ||
      verificationResult.updatedClaims.every((c) => c.factualStatus === 'UNVERIFIABLE');

    // Evidence sufficiency reflects whether evidence actually available to the final verdict
    // is adequate to substantiate conclusions, not merely raw source count or verified quotation count.
    const hasSufficientEvidence =
      verificationResult.citations.length > 0 && hasResolvableVerdict && !allClaimsUnverifiable;

    // Strictly deduplicated unique sources evaluated for claim comparisons
    const atomicSources = sources.filter(
      (s) => !s.isContextual || (s.discoveredForClaimIds && s.discoveredForClaimIds.length > 0),
    );
    const atomicSourceIds = new Set(atomicSources.map((s) => s.id));
    const evaluatedAtomicSourceIds = new Set(
      comparisons.filter((c) => atomicSourceIds.has(c.sourceId)).map((c) => c.sourceId),
    );
    const contextualSources = sources.filter(
      (s) => s.isContextual && (!s.discoveredForClaimIds || s.discoveredForClaimIds.length === 0),
    );
    const contextualSourceIds = new Set(contextualSources.map((s) => s.id));
    const evaluatedContextualSourceIds = new Set(
      comparisons.filter((c) => contextualSourceIds.has(c.sourceId)).map((c) => c.sourceId),
    );
    const evaluatedAllSourceIds = new Set(comparisons.map((c) => c.sourceId));

    const uncertaintyList: string[] = [];
    if (!hasSufficientEvidence) {
      if (sources.length === 0) {
        uncertaintyList.push(
          'No accessible, relevant evidence sources could be discovered or retrieved.',
        );
      } else if (evaluatedAllSourceIds.size === 0 || comparisons.length === 0) {
        uncertaintyList.push(
          'Evidence evaluation could not be completed within the allocated provider budget. Claims remain unverified.',
        );
      } else if (verificationResult.citations.length === 0) {
        uncertaintyList.push(
          'Retrieved sources did not contain exact verifiable quotations confirming or refuting the claim(s).',
        );
      } else if (!hasResolvableVerdict || allClaimsUnverifiable) {
        uncertaintyList.push(
          'Retrieved citations are inconclusive, disputed, or from unverified sources; insufficient to substantiate a definitive factual determination.',
        );
      }
    }
    if (
      comparisonStage.metrics.failedComparisons > 0 &&
      comparisonStage.metrics.successfulComparisons > 0
    ) {
      uncertaintyList.push(
        `Technical notice: ${comparisonStage.metrics.failedComparisons} of ${comparisonStage.metrics.totalSources} evidence source(s) could not be evaluated due to temporary AI provider unavailability.`,
      );
      if (allClaimsUnverifiable) {
        uncertaintyList.push(
          'Due to upstream provider errors during evidence evaluation, available evidence remained insufficient to verify the claim(s).',
        );
      }
    }
    if (
      comparisonStage.metrics.isBudgetExhausted &&
      comparisonStage.metrics.skippedComparisons > 0
    ) {
      uncertaintyList.push(
        `Coverage notice: ${comparisonStage.metrics.skippedComparisons} candidate comparison(s) were omitted due to budget constraints (${comparisonStage.metrics.attemptedComparisons} comparisons performed, max ${comparisonStage.maxComparisons} per claim).`,
      );
    }
    if (verificationResult.uncertaintyNotes && verificationResult.uncertaintyNotes.length > 0) {
      uncertaintyList.push(...verificationResult.uncertaintyNotes);
    }
    const uncertaintyNotes =
      uncertaintyList.length > 0 ? Array.from(new Set(uncertaintyList)).join(' ') : undefined;

    // Stage 9b: Statement Framing Synthesis with fault isolation
    let statementFraming: StatementFramingAssessment;
    if (comparisons.length === 0) {
      statementFraming = {
        id: crypto.randomUUID(),
        statement: input.rawContent,
        documentId: document.id,
        proposedFraming: 'UNDETERMINED',
        materialImplication:
          'Statement framing could not be determined because factual evidence evaluation was incomplete.',
        evidenceOutcome: 'UNVERIFIED',
        supportingSourceIds: [],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation:
          'Statement framing evaluation omitted because 0 factual source comparisons could be completed within the allocated budget.',
        uncertaintyNotes:
          'Evidence evaluation incomplete; statement-level framing cannot be assessed without grounded factual evidence.',
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: 'INSUFFICIENT',
        contextualConflictDetected: false,
      };
    } else {
      try {
        if (this.llmProvider instanceof CoordinatedLLMProvider) {
          this.llmProvider.setPriority('FRAMING');
        }
        const framingStage = new StatementFramingStage(
          this.llmProvider,
          collectionStage.snapshotsBySourceId,
        );
        const stageOutput = await recordStage('STATEMENT_FRAMING_SYNTHESIS', async () =>
          framingStage.executeStage({
            statement: input.rawContent,
            documentId: document.id,
            claims: verificationResult.updatedClaims,
            sources,
            comparisons: verificationResult.enforcedComparisons,
            verifications: verificationResult.verifications,
          }),
        );
        statementFraming = stageOutput.assessment;
      } catch (stageErr: unknown) {
        console.error(
          JSON.stringify({
            level: 'ERROR',
            event: 'STATEMENT_FRAMING_STAGE_FAILURE',
            error: (stageErr as Error).message,
            investigationId,
          }),
        );
        const err = stageErr as Error;
        const errMsg = err?.message || String(stageErr);
        const isQuotaExceeded =
          stageErr instanceof GeminiRateLimitError ||
          stageErr instanceof BudgetReservedError ||
          stageErr instanceof BudgetExhaustedError ||
          errMsg.includes('429') ||
          errMsg.toLowerCase().includes('rate limit') ||
          errMsg.toLowerCase().includes('quota') ||
          errMsg.toLowerCase().includes('budget') ||
          errMsg.includes('RESOURCE_EXHAUSTED');
        const isTimeout =
          stageErr instanceof InvestigationTimeoutError ||
          err?.name === 'InvestigationDeadlineExceededError' ||
          errMsg.toLowerCase().includes('deadline') ||
          errMsg.toLowerCase().includes('timeout');

        let evidenceOutcome: StatementFramingAssessment['evidenceOutcome'] = 'UNVERIFIED';
        let materialImplication = 'Statement framing undetermined due to processing failure.';
        let uncertaintyNotes = 'Internal stage error during statement framing evaluation.';
        let explanation = `Statement framing synthesis encountered an unexpected stage failure: ${errMsg}`;

        if (isQuotaExceeded) {
          evidenceOutcome = 'PROVIDER_QUOTA_EXCEEDED';
          materialImplication =
            'Statement framing could not be determined due to AI provider quota limits.';
          uncertaintyNotes = 'Provider quota exhausted before framing synthesis could complete.';
          explanation = `Statement framing evaluation omitted due to provider rate limit or quota exhaustion (provider error: ${errMsg}). Atomic claim verdicts remain valid and evidence-grounded.`;
        } else if (isTimeout) {
          evidenceOutcome = 'INVESTIGATION_TIMEOUT';
          materialImplication =
            'Statement framing could not be determined before the investigation deadline expired.';
          uncertaintyNotes =
            'Investigation deadline exceeded before framing synthesis could complete.';
          explanation =
            'Statement framing evaluation omitted due to investigation timeout. Atomic claim verdicts remain valid and evidence-grounded.';
        }

        statementFraming = {
          id: crypto.randomUUID(),
          statement: input.rawContent,
          documentId: document.id,
          proposedFraming: 'UNDETERMINED',
          materialImplication,
          evidenceOutcome,
          supportingSourceIds: Array.from(
            new Set(
              verificationResult.enforcedComparisons
                .filter((c) => c.semanticStance === 'SUPPORTS' || c.comparisonStatus === 'VERIFIED')
                .map((c) => c.sourceId),
            ),
          ),
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation,
          uncertaintyNotes,
          isVerified: false,
          semanticSupportVerified: false,
          contextualCoverageStatus: 'INSUFFICIENT',
          contextualConflictDetected: false,
        };
      } finally {
        if (this.llmProvider instanceof CoordinatedLLMProvider) {
          this.llmProvider.setPriority('NORMAL');
        }
      }
    }

    // Stage 10: Report Reconstruction
    const reportStage = new ReportReconstructionStage();

    const { report } = await recordStage('REPORT_RECONSTRUCTION', async () =>
      reportStage.executeStage({
        inputId: input.id,
        documentId: document.id,
        claims: verificationResult.updatedClaims,
        relationships,
        sources,
        evidenceSpans: verifiedSpans,
        contextGaps,
        verifications: verificationResult.verifications,
        citations: verificationResult.citations,
        timelineEvents: [],
        hasSufficientEvidence,
        uncertaintyNotes,
        statementFraming,
        evidenceCoverage: {
          totalDiscoveredSources: sources.length,
          atomicSourcesCount: atomicSources.length,
          contextualSourcesCount: contextualSources.length,
          evaluatedSources: evaluatedAtomicSourceIds.size,
          totalEvaluatedSources: evaluatedAllSourceIds.size,
          evaluatedContextualSourcesCount: evaluatedContextualSourceIds.size,
          skippedComparisons: comparisonStage.metrics.skippedComparisons,
          isBudgetExhausted: comparisonStage.metrics.isBudgetExhausted,
          perClaimMetrics: comparisonStage.metrics.perClaimMetrics,
        },
      }),
    );

    pipelineRun.isCompleted = true;
    pipelineRun.updatedAt = new Date().toISOString();

    // Stage 11: Persistence
    const persistenceResult = await persistInvestigation(
      {
        investigationId,
        statement: input.rawContent,
        document,
        claims: verificationResult.updatedClaims,
        relationships,
        sources,
        snapshotsBySourceId: collectionStage.snapshotsBySourceId,
        evidenceSpans: verifiedSpans,
        verifications: verificationResult.verifications,
        citations: verificationResult.citations,
        comparisons: verificationResult.enforcedComparisons,
        contextGaps,
        pipelineRun,
        statementFraming,
        metadata: runOptions.metadata,
      },
      this.dbClient,
    );

    return {
      investigationId,
      statement: input.rawContent,
      report,
      persisted: persistenceResult.persisted,
      persistenceStatus: persistenceResult.persistenceStatus,
      pipelineRun,
      diagnostics: comparisonStage.diagnostics,
      comparisonMetrics: comparisonStage.metrics,
      statementFraming,
      providerTelemetry: this.budgetCoordinator?.getTelemetry(),
    };
  }
}
