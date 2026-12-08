import {
  ChallengeStage,
  type ChallengeExecutionInput,
  type ChallengeExecutionOutput,
} from './analysis/challenge';
import {
  CompareStage,
  type CompareExecutionInput,
  type CompareExecutionOutput,
} from './compare/compare-stage';
import {
  ReviewTriageStage,
  type ReviewTriageInput,
  type ReviewTriageOutput,
} from './review/triage';
import type {
  EvidenceCollectionMetrics,
  RetrievalCoverage,
  EvidenceSpan,
  InvestigationInput,
  InvestigationReport,
  PipelineError,
  PipelineRun,
  PipelineStageName,
  SourceDiscoveryMetrics,
  StageExecutionRecord,
  StatementFramingAssessment,
  TechnicalNotice,
} from '@ghostwriter/core';
import type { IDatabaseClient } from '@ghostwriter/db';
import {
  classifyProviderFailure,
  createSearchProvider,
  ProviderError,
  GeminiLLMProvider,
  type IContentFetchProvider,
  type ILLMProvider,
  type ISearchProvider,
  SafeContentFetchProvider,
  ProviderBudgetCoordinator,
  type SharedProviderLimiter,
  isPrioritizedProvider,
  type PrioritizedProvider,
  type RoutingTelemetry,
  type SearchRoutingTelemetry,
  type ProviderBudgetTelemetry,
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
import { recoverFailedAuthoritativeFetches } from './stages/fetch-recovery';
import {
  CorroborationSeekingStage,
  findCorroborationTargets,
  mergeComparisonMetrics,
} from './stages/corroboration-seeking';
import { framingNeedsNoModelCall } from './deterministic-framing';
import { priorityOfUrl } from './retrieval-scheduling';
import { resolvePassageMode, type PassageMode } from './passage-selector';
import { InputIngestionStage } from './stages/input-ingestion';
import { MissingContextDetectionStage } from './stages/missing-context-detection';
import { ReportReconstructionStage } from './stages/report-reconstruction';
import { SourceDiscoveryStage } from './stages/source-discovery';
import { SourceQualityAnalysisStage } from './stages/source-quality-analysis';
import { describeFramingFailure, StatementFramingStage } from './stages/statement-framing';
import { persistInvestigation, type PersistencePayload } from './persistence';
import { MIN_FRAMING_START_MS, planStageDeadlines, resolveFetchDeadline } from './deadline-plan';
import { buildTechnicalNotices, isFramingTechnicalFailure } from './technical-notices';
import {
  countUnevaluatedClaims,
  deriveInvestigationStatus,
  type InvestigationOutcomeStatus,
} from './status';
import {
  buildInvestigationTelemetry,
  logInvestigationTelemetry,
  resolveDeploymentCommit,
  type InvestigationTelemetry,
} from './telemetry';

export interface InvestigationPipelineOptions {
  llmProvider?: ILLMProvider;
  /**
   * Builds the model provider (for example a ProviderRouter) around the coordinator this pipeline
   * creates, so the pipeline keeps ownership of deadlines and budgets. Takes precedence over
   * llmProvider.
   */
  llmProviderFactory?: (coordinator: ProviderBudgetCoordinator) => PrioritizedProvider;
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
  /** Wall-clock tail of the pipeline window that only statement framing may use. */
  framingReserveMs?: number;
  requestPacingMs?: number;
  maxRetries?: number;
  maxTotalBudget?: number;
  protectedComparisonBudget?: number;
  reservedForFraming?: number;
  maxRequestsPerWindow?: number;
  rollingWindowMs?: number;
  /** Passage selection override. Defaults to the environment (full excerpt unless bounded is set). */
  passageMode?: PassageMode;
  passageMaxChars?: number;
  /** Rolling-window slots only framing may use. Production default 1. */
  reservedFramingWindowSlots?: number;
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
  discoveryMetrics?: SourceDiscoveryMetrics;
  evidenceMetrics?: EvidenceCollectionMetrics;
  statementFraming?: StatementFramingAssessment;
  providerTelemetry?: ProviderBudgetTelemetry;
  /** Typed technical conditions that limited this investigation. Empty when none. */
  technicalNotices?: TechnicalNotice[];
  telemetry?: InvestigationTelemetry;
  /** Status derived by deriveInvestigationStatus, the same value persisted and reported. */
  derivedStatus?: InvestigationOutcomeStatus;
  /**
   * Everything needed to persist this investigation. Callers that persist in their own
   * transaction (durable jobs) use it instead of the pipeline's built-in persistence.
   * In memory only; never serialized into a response.
   */
  persistencePayload?: PersistencePayload;
}

export interface InvestigationRunOptions {
  signal?: AbortSignal;
  deadlineMs?: number;
  budgetCoordinator?: ProviderBudgetCoordinator;
  metadata?: Record<string, unknown>;
  /**
   * Investigation id to use instead of a generated one. Durable jobs create the investigation
   * row before the run starts, so the pipeline must write under that id.
   */
  investigationId?: string;
  /**
   * Called synchronously on every stage transition with a copy of the stage record. Must not
   * throw; errors are swallowed so progress reporting can never fail an investigation.
   */
  onStageEvent?: (record: StageExecutionRecord) => void;
  /**
   * For Editorial Review checks: expected submitted blocks so each selected check block keeps a
   * verbatim span when claim extraction omits a quote or skips a dependent fragment.
   */
  reviewCheckBlocks?: Array<{ blockId: string; scopeStart: number; scopeEnd: number }>;
}

/** Rolling-window slots kept for framing in production. */
export const DEFAULT_RESERVED_FRAMING_WINDOW_SLOTS = 1;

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
  /** True when this pipeline created the coordinator, so it may align its deadline per run. */
  private ownsCoordinator = false;
  private investigationTimeoutMs?: number;
  private passageMode?: PassageMode;
  private passageMaxChars?: number;

  constructor(options: InvestigationPipelineOptions = {}) {
    const rawLlm: ILLMProvider = options.llmProviderFactory
      ? ({ name: 'router-pending' } as ILLMProvider)
      : (options.llmProvider ?? new GeminiLLMProvider());
    if (isPrioritizedProvider(rawLlm)) {
      this.llmProvider = rawLlm;
      this.budgetCoordinator = rawLlm.getCoordinator();
    } else if (options.budgetCoordinator) {
      this.budgetCoordinator = options.budgetCoordinator;
      this.llmProvider = this.budgetCoordinator.wrapProvider(rawLlm);
    } else {
      const isMock = rawLlm.name === 'mock-llm';
      const investigationTimeoutMs =
        options.investigationTimeoutMs ??
        (isMock ? undefined : DEFAULT_PRODUCTION_BUDGET_CONFIG.investigationTimeoutMs);
      // Never reserve more than 30% of a short pipeline window, otherwise nothing else could run.
      const configuredReserve =
        options.framingReserveMs ??
        (isMock ? 0 : DEFAULT_PRODUCTION_BUDGET_CONFIG.framingReserveMs);
      const framingReserveMs =
        investigationTimeoutMs !== undefined
          ? Math.min(configuredReserve, Math.floor(investigationTimeoutMs * 0.3))
          : configuredReserve;

      this.ownsCoordinator = true;
      this.investigationTimeoutMs = investigationTimeoutMs;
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
        deadlineMs:
          investigationTimeoutMs !== undefined ? Date.now() + investigationTimeoutMs : undefined,
        framingReserveMs,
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
        reservedFramingWindowSlots:
          options.reservedFramingWindowSlots ??
          (isMock ? 0 : DEFAULT_RESERVED_FRAMING_WINDOW_SLOTS),
      });
      this.llmProvider = options.llmProviderFactory
        ? options.llmProviderFactory(this.budgetCoordinator)
        : this.budgetCoordinator.wrapProvider(rawLlm);
    }

    this.searchProvider = options.searchProvider ?? createSearchProvider();
    this.fetchProvider = options.fetchProvider ?? new SafeContentFetchProvider();
    this.dbClient = options.dbClient;
    this.maxCandidatesPerClaim = options.maxCandidatesPerClaim ?? 5;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? 15000;
    this.comparisonConcurrency = options.comparisonConcurrency;
    this.maxComparisonsPerClaim = options.maxComparisonsPerClaim;
    this.passageMode = options.passageMode;
    this.passageMaxChars = options.passageMaxChars;
  }

  /** Counts from a router or search router, when one is in use. No prompts or queries. */
  private collectRoutingTelemetry(): InvestigationTelemetry['routing'] {
    const llm = (this.llmProvider as { getRoutingTelemetry?: () => RoutingTelemetry })
      .getRoutingTelemetry;
    const search = (this.searchProvider as { getTelemetry?: () => SearchRoutingTelemetry })
      .getTelemetry;
    if (typeof llm !== 'function' && typeof search !== 'function') return undefined;
    return {
      ...(typeof llm === 'function' ? { llm: llm.call(this.llmProvider) } : {}),
      ...(typeof search === 'function' ? { search: search.call(this.searchProvider) } : {}),
    };
  }

  /**
   * Runs a Challenge (Phase 8) with this pipeline's providers and budget coordinator: the same
   * routing, rate limits, retry ownership, deadlines and request accounting as an investigation.
   */
  async runChallenge(
    input: ChallengeExecutionInput,
    runOptions: { signal?: AbortSignal; deadlineMs?: number } = {},
  ): Promise<ChallengeExecutionOutput & { providerTelemetry?: ProviderBudgetTelemetry }> {
    if (isPrioritizedProvider(this.llmProvider)) this.llmProvider.setSignal(runOptions.signal);
    const start = Date.now();
    const coordinator = this.budgetCoordinator;
    if (this.ownsCoordinator && this.investigationTimeoutMs !== undefined && coordinator) {
      coordinator.setDeadlineMs(start + this.investigationTimeoutMs);
    }
    const caps = [
      runOptions.deadlineMs !== undefined ? start + runOptions.deadlineMs - 5000 : undefined,
      coordinator?.deadlineMs,
    ].filter((v): v is number => typeof v === 'number');
    const stage = new ChallengeStage({
      llmProvider: this.llmProvider,
      searchProvider: this.searchProvider,
      fetchProvider: this.fetchProvider,
      coordinator,
      signal: runOptions.signal,
      deadlineEpochMs: caps.length > 0 ? Math.min(...caps) : undefined,
      fetchTimeoutMs: this.fetchTimeoutMs,
    });
    const out = await stage.execute(input);
    return { ...out, providerTelemetry: coordinator?.getTelemetry() };
  }

  /**
   * Runs a Narrative Compare (Phase 9) with this pipeline's provider and budget coordinator.
   * Extraction runs once per document; adjudication only through a qualified route. No search
   * or fetch request is made.
   */
  async runCompare(
    input: CompareExecutionInput,
    runOptions: { signal?: AbortSignal; deadlineMs?: number } = {},
  ): Promise<CompareExecutionOutput & { providerTelemetry?: ProviderBudgetTelemetry }> {
    if (isPrioritizedProvider(this.llmProvider)) this.llmProvider.setSignal(runOptions.signal);
    const start = Date.now();
    const coordinator = this.budgetCoordinator;
    if (this.ownsCoordinator && this.investigationTimeoutMs !== undefined && coordinator) {
      coordinator.setDeadlineMs(start + this.investigationTimeoutMs);
    }
    const caps = [
      runOptions.deadlineMs !== undefined ? start + runOptions.deadlineMs - 5000 : undefined,
      coordinator?.deadlineMs,
    ].filter((v): v is number => typeof v === 'number');
    const stage = new CompareStage({
      llmProvider: this.llmProvider,
      coordinator,
      signal: runOptions.signal,
      deadlineEpochMs: caps.length > 0 ? Math.min(...caps) : undefined,
    });
    const out = await stage.execute(input);
    return { ...out, providerTelemetry: coordinator?.getTelemetry() };
  }

  /**
   * Runs Editorial Review triage (Phase 10): one claim extraction per bounded draft segment,
   * with this pipeline's provider, budget coordinator and deadlines. No search or fetch.
   */
  async runReviewTriage(
    input: ReviewTriageInput,
    runOptions: { signal?: AbortSignal; deadlineMs?: number } = {},
  ): Promise<ReviewTriageOutput & { providerTelemetry?: ProviderBudgetTelemetry }> {
    if (isPrioritizedProvider(this.llmProvider)) this.llmProvider.setSignal(runOptions.signal);
    const start = Date.now();
    const coordinator = this.budgetCoordinator;
    if (this.ownsCoordinator && this.investigationTimeoutMs !== undefined && coordinator) {
      coordinator.setDeadlineMs(start + this.investigationTimeoutMs);
    }
    const caps = [
      runOptions.deadlineMs !== undefined ? start + runOptions.deadlineMs - 5000 : undefined,
      coordinator?.deadlineMs,
    ].filter((v): v is number => typeof v === 'number');
    const stage = new ReviewTriageStage({
      llmProvider: this.llmProvider,
      coordinator,
      signal: runOptions.signal,
      deadlineEpochMs: caps.length > 0 ? Math.min(...caps) : undefined,
    });
    const out = await stage.execute(input);
    return { ...out, providerTelemetry: coordinator?.getTelemetry() };
  }

  async runInvestigation(
    inputOrStatement: string | InvestigationInput,
    runOptions: InvestigationRunOptions = {},
  ): Promise<InvestigationExecutionResult> {
    if (isPrioritizedProvider(this.llmProvider)) {
      this.llmProvider.setSignal(runOptions.signal);
    }
    const investigationId = runOptions.investigationId ?? crypto.randomUUID();
    const runId = crypto.randomUUID();
    const emitStage = (record: StageExecutionRecord) => {
      if (!runOptions.onStageEvent) return;
      try {
        runOptions.onStageEvent({ ...record });
      } catch {
        // Progress reporting must never affect the investigation.
      }
    };
    const startEpoch = Date.now();
    const startTime = new Date(startEpoch).toISOString();
    const coordinator = this.budgetCoordinator;

    // Align the pipeline deadline with this run (a pipeline instance may outlive its construction).
    if (this.ownsCoordinator && this.investigationTimeoutMs !== undefined && coordinator) {
      coordinator.setDeadlineMs(startEpoch + this.investigationTimeoutMs);
    }
    if (this.ownsCoordinator) coordinator?.restoreFramingReservations();
    const providerBefore = coordinator?.getTelemetry();
    const framingReserveMs = coordinator?.framingReserveMs ?? 0;

    // Soft deadline: no new model request after it. Hard deadline: the caller stops waiting.
    const hardDeadlineEpoch = runOptions.deadlineMs
      ? startEpoch + runOptions.deadlineMs
      : undefined;
    const coordinatorDeadline = coordinator?.deadlineMs;
    const softDeadlineEpoch =
      coordinatorDeadline !== undefined && hardDeadlineEpoch !== undefined
        ? Math.min(coordinatorDeadline, hardDeadlineEpoch)
        : (coordinatorDeadline ?? hardDeadlineEpoch);
    const plan = planStageDeadlines({
      startEpochMs: startEpoch,
      softDeadlineEpochMs: softDeadlineEpoch,
      framingReserveMs,
    });
    // Stage windows only apply when a framing reserve is configured (production configuration).
    const stageWindowsEnabled = framingReserveMs > 0;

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

    // Collected so telemetry can be emitted for both completed and failed investigations.
    let discoveryMetrics: SourceDiscoveryMetrics | undefined;
    let evidenceMetrics: EvidenceCollectionMetrics | undefined;
    let comparisonMetricsRef: ClaimSourceComparisonMetrics | undefined;
    const framingTelemetry: InvestigationTelemetry['framing'] = { started: false };
    const readReleased = () => coordinator?.areFramingReservationsReleased ?? false;

    /**
     * Runs one stage and records it. A failure in a REQUIRED stage fails the whole run.
     * A failure in an OPTIONAL stage (statement framing) is recorded on the stage but does not
     * mark the run as failed, because the caller degrades gracefully and still returns a report.
     */
    const recordStage = async <T>(
      stageName: PipelineStageName,
      fn: () => Promise<T>,
      stageOptions: { optional?: boolean } = {},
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
      emitStage(stageRecord);

      try {
        const result = await fn();
        assertWithinDeadlineBudget();
        stageRecord.status = 'COMPLETED';
        stageRecord.completedAt = new Date().toISOString();
        emitStage(stageRecord);
        return result;
      } catch (err: unknown) {
        stageRecord.status = 'FAILED';
        stageRecord.completedAt = new Date().toISOString();
        emitStage(stageRecord);
        const pipelineError: PipelineError = {
          stage: stageName,
          errorCode: 'STAGE_EXECUTION_FAILED',
          errorMessage: err instanceof Error ? err.message : String(err),
          isRetryable: false,
          occurredAt: new Date().toISOString(),
        };
        stageRecord.error = pipelineError;
        if (!stageOptions.optional) {
          pipelineRun.hasFailed = true;
          pipelineRun.fatalError = pipelineError;
        }
        throw err;
      }
    };

    try {
      // Stage 1: Input Ingestion
      const inputStage = new InputIngestionStage();
      const { document } = await recordStage('INPUT_INGESTION', async () =>
        inputStage.execute({ input }),
      );

      // Stage 2: Claim Extraction
      if (isPrioritizedProvider(this.llmProvider)) {
        this.llmProvider.setPriority('PRELIMINARY');
      }
      const excludeContextRanges: Array<[number, number]> = [];
      for (const blk of runOptions.reviewCheckBlocks ?? []) {
        const rawBlock = document.rawContent.slice(blk.scopeStart, blk.scopeEnd);
        const marker = rawBlock.indexOf(' [Draft context:');
        if (marker >= 0) {
          excludeContextRanges.push([blk.scopeStart + marker, blk.scopeEnd]);
        }
      }
      const claimStage = new ClaimExtractionStage(this.llmProvider);
      const { claims: extractedClaims } = await recordStage('CLAIM_EXTRACTION', async () =>
        claimStage.executeStage(
          {
            documentId: document.id,
            rawContent: document.rawContent,
          },
          excludeContextRanges.length > 0 ? { excludeContextRanges } : undefined,
        ),
      );
      const claims = [...extractedClaims];
      if (runOptions.reviewCheckBlocks && runOptions.reviewCheckBlocks.length > 0) {
        const nowIso = new Date().toISOString();
        for (const blk of runOptions.reviewCheckBlocks) {
          const covered = claims.some(
            (c) => c.span && c.span.startOffset < blk.scopeEnd && c.span.endOffset > blk.scopeStart,
          );
          if (covered) continue;
          const rawBlock = document.rawContent.slice(blk.scopeStart, blk.scopeEnd);
          const leadingWs = rawBlock.length - rawBlock.trimStart().length;
          const trimmed = rawBlock.trim();
          if (trimmed.length === 0) continue;
          const ctxMatch = /^(.+?)\s+\[Draft context:\s+(.+)\]$/.exec(trimmed);
          const claimText = ctxMatch ? ctxMatch[2]!.trim() : trimmed;
          claims.push({
            id: crypto.randomUUID(),
            documentId: document.id,
            claimText,
            span: {
              startOffset: blk.scopeStart + leadingWs,
              endOffset: blk.scopeStart + leadingWs + trimmed.length,
            },
            factualStatus: 'UNVERIFIABLE',
            framingStatus: 'UNDETERMINED',
            origin: 'MODEL_GENERATED',
            extractedAt: nowIso,
          });
        }
      }

      // Deterministic analysis can settle framing without a model call. Only then is the capacity
      // held for framing handed back to comparisons.
      if (
        coordinator &&
        framingNeedsNoModelCall(
          document.rawContent,
          claims.map((c) => c.claimText),
        )
      ) {
        coordinator.releaseFramingReservations();
      }

      // Stage 3: Claim Relationship Analysis
      const relationshipStage = new ClaimRelationshipAnalysisStage(this.llmProvider);
      const { relationships } = await recordStage('CLAIM_RELATIONSHIP_ANALYSIS', async () =>
        relationshipStage.executeStage({
          documentId: document.id,
          claims,
        }),
      );

      // Stage 4: Source Discovery (bounded by its window so comparison and framing keep theirs)
      const discoveryStage = new SourceDiscoveryStage(this.llmProvider, this.searchProvider);
      const {
        candidates,
        reserveCandidates = [],
        metrics: discoveryStageMetrics,
      } = await recordStage('SOURCE_DISCOVERY', async () =>
        discoveryStage.executeStage(
          {
            claimIds: claims.map((c) => c.id),
            claims,
            statement: document.rawContent,
            maxCandidatesPerClaim: this.maxCandidatesPerClaim,
          },
          {
            signal: runOptions.signal,
            deadlineEpochMs: stageWindowsEnabled
              ? plan.discoveryDeadlineEpochMs
              : hardDeadlineEpoch,
          },
        ),
      );
      discoveryMetrics = discoveryStageMetrics;

      // Stage 5: Evidence Collection
      const collectionStage = new EvidenceCollectionStage(this.fetchProvider);
      const candidateUrls = candidates.map((c) => c.candidateUrl);
      let fetchTimeout = this.fetchTimeoutMs;
      let fetchDeadlineEpochMs: number | undefined;
      if (stageWindowsEnabled) {
        fetchDeadlineEpochMs = resolveFetchDeadline(plan, Date.now());
        if (fetchDeadlineEpochMs !== undefined) {
          fetchTimeout = Math.max(
            500,
            Math.min(this.fetchTimeoutMs, fetchDeadlineEpochMs - Date.now()),
          );
        }
      } else if (runOptions.deadlineMs) {
        const remainingBeforeFetch = Math.max(0, runOptions.deadlineMs - (Date.now() - startEpoch));
        fetchTimeout = remainingBeforeFetch
          ? Math.max(500, Math.min(this.fetchTimeoutMs, remainingBeforeFetch - 2000))
          : this.fetchTimeoutMs;
      }
      const {
        sources,
        errors: evidenceErrors,
        metrics: evidenceStageMetrics,
      } = await recordStage('EVIDENCE_COLLECTION', async () =>
        collectionStage.executeStage(
          {
            candidateUrls,
            timeoutMs: fetchTimeout,
            candidates,
          },
          { signal: runOptions.signal, deadlineEpochMs: fetchDeadlineEpochMs },
        ),
      );
      evidenceMetrics = evidenceStageMetrics;
      const retrieval: RetrievalCoverage = {
        candidatesDiscovered: candidates.length,
        reserveCandidates: reserveCandidates.length,
        fetchesAttempted: evidenceStageMetrics?.fetchesAttempted ?? 0,
        fetchesSucceeded: evidenceStageMetrics?.fetchesSucceeded ?? 0,
        fetchesFailed:
          (evidenceStageMetrics?.fetchesFailed ?? 0) +
          (evidenceStageMetrics?.fetchesTimedOut ?? 0) +
          (evidenceStageMetrics?.fetchesCancelled ?? 0),
        establishedSourcesRetrieved: 0,
        recoveryFetchesAttempted: 0,
        recoveryFetchesSucceeded: 0,
        corroborationClaimsTriggered: 0,
        corroborationSearchesRun: 0,
        corroborationSourcesFetched: 0,
        corroborationNotFound: 0,
        corroborationNotRun: 0,
      };

      // Bounded recovery when a promising authoritative candidate failed to fetch.
      const recovery = await recoverFailedAuthoritativeFetches({
        collectionStage,
        claims,
        candidates,
        reserveCandidates,
        sources,
        errors: evidenceErrors ?? [],
        timeoutMs: fetchTimeout,
        signal: runOptions.signal,
        deadlineEpochMs: fetchDeadlineEpochMs,
      });
      if (recovery.sources.length > 0) sources.push(...recovery.sources);
      if (recovery.metrics && evidenceMetrics) {
        evidenceMetrics = {
          fetchesAttempted: evidenceMetrics.fetchesAttempted + recovery.metrics.fetchesAttempted,
          fetchesSucceeded: evidenceMetrics.fetchesSucceeded + recovery.metrics.fetchesSucceeded,
          fetchesFailed: evidenceMetrics.fetchesFailed + recovery.metrics.fetchesFailed,
          fetchesTimedOut: evidenceMetrics.fetchesTimedOut + recovery.metrics.fetchesTimedOut,
          fetchesCancelled: evidenceMetrics.fetchesCancelled + recovery.metrics.fetchesCancelled,
          fetchesBlockedBySsrf:
            evidenceMetrics.fetchesBlockedBySsrf + recovery.metrics.fetchesBlockedBySsrf,
        };
      }
      retrieval.recoveryFetchesAttempted = recovery.attempted;
      retrieval.recoveryFetchesSucceeded = recovery.succeeded;

      // Stage 6: Source Quality & Lineage Analysis
      const qualityStage = new SourceQualityAnalysisStage();
      await recordStage('SOURCE_QUALITY_ANALYSIS', async () =>
        qualityStage.executeStage({ sources }),
      );

      // Stage 7: Claim-Source Comparison
      if (isPrioritizedProvider(this.llmProvider)) {
        this.llmProvider.setPriority('COMPARISON');
      }
      const resolved = resolvePassageMode();
      const passage = {
        mode: this.passageMode ?? resolved.mode,
        maxChars: this.passageMaxChars ?? resolved.maxChars,
      };
      const comparisonStage = new ClaimSourceComparisonStage(
        this.llmProvider,
        collectionStage.snapshotsBySourceId,
        {
          concurrency: this.comparisonConcurrency,
          maxComparisonsPerClaim: this.maxComparisonsPerClaim,
          budgetCoordinator: this.budgetCoordinator,
          passageMode: passage.mode,
          passageMaxChars: passage.maxChars,
        },
      );
      const { comparisons } = await recordStage('CLAIM_SOURCE_COMPARISON', async () => {
        const output = await comparisonStage.executeStage({
          claims,
          sources,
          candidates,
        });
        comparisonMetricsRef = comparisonStage.metrics;

        // Fail the stage only when every attempted comparison failed because of the provider.
        // Comparisons skipped for budget, reservation or deadline reasons are not failures.
        const { attemptedComparisons, successfulComparisons, failedComparisons, failureReasons } =
          comparisonStage.metrics;

        const primaryReason = failureReasons[0]?.category ?? 'PROVIDER_UNAVAILABLE';
        // A routing block (no qualified model, no confidential route) is a configuration decision.
        // It degrades the report with a named notice instead of failing the run.
        const isRoutingBlock =
          primaryReason === 'NO_QUALIFIED_PROVIDER' || primaryReason === 'CONFIDENTIALITY_BLOCKED';
        if (
          sources.length > 0 &&
          attemptedComparisons > 0 &&
          successfulComparisons === 0 &&
          failedComparisons > 0 &&
          !isRoutingBlock
        ) {
          throw new Error(
            `All ${failedComparisons} evidence comparison(s) failed due to upstream AI provider errors (${primaryReason}).`,
          );
        }

        return output;
      });

      // Stage 7b: bounded corroboration search. When one verified secondary source would decide a
      // claim, look once for a second qualifying source on a different registered domain.
      const corroborationTargets = findCorroborationTargets({
        claims,
        comparisons,
        sources,
        snapshots: collectionStage.snapshotsBySourceId,
      });
      let corroborationNotFound = new Set<string>();
      let corroborationNotRun = new Set<string>();
      if (corroborationTargets.length > 0) {
        let corroboration: Awaited<ReturnType<CorroborationSeekingStage['execute']>>;
        try {
          corroboration = await new CorroborationSeekingStage({
            searchProvider: this.searchProvider,
            llmProvider: this.llmProvider,
            collectionStage,
            coordinator: this.budgetCoordinator,
            fetchTimeoutMs: this.fetchTimeoutMs,
            passageMode: passage.mode,
            passageMaxChars: passage.maxChars,
            signal: runOptions.signal,
          }).execute({ targets: corroborationTargets, existingSources: sources });
        } catch (corroborationErr: unknown) {
          // The search is an optional improvement. Only cancellation stops the run.
          if (classifyProviderFailure(corroborationErr) === 'CANCELLED') throw corroborationErr;
          corroboration = {
            sources: [],
            comparisons: [],
            candidates: [],
            metrics: {
              claimsTriggered: corroborationTargets.length,
              searchesRun: 0,
              sourcesFetched: 0,
              notFoundClaimIds: [],
              notRunClaimIds: corroborationTargets.map((x) => x.claim.id),
            },
          };
        }
        sources.push(...corroboration.sources);
        comparisons.push(...corroboration.comparisons);
        candidates.push(...corroboration.candidates);
        if (corroboration.comparisonMetrics) {
          comparisonStage.metrics = mergeComparisonMetrics(
            comparisonStage.metrics,
            corroboration.comparisonMetrics,
          );
        }
        corroborationNotFound = new Set(corroboration.metrics.notFoundClaimIds);
        corroborationNotRun = new Set(corroboration.metrics.notRunClaimIds);
        retrieval.corroborationClaimsTriggered = corroboration.metrics.claimsTriggered;
        retrieval.corroborationSearchesRun = corroboration.metrics.searchesRun;
        retrieval.corroborationSourcesFetched = corroboration.metrics.sourcesFetched;
        retrieval.corroborationNotFound = corroborationNotFound.size;
        retrieval.corroborationNotRun = corroborationNotRun.size;
      }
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
          comparisonMetrics: comparisonStage.metrics,
        }),
      );

      // Name the outcome of the corroboration search on the claim it concerns.
      for (const claim of verificationResult.updatedClaims) {
        const stillUncorroborated = claim.uncertaintyReasons?.some(
          (r) => r.code === 'UNCORROBORATED_SECONDARY_SOURCE',
        );
        if (!stillUncorroborated) continue;
        const reasons = claim.uncertaintyReasons ?? [];
        if (corroborationNotFound.has(claim.id)) {
          reasons.push({
            code: 'CORROBORATION_NOT_FOUND',
            message:
              'A bounded search for a second qualifying source on a different registered domain ran and found none. This does not show that no such source exists.',
          });
        } else if (corroborationNotRun.has(claim.id)) {
          reasons.push({
            code: 'CORROBORATION_SEARCH_NOT_RUN',
            message:
              'A search for a second qualifying source could not be run within the available time, request budget or search capacity.',
          });
        }
        claim.uncertaintyReasons = reasons;
      }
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

      // Investigation-level uncertainty states conditions that apply to the WHOLE investigation.
      // Claim-specific reasons stay on their claims (claim.uncertaintyReasons / contextNotes).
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
      if (comparisonStage.metrics.failedComparisons > 0 && allClaimsUnverifiable) {
        uncertaintyList.push(
          'Due to upstream provider errors during evidence evaluation, available evidence remained insufficient to verify the claim(s).',
        );
      }
      const deadlineSkipped = comparisonStage.metrics.deadlineSkippedCount ?? 0;
      const capOrBudgetSkipped = comparisonStage.metrics.skippedComparisons - deadlineSkipped;
      if (comparisonStage.metrics.isBudgetExhausted && capOrBudgetSkipped > 0) {
        uncertaintyList.push(
          `Coverage notice: ${capOrBudgetSkipped} candidate comparison(s) were omitted due to budget constraints (${comparisonStage.metrics.attemptedComparisons} comparisons performed, max ${comparisonStage.maxComparisons} per claim).`,
        );
      }
      const uncertaintyNotes =
        uncertaintyList.length > 0 ? Array.from(new Set(uncertaintyList)).join(' ') : undefined;

      // Stage 9b: Statement Framing Synthesis with fault isolation (optional stage)
      const fallbackFraming = (
        failure: ReturnType<typeof describeFramingFailure>,
      ): StatementFramingAssessment => ({
        id: crypto.randomUUID(),
        statement: input.rawContent,
        documentId: document.id,
        proposedFraming: 'UNDETERMINED',
        materialImplication: failure.materialImplication,
        evidenceOutcome: failure.evidenceOutcome,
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
        explanation: failure.explanation,
        uncertaintyNotes: failure.uncertaintyNotes,
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: 'INSUFFICIENT',
        contextualConflictDetected: false,
      });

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
        const remainingTimeMs = coordinator?.getRemainingTimeMs();
        const remainingRequests = coordinator?.getRemainingBudget();
        framingTelemetry.remainingRequestBudgetAtStart = remainingRequests;
        framingTelemetry.remainingTimeMsAtStart = remainingTimeMs;

        if (remainingTimeMs !== undefined && remainingTimeMs < MIN_FRAMING_START_MS) {
          // Not enough wall-clock time to run a model request. Fail closed without calling it.
          statementFraming = fallbackFraming(describeFramingFailure('DEADLINE_EXHAUSTED', true));
        } else if (remainingRequests !== undefined && remainingRequests <= 0) {
          statementFraming = fallbackFraming(describeFramingFailure('BUDGET_EXHAUSTED', false));
        } else {
          framingTelemetry.started = true;
          try {
            if (isPrioritizedProvider(this.llmProvider)) {
              this.llmProvider.setPriority('FRAMING');
            }
            const framingStage = new StatementFramingStage(
              this.llmProvider,
              collectionStage.snapshotsBySourceId,
              { getRemainingTimeMs: () => coordinator?.getRemainingTimeMs() },
            );
            const stageOutput = await recordStage(
              'STATEMENT_FRAMING_SYNTHESIS',
              async () =>
                framingStage.executeStage({
                  statement: input.rawContent,
                  documentId: document.id,
                  claims: verificationResult.updatedClaims,
                  sources,
                  comparisons: verificationResult.enforcedComparisons,
                  verifications: verificationResult.verifications,
                }),
              { optional: true },
            );
            statementFraming = stageOutput.assessment;
          } catch (stageErr: unknown) {
            const category = classifyProviderFailure(stageErr);
            // Cancellation is not a framing outcome. The run is being abandoned.
            if (category === 'CANCELLED') {
              throw stageErr;
            }
            console.error(
              JSON.stringify({
                level: 'ERROR',
                event: 'STATEMENT_FRAMING_STAGE_FAILURE',
                category,
                investigationId,
              }),
            );
            // An error that did not come from a provider call is an internal stage failure and must
            // not be reported as provider unavailability.
            const isInternalFailure =
              category === 'PROVIDER_UNAVAILABLE' && !(stageErr instanceof ProviderError);
            statementFraming = fallbackFraming(
              isInternalFailure
                ? {
                    evidenceOutcome: 'UNVERIFIED',
                    materialImplication:
                      'Statement framing undetermined due to processing failure.',
                    uncertaintyNotes: 'Internal stage error during statement framing evaluation.',
                    explanation:
                      'Statement framing synthesis encountered an unexpected stage failure. Atomic claim verdicts remain valid and evidence-grounded.',
                  }
                : describeFramingFailure(
                    category,
                    (coordinator?.getRemainingTimeMs() ?? Infinity) <= 1000,
                  ),
            );
          } finally {
            if (isPrioritizedProvider(this.llmProvider)) {
              this.llmProvider.setPriority('NORMAL');
            }
          }
        }
      }
      framingTelemetry.outcome = statementFraming.evidenceOutcome;
      framingTelemetry.reservationsReleased = readReleased();

      // Technical conditions that limited this investigation, one notice per cause.
      const technicalNotices = buildTechnicalNotices({
        comparison: comparisonStage.metrics,
        discovery: discoveryMetrics,
        evidence: evidenceMetrics,
        framingOutcome: statementFraming.evidenceOutcome,
      });

      // Claims whose evidence was never evaluated, and whether optional framing really ran.
      const unevaluatedClaimCount = countUnevaluatedClaims(verificationResult.updatedClaims);
      const framingEvaluated = !isFramingTechnicalFailure(statementFraming.evidenceOutcome);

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
          technicalNotices,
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
            deadlineSkippedComparisons: deadlineSkipped,
            budgetSkippedComparisons: comparisonStage.metrics.budgetSkippedCount ?? 0,
            unevaluatedClaims: unevaluatedClaimCount,
            framingEvaluated,
            isComplete:
              technicalNotices.length === 0 &&
              !comparisonStage.metrics.isBudgetExhausted &&
              unevaluatedClaimCount === 0 &&
              framingEvaluated &&
              retrieval.corroborationNotRun === 0,
            perClaimMetrics: comparisonStage.metrics.perClaimMetrics,
            retrieval: {
              ...retrieval,
              establishedSourcesRetrieved: sources.filter((s) => priorityOfUrl(s.url) === 0).length,
            },
          },
        }),
      );

      pipelineRun.isCompleted = true;
      pipelineRun.updatedAt = new Date().toISOString();

      // The derived status is computed before persistence so the stored status is the reported
      // one. An incomplete run is never stored as completed.
      const finalStatus = deriveInvestigationStatus({
        pipelineHasFailed: pipelineRun.hasFailed,
        failedComparisons: comparisonStage.metrics.failedComparisons,
        successfulComparisons: comparisonStage.metrics.successfulComparisons,
        completedComparisons: comparisonStage.metrics.successfulComparisons,
        sourceCount: report.sources.length,
        hasSufficientEvidence: report.hasSufficientEvidence,
        verifiedCitationCount: verificationResult.citations.length,
        technicalNotices,
        unevaluatedClaimCount,
      });

      // Stage 11: Persistence
      const persistencePayload: PersistencePayload = {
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
        reportStatus: finalStatus,
      };
      const persistenceResult = await persistInvestigation(persistencePayload, this.dbClient);

      const providerAfter = coordinator?.getTelemetry();
      const telemetry = buildInvestigationTelemetry({
        totalDurationMs: Date.now() - startEpoch,
        stageHistory,
        providerBefore,
        providerAfter,
        discovery: discoveryMetrics,
        evidenceCollection: evidenceMetrics,
        comparison: comparisonStage.metrics,
        framing: framingTelemetry,
        routing: this.collectRoutingTelemetry(),
        technicalNotices,
        finalStatus,
        deploymentCommit: resolveDeploymentCommit(),
      });
      logInvestigationTelemetry(telemetry, { investigationId });

      return {
        investigationId,
        statement: input.rawContent,
        report,
        persisted: persistenceResult.persisted,
        persistenceStatus: persistenceResult.persistenceStatus,
        pipelineRun,
        diagnostics: comparisonStage.diagnostics,
        comparisonMetrics: comparisonStage.metrics,
        discoveryMetrics,
        evidenceMetrics,
        statementFraming,
        providerTelemetry: providerAfter,
        technicalNotices,
        telemetry,
        derivedStatus: finalStatus,
        persistencePayload,
      };
    } catch (err: unknown) {
      // Emit telemetry for investigations that did not produce a report. Category only.
      const technicalNotices = buildTechnicalNotices({
        comparison: comparisonMetricsRef,
        discovery: discoveryMetrics,
        evidence: evidenceMetrics,
      });
      const failureTelemetry = buildInvestigationTelemetry({
        totalDurationMs: Date.now() - startEpoch,
        stageHistory,
        providerBefore,
        providerAfter: coordinator?.getTelemetry(),
        discovery: discoveryMetrics,
        evidenceCollection: evidenceMetrics,
        comparison: comparisonMetricsRef,
        framing: framingTelemetry,
        technicalNotices,
        finalStatus: 'FAILED',
        deploymentCommit: resolveDeploymentCommit(),
        failureCategory: classifyProviderFailure(err),
      });
      logInvestigationTelemetry(failureTelemetry, { investigationId });
      throw err;
    }
  }
}
