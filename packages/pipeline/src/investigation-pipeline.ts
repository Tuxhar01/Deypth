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
}

export interface InvestigationRunOptions {
  signal?: AbortSignal;
  deadlineMs?: number;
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

  constructor(options: InvestigationPipelineOptions = {}) {
    this.llmProvider = options.llmProvider ?? new GeminiLLMProvider();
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
      discoveryStage.executeStage({
        claimIds: claims.map((c) => c.id),
        claims,
        statement: document.rawContent,
        maxCandidatesPerClaim: this.maxCandidatesPerClaim,
      }),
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
    const comparisonStage = new ClaimSourceComparisonStage(
      this.llmProvider,
      collectionStage.snapshotsBySourceId,
      {
        concurrency: this.comparisonConcurrency,
        maxComparisonsPerClaim: this.maxComparisonsPerClaim,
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

    const uncertaintyList: string[] = [];
    if (!hasSufficientEvidence) {
      if (sources.length === 0) {
        uncertaintyList.push(
          'No accessible, relevant evidence sources could be discovered or retrieved.',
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
      comparisonStage.metrics.unevaluatedCandidateCount > 0
    ) {
      uncertaintyList.push(
        `Coverage notice: ${comparisonStage.metrics.unevaluatedCandidateCount} candidate comparison(s) were omitted due to budget constraints (${comparisonStage.metrics.attemptedComparisons} comparisons performed, max ${comparisonStage.maxComparisons} per claim).`,
      );
    }
    if (verificationResult.uncertaintyNotes && verificationResult.uncertaintyNotes.length > 0) {
      uncertaintyList.push(...verificationResult.uncertaintyNotes);
    }
    const uncertaintyNotes =
      uncertaintyList.length > 0 ? Array.from(new Set(uncertaintyList)).join(' ') : undefined;

    // Stage 9b: Statement Framing Synthesis with fault isolation
    let statementFraming: StatementFramingAssessment;
    try {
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
      statementFraming = {
        id: crypto.randomUUID(),
        statement: input.rawContent,
        documentId: document.id,
        proposedFraming: 'UNDETERMINED',
        materialImplication: 'Statement framing undetermined due to processing failure.',
        evidenceOutcome: 'UNVERIFIED',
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
        explanation: `Statement framing synthesis encountered an unexpected stage failure: ${(stageErr as Error).message}`,
        uncertaintyNotes: 'Internal stage error during statement framing evaluation.',
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: 'INSUFFICIENT',
        contextualConflictDetected: false,
      };
    }

    // Stage 10: Report Reconstruction
    const reportStage = new ReportReconstructionStage();
    // Strictly deduplicated unique sources that had at least one completed comparison
    const evaluatedSourceIds = new Set(comparisons.map((c) => c.sourceId));
    // Atomic sources evaluated for claim comparisons (excluding contextual-only sources)
    const atomicSources = sources.filter(
      (s) => !s.isContextual || (s.discoveredForClaimIds && s.discoveredForClaimIds.length > 0),
    );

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
          totalDiscoveredSources: atomicSources.length,
          evaluatedSources: evaluatedSourceIds.size,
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
    };
  }
}
