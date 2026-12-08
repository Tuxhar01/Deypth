import crypto from 'node:crypto';
import type { IDatabaseClient } from '@ghostwriter/db';
import {
  buildLensAnalysis,
  buildSourceLineage,
  deriveInvestigationStatus,
  InvestigationPipeline,
  computeBehaviorContracts,
  countUnevaluatedClaims,
  resolvePassageMode,
  type BehaviorContracts,
  type InvestigationExecutionResult,
  type InvestigationPipelineOptions,
} from '@ghostwriter/pipeline';
import type { StageExecutionRecord } from '@ghostwriter/core';
import { persistLegacyTokenReport } from './report-store';
import {
  applyInputExtractionPolicy,
  attachInputDocument,
  mapClaimRegions,
  type PreparedDocument,
} from './ingestion-service';
import {
  classifyProviderFailure,
  createSearchProvider,
  DEFAULT_PRODUCTION_BUDGET_CONFIG,
  GeminiAuthError,
  GeminiLLMProvider,
  GeminiProviderError,
  GeminiRateLimitError,
  loadValidatedBudgetConfig,
  ProviderRouter,
  SafeContentFetchProvider,
  SearchAuthError,
  SearchRouter,
  SharedProviderLimiter,
  buildRouterRuntime,
  type ISearchProvider,
  type RouterRuntime,
} from '@ghostwriter/providers';
import { getDatabaseClient } from './db-client';
import {
  InvestigationRequestSchema,
  MAX_RAW_BODY_BYTES,
  type FrontendClaimResult,
  type FrontendSourceEvaluationStatus,
  type FrontendSourceSummary,
  type FrontendVerifiedCitation,
  type InvestigationErrorResponse,
  type InvestigationResponse,
  type ModelProvenance,
} from './api-types';

if (typeof window !== 'undefined') {
  throw new Error('This module can only be executed in a Node.js server environment.');
}

export interface ConcurrencyState {
  current: number;
  max: number;
}

// In-process concurrency guard for local server instance
let activeInvestigations = 0;
const DEFAULT_MAX_CONCURRENT = 1;

export function getConcurrencyState(): ConcurrencyState {
  const max = Number(process.env['MAX_CONCURRENT_INVESTIGATIONS']) || DEFAULT_MAX_CONCURRENT;
  return { current: activeInvestigations, max };
}

export function tryAcquireConcurrencySlot(): boolean {
  const { current, max } = getConcurrencyState();
  if (current >= max) {
    return false;
  }
  activeInvestigations++;
  return true;
}

export function releaseConcurrencySlot(): void {
  activeInvestigations = Math.max(0, activeInvestigations - 1);
}

export function resetConcurrencyForTesting(): void {
  activeInvestigations = 0;
}

// Process-wide global investigation allowance to safeguard upstream provider quotas
export interface ProcessAllowanceState {
  current: number;
  max: number;
  exhausted: boolean;
}

let processInvestigationsCount = 0;
export const DEFAULT_MAX_PROCESS_INVESTIGATIONS = 25;

export function getProcessAllowanceState(): ProcessAllowanceState {
  const envVal = process.env['MAX_PROCESS_INVESTIGATIONS'];
  const max =
    envVal !== undefined && envVal.trim() !== '' && !isNaN(Number(envVal))
      ? Number(envVal)
      : DEFAULT_MAX_PROCESS_INVESTIGATIONS;
  return {
    current: processInvestigationsCount,
    max,
    exhausted: processInvestigationsCount >= max,
  };
}

export function incrementProcessAllowance(): void {
  processInvestigationsCount++;
}

export function resetProcessAllowanceForTesting(): void {
  processInvestigationsCount = 0;
}

export const DEFAULT_SERVICE_DEADLINE_MS = DEFAULT_PRODUCTION_BUDGET_CONFIG.serviceDeadlineMs;
export const DEFAULT_PIPELINE_DEADLINE_MS = DEFAULT_PRODUCTION_BUDGET_CONFIG.investigationTimeoutMs;

// Shared provider limiter singleton across requests in this Node.js instance
let sharedProviderLimiterInstance: SharedProviderLimiter | null = null;

export function getSharedProviderLimiter(): SharedProviderLimiter {
  if (!sharedProviderLimiterInstance) {
    const budgetConfig = loadValidatedBudgetConfig(process.env);
    sharedProviderLimiterInstance = new SharedProviderLimiter({
      maxRequestsPerWindow: budgetConfig.maxRequestsPerWindow,
      rollingWindowMs: budgetConfig.rollingWindowMs,
      minIntervalMs: budgetConfig.minIntervalMs,
    });
  }
  return sharedProviderLimiterInstance;
}

export function resetSharedProviderLimiterForTesting(): void {
  sharedProviderLimiterInstance = null;
  routerRuntimeInstance = null;
  searchRouterInstance = null;
}

// Endpoints, limiters, breakers and the qualification registry are process-wide, like the limiter.
let routerRuntimeInstance: RouterRuntime | null = null;
let searchRouterInstance: SearchRouter | null = null;

export function getRouterRuntime(): RouterRuntime {
  if (!routerRuntimeInstance) {
    const budgetConfig = loadValidatedBudgetConfig(process.env);
    routerRuntimeInstance = buildRouterRuntime({
      geminiLimiter: getSharedProviderLimiter(),
      rollingWindowMs: budgetConfig.rollingWindowMs,
    });
  }
  return routerRuntimeInstance;
}

/**
 * Whether model routing is active. With only the incumbent Gemini model configured the
 * established single-provider path is used unchanged. Alternative routes still need a qualification
 * record before they can serve any task, so enabling them does not by itself activate them.
 */
export function isModelRoutingActive(): boolean {
  return process.env['LLM_ROUTER_ENABLED'] === 'true' || getRouterRuntime().hasAlternativeLlmRoutes;
}

// Behavior contracts are computed once per process. Until they are ready, qualified (non-baseline)
// records are not honoured: the router fails closed and the incumbent baseline serves.
let behaviorContracts: BehaviorContracts | null = null;
let behaviorContractsPromise: Promise<void> | null = null;

export function ensureBehaviorContracts(): Promise<void> {
  if (behaviorContracts) return Promise.resolve();
  const passage = resolvePassageMode();
  behaviorContractsPromise ??= computeBehaviorContracts(passage)
    .then((c) => {
      behaviorContracts = c;
      // Counts only. A stale record is simply inactive until it is re-qualified.
      const stale = getRouterRuntime().registry.findStale((t, v) => c.get(t, v)).length;
      if (stale > 0) {
        console.warn(
          JSON.stringify({ level: 'WARN', event: 'QUALIFICATION_RECORDS_STALE', count: stale }),
        );
      }
    })
    .catch(() => {
      behaviorContractsPromise = null;
    });
  return behaviorContractsPromise;
}

/**
 * Search failover is used when two or more search providers are configured. Set
 * SEARCH_FAILOVER=off to use the single auto-selected provider instead.
 */
export function getProductionSearchProvider(): ISearchProvider {
  if (process.env['SEARCH_FAILOVER'] === 'off') return createSearchProvider();
  const runtime = getRouterRuntime();
  const configured = runtime.searchEndpoints.filter((e) => e.isConfigured());
  if (configured.length < 2) return createSearchProvider();
  if (!searchRouterInstance) {
    searchRouterInstance = new SearchRouter({
      endpoints: runtime.searchEndpoints,
      confidentialRoutingEnabled: runtime.confidentialRoutingEnabled,
    });
  }
  return searchRouterInstance;
}

// In-memory sliding-window IP throttler (bounded to 1,000 IPs with automatic TTL pruning)
interface ThrottleEntry {
  timestamps: number[];
  lastSeen: number;
}

const clientIpThrottleMap = new Map<string, ThrottleEntry>();
const MAX_THROTTLE_IPS = 1000;
const THROTTLE_WINDOW_MS = 300000; // 5 minutes
const THROTTLE_MAX_REQUESTS = 10;

export function resetClientThrottleForTesting(): void {
  clientIpThrottleMap.clear();
}

export function pruneClientThrottle(): void {
  const now = Date.now();
  const windowStart = now - THROTTLE_WINDOW_MS;
  for (const [ip, entry] of clientIpThrottleMap.entries()) {
    entry.timestamps = entry.timestamps.filter((t) => t > windowStart);
    if (entry.timestamps.length === 0 && now - entry.lastSeen > THROTTLE_WINDOW_MS) {
      clientIpThrottleMap.delete(ip);
    }
  }
}

export function checkClientThrottle(ip: string): { allowed: boolean; retryAfterSeconds?: number } {
  pruneClientThrottle();
  if (!ip) {
    return { allowed: true };
  }
  const now = Date.now();
  const windowStart = now - THROTTLE_WINDOW_MS;
  let entry = clientIpThrottleMap.get(ip);
  if (!entry) {
    if (clientIpThrottleMap.size >= MAX_THROTTLE_IPS) {
      let oldestIp: string | null = null;
      let oldestTime = Infinity;
      for (const [k, v] of clientIpThrottleMap.entries()) {
        if (v.lastSeen < oldestTime) {
          oldestTime = v.lastSeen;
          oldestIp = k;
        }
      }
      if (oldestIp) clientIpThrottleMap.delete(oldestIp);
    }
    entry = { timestamps: [], lastSeen: now };
    clientIpThrottleMap.set(ip, entry);
  }

  entry.lastSeen = now;
  entry.timestamps = entry.timestamps.filter((t) => t > windowStart);

  if (entry.timestamps.length >= THROTTLE_MAX_REQUESTS) {
    const oldestTimestamp = entry.timestamps[0] ?? now;
    const retryAfterMs = Math.max(1000, oldestTimestamp + THROTTLE_WINDOW_MS - now);
    const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
    return { allowed: false, retryAfterSeconds };
  }

  entry.timestamps.push(now);
  return { allowed: true };
}

export function timingSafeKeyCompare(provided: string, expected: string): boolean {
  const bufA = Buffer.from(provided);
  const bufB = Buffer.from(expected);
  if (bufA.length !== bufB.length) {
    // Perform dummy comparison of identical buffers to mitigate timing delta
    crypto.timingSafeEqual(bufB, bufB);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface DemoAccessValidationResult {
  allowed: boolean;
  reason: 'ALLOWED' | 'UNCONFIGURED_IN_PRODUCTION' | 'KEY_REQUIRED' | 'KEY_INVALID';
}

export function validateDemoAccess(demoKey?: string): DemoAccessValidationResult {
  const isProduction = process.env['NODE_ENV'] === 'production';
  const configuredKey = process.env['DEMO_ACCESS_KEY'];

  if (!configuredKey || configuredKey.trim() === '') {
    if (isProduction) {
      return { allowed: false, reason: 'UNCONFIGURED_IN_PRODUCTION' };
    }
    return { allowed: true, reason: 'ALLOWED' };
  }

  if (!demoKey || demoKey.trim() === '') {
    return { allowed: false, reason: 'KEY_REQUIRED' };
  }

  const isMatch = timingSafeKeyCompare(demoKey.trim(), configuredKey.trim());
  return { allowed: isMatch, reason: isMatch ? 'ALLOWED' : 'KEY_INVALID' };
}

export class InvestigationDeadlineExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvestigationDeadlineExceededError';
  }
}

export interface InvestigationExecutionOptions {
  pipeline?: InvestigationPipeline;
  geminiModel?: string;
  signal?: AbortSignal;
  deadlineMs?: number;
  clientIp?: string;
  demoAccessKey?: string;
  dbClient?: IDatabaseClient;
}

/**
 * Validates that server-side provider credentials are configured.
 */
export function checkServerConfiguration(): { isConfigured: boolean; missing: string[] } {
  const missing: string[] = [];
  const geminiKey = process.env['GEMINI_API_KEY'];
  const searchKey =
    process.env['TAVILY_API_KEY'] ||
    process.env['BRAVE_SEARCH_API_KEY'] ||
    process.env['SERPER_API_KEY'];

  if (!geminiKey) missing.push('GEMINI_API_KEY');
  if (!searchKey) {
    missing.push('Search Provider Key (TAVILY_API_KEY / BRAVE_SEARCH_API_KEY / SERPER_API_KEY)');
  }

  return { isConfigured: missing.length === 0, missing };
}

/**
 * Transforms internal InvestigationExecutionResult into frontend-safe InvestigationResponse.
 */
export function formatFrontendResponse(params: {
  requestId: string;
  submittedText: string;
  durationMs: number;
  result: InvestigationExecutionResult;
  modelProvenance: ModelProvenance;
  accessToken?: string;
}): InvestigationResponse {
  const { requestId, submittedText, durationMs, result, modelProvenance } = params;
  const { report, pipelineRun } = result;

  // Format frontend-safe claims
  const claims: FrontendClaimResult[] = report.claims.map((c) => {
    const claimMetric = report.evidenceCoverage?.perClaimMetrics?.[c.id];
    return {
      id: c.id,
      claimText: c.claimText,
      factualStatus: c.factualStatus ?? 'UNVERIFIABLE',
      framingStatus: c.framingStatus ?? 'UNDETERMINED',
      contextNotes: c.contextNotes,
      uncertaintyReasons: c.uncertaintyReasons,
      hasEvaluatedEvidence:
        claimMetric?.hasEvaluatedEvidence ??
        (claimMetric ? claimMetric.completedComparisons > 0 : undefined),
    };
  });

  // Determine per-claim and aggregate source evaluation status from diagnostics
  const sourceClaimOutcomes = new Map<
    string,
    Record<string, 'EVALUATED' | 'BUDGET_SKIPPED' | 'FAILED'>
  >();

  if (result.diagnostics) {
    for (const diag of result.diagnostics) {
      if (!diag.claimId) continue;
      let outcomes = sourceClaimOutcomes.get(diag.sourceId);
      if (!outcomes) {
        outcomes = {};
        sourceClaimOutcomes.set(diag.sourceId, outcomes);
      }

      if (
        diag.matchResult === 'BUDGET_EXCLUDED' ||
        diag.matchResult === 'BUDGET_RESERVED_FOR_FRAMING' ||
        diag.matchResult === 'DEADLINE_SKIPPED' ||
        diag.matchResult === 'SATISFIED_EARLY_STOP'
      ) {
        outcomes[diag.claimId] = 'BUDGET_SKIPPED';
      } else if (diag.matchResult === 'PROVIDER_ERROR') {
        outcomes[diag.claimId] = 'FAILED';
      } else if (
        diag.matchResult === 'EXACT_MATCH' ||
        diag.matchResult === 'NORMALIZED_MATCH' ||
        diag.matchResult === 'REJECTED_NOT_IN_SNAPSHOT' ||
        diag.matchResult === 'NO_QUOTE_PROPOSED'
      ) {
        outcomes[diag.claimId] = 'EVALUATED';
      } else {
        outcomes[diag.claimId] = 'FAILED';
      }
    }
  }

  // Format frontend-safe sources (strictly omitting raw snapshot bodies)
  const sources: FrontendSourceSummary[] = report.sources.map((s) => {
    const perClaim = sourceClaimOutcomes.get(s.id);
    let evaluationStatus: FrontendSourceEvaluationStatus = 'EVALUATED';

    if (!perClaim || Object.keys(perClaim).length === 0) {
      if (
        s.isContextual === true &&
        (!s.discoveredForClaimIds || s.discoveredForClaimIds.length === 0)
      ) {
        const framing = report.statementFraming ?? result.statementFraming;
        evaluationStatus = framing?.contextualSourceIds?.includes(s.id)
          ? 'EVALUATED'
          : 'UNATTEMPTED';
      } else {
        evaluationStatus =
          result.diagnostics && result.diagnostics.length > 0 ? 'UNATTEMPTED' : 'EVALUATED';
      }
    } else {
      const outcomes = Object.values(perClaim);
      const hasEvaluated = outcomes.includes('EVALUATED');
      const hasSkipped = outcomes.includes('BUDGET_SKIPPED');
      const hasFailed = outcomes.includes('FAILED');

      if (hasEvaluated && (hasSkipped || hasFailed)) {
        evaluationStatus = 'PARTIALLY_EVALUATED';
      } else if (hasEvaluated) {
        evaluationStatus = 'EVALUATED';
      } else if (hasFailed) {
        evaluationStatus = 'FAILED';
      } else if (hasSkipped) {
        evaluationStatus = 'BUDGET_SKIPPED';
      } else {
        evaluationStatus = 'UNATTEMPTED';
      }
    }

    return {
      id: s.id,
      url: s.url,
      title: s.title,
      trustTier: s.trustTier ?? 'UNKNOWN_UNVERIFIED',
      snapshotHashSha256: s.snapshotHashSha256 ?? '',
      retrievedAt: s.retrievedAt,
      evaluationStatus,
      perClaimStatus: perClaim && Object.keys(perClaim).length > 0 ? perClaim : undefined,
    };
  });

  // Format ONLY deterministically verified citations
  const citations: FrontendVerifiedCitation[] = [];
  for (const cit of report.citations) {
    const isVerifiedStatus =
      cit.verificationStatus === 'EXACT_MATCH_VERIFIED' ||
      cit.verificationStatus === 'NORMALIZED_MATCH_VERIFIED';

    if (!isVerifiedStatus) {
      // Exclude unverified citation attempts from verified citations list
      continue;
    }

    const span = report.evidenceSpans.find((s) => s.id === cit.evidenceSpanId);
    const source = report.sources.find((s) => s.id === cit.sourceId);

    if (span && source) {
      citations.push({
        id: cit.id,
        claimId: cit.claimId,
        sourceId: cit.sourceId,
        sourceUrl: source.url,
        sourceTitle: source.title,
        quotation: span.exactText,
        offsets: {
          startOffset: span.startOffset,
          endOffset: span.endOffset,
        },
        spanHashSha256: span.spanHashSha256,
        verificationStatus: cit.verificationStatus,
        evidenceSpanId: span.id,
        ...(cit.stance ? { stance: cit.stance } : {}),
        ...(cit.verdictRole ? { verdictRole: cit.verdictRole } : {}),
        ...(cit.evidenceClass ? { evidenceClass: cit.evidenceClass } : {}),
        ...(cit.isContextualSource !== undefined
          ? { isContextualSource: cit.isContextualSource }
          : {}),
      });
    }
  }

  // Overall status comes from the single shared derivation so the API and telemetry agree.
  const technicalNotices = result.technicalNotices ?? report.technicalNotices ?? [];
  const totalCompletedComparisons =
    result.comparisonMetrics?.successfulComparisons ??
    result.report.evidenceCoverage?.evaluatedSources ??
    0;

  const status: InvestigationResponse['status'] = deriveInvestigationStatus({
    pipelineHasFailed: pipelineRun.hasFailed,
    failedComparisons: result.comparisonMetrics?.failedComparisons ?? 0,
    successfulComparisons: result.comparisonMetrics?.successfulComparisons ?? 0,
    completedComparisons: totalCompletedComparisons,
    sourceCount: report.sources.length,
    hasSufficientEvidence: report.hasSufficientEvidence,
    verifiedCitationCount: citations.length,
    technicalNotices,
    unevaluatedClaimCount: countUnevaluatedClaims(report.claims),
  });
  const response: InvestigationResponse = {
    schemaVersion: '2.0.0',
    requestId,
    investigationId: result.investigationId,
    status,
    submittedText,
    generatedAt: report.generatedAt,
    durationMs,
    modelProvenance: withProvidersUsed(modelProvenance, result),
    summary: report.executiveSummary,
    claims,
    sources,
    citations,
    uncertaintyNotes: report.uncertaintyNotes,
    technicalNotices: technicalNotices.length > 0 ? technicalNotices : undefined,
    evidenceCoverage: report.evidenceCoverage
      ? {
          totalDiscoveredSources: report.evidenceCoverage.totalDiscoveredSources,
          atomicSourcesCount: report.evidenceCoverage.atomicSourcesCount,
          contextualSourcesCount: report.evidenceCoverage.contextualSourcesCount,
          evaluatedSources: report.evidenceCoverage.evaluatedSources,
          skippedComparisons: report.evidenceCoverage.skippedComparisons,
          isBudgetExhausted: report.evidenceCoverage.isBudgetExhausted,
          deadlineSkippedComparisons: report.evidenceCoverage.deadlineSkippedComparisons,
          budgetSkippedComparisons: report.evidenceCoverage.budgetSkippedComparisons,
          unevaluatedClaims: report.evidenceCoverage.unevaluatedClaims,
          framingEvaluated: report.evidenceCoverage.framingEvaluated,
          retrieval: report.evidenceCoverage.retrieval,
          isComplete: report.evidenceCoverage.isComplete,
          perClaimMetrics: report.evidenceCoverage.perClaimMetrics,
        }
      : undefined,
    statementFraming:
      (report.statementFraming ?? result.statementFraming)
        ? {
            id: (report.statementFraming ?? result.statementFraming)!.id,
            statement: (report.statementFraming ?? result.statementFraming)!.statement,
            proposedFraming: (report.statementFraming ?? result.statementFraming)!.proposedFraming,
            materialImplication: (report.statementFraming ?? result.statementFraming)!
              .materialImplication,
            missingContext:
              (report.statementFraming ?? result.statementFraming)!.missingContext ?? undefined,
            evidenceOutcome: (report.statementFraming ?? result.statementFraming)!.evidenceOutcome,
            supportingSourceIds: (report.statementFraming ?? result.statementFraming)!
              .supportingSourceIds,
            contextualSourceIds: (report.statementFraming ?? result.statementFraming)!
              .contextualSourceIds,
            verifiedSpans: (report.statementFraming ?? result.statementFraming)!.verifiedSpans.map(
              (v) => ({
                sourceId: v.sourceId,
                sourceUrl: v.sourceUrl,
                spanId: v.spanId,
                exactText: v.exactText,
                startOffset: v.startOffset,
                endOffset: v.endOffset,
                isVerified: v.isVerified,
              }),
            ),
            framingClassification: (report.statementFraming ?? result.statementFraming)!
              .framingClassification,
            explanation: (report.statementFraming ?? result.statementFraming)!.explanation,
            uncertaintyNotes:
              (report.statementFraming ?? result.statementFraming)!.uncertaintyNotes ?? undefined,
            isVerified: (report.statementFraming ?? result.statementFraming)!.isVerified,
            semanticSupportVerified: (report.statementFraming ?? result.statementFraming)!
              .semanticSupportVerified,
            contextualCoverageStatus: (report.statementFraming ?? result.statementFraming)!
              .contextualCoverageStatus,
            contextualConflictDetected: (report.statementFraming ?? result.statementFraming)!
              .contextualConflictDetected,
            ...((report.statementFraming ?? result.statementFraming)!.narrativeSegments
              ? {
                  narrativeSegments: (report.statementFraming ??
                    result.statementFraming)!.narrativeSegments!.map((s) => ({
                    field: s.field,
                    kind: s.kind,
                    text: s.text,
                    spanIds: s.spanIds,
                  })),
                  unsupportedAssertionsRemoved:
                    (report.statementFraming ?? result.statementFraming)!
                      .unsupportedAssertionsRemoved ?? 0,
                }
              : {}),
          }
        : undefined,
    hasSufficientEvidence: report.hasSufficientEvidence,
    persisted: result.persisted,
    persistenceStatus: result.persistenceStatus,
    accessToken: params.accessToken,
  };
  return attachAnalysis(response, result);
}

/**
 * Adds Lens and source lineage (Phase 8). Both are deterministic, make no provider call, and are
 * optional: if either fails, the report is served without it and never fails because of it.
 */
export function attachAnalysis(
  response: InvestigationResponse,
  result?: InvestigationExecutionResult,
): InvestigationResponse {
  const out: InvestigationResponse = { ...response };
  try {
    const report = result?.report;
    const verifiedSpanIds = new Set(
      (report?.verifications ?? [])
        .filter(
          (v) => v.status === 'EXACT_MATCH_VERIFIED' || v.status === 'NORMALIZED_MATCH_VERIFIED',
        )
        .map((v) => v.spanId),
    );
    const spanById = new Map((report?.evidenceSpans ?? []).map((s) => [s.id, s]));
    for (const comp of result?.persistencePayload?.comparisons ?? []) {
      for (const s of comp.omittedOriginalSpans) if (!spanById.has(s.id)) spanById.set(s.id, s);
    }
    const proposedGaps = (report?.contextGaps ?? []).map((g) => {
      const spanId = g.originalEvidenceSpanId ?? g.omittedEvidenceSpanId;
      const span = spanId ? spanById.get(spanId) : undefined;
      return {
        claimId: g.claimId,
        category: g.category,
        description: g.gapDescription,
        ...(span
          ? {
              passage: {
                sourceId: span.sourceId,
                spanId: span.id,
                exactText: span.exactText,
                startOffset: span.startOffset,
                endOffset: span.endOffset,
                containmentVerified: verifiedSpanIds.has(span.id),
              },
            }
          : {}),
      };
    });
    out.lens = buildLensAnalysis({
      statement: response.submittedText,
      claims: response.claims,
      sources: response.sources,
      ...(response.statementFraming ? { statementFraming: response.statementFraming } : {}),
      ...(response.evidenceCoverage ? { evidenceCoverage: response.evidenceCoverage } : {}),
      proposedGaps,
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        level: 'WARN',
        event: 'LENS_ANALYSIS_FAILED',
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      }),
    );
  }
  try {
    if (result?.report) {
      const quotes = new Map<string, string>();
      for (const c of response.citations)
        if (!quotes.has(c.sourceId)) quotes.set(c.sourceId, c.quotation);
      out.sourceLineage = buildSourceLineage(
        result.report.sources,
        result.persistencePayload?.snapshotsBySourceId ?? new Map(),
        quotes,
      );
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        level: 'WARN',
        event: 'LINEAGE_ANALYSIS_FAILED',
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      }),
    );
  }
  return out;
}

/**
 * Adds the provider and model ids that actually served this investigation, so a report that used
 * a fallback is never presented as if the primary model alone produced it.
 */
export function withProvidersUsed(
  base: ModelProvenance,
  result: InvestigationExecutionResult,
): ModelProvenance {
  const outcomes = result.telemetry?.routing?.llm?.outcomesByEndpoint;
  if (!outcomes) return base;
  const used = Object.entries(outcomes)
    .filter(([, counts]) => (counts['SUCCESS'] ?? 0) > 0)
    .map(([id]) => id)
    .sort();
  return used.length > 0 ? { ...base, providersUsed: used } : base;
}

/**
 * Creates a configured production-ready InvestigationPipeline instance.
 */
export function createProductionPipeline(
  options: InvestigationExecutionOptions = {},
  /** Option overrides (Phase 8 Challenge uses its own request budget). */
  overrides: Partial<InvestigationPipelineOptions> = {},
): {
  pipeline: InvestigationPipeline;
  modelProvenance: ModelProvenance;
} {
  if (options.pipeline) {
    return {
      pipeline: options.pipeline,
      modelProvenance: {
        requestedModel: options.geminiModel ?? 'test-model',
        actualModel: options.geminiModel ?? 'test-model',
      },
    };
  }

  const configuredModel =
    options.geminiModel ?? process.env['GEMINI_MODEL'] ?? 'gemini-3.1-flash-lite';

  const geminiProvider = new GeminiLLMProvider({
    apiKey: process.env['GEMINI_API_KEY'],
    model: configuredModel,
    defaultTimeoutMs: 25000,
  });

  const modelProvenance = geminiProvider.getModelProvenance();

  const budgetConfig = loadValidatedBudgetConfig(process.env);

  const routing = isModelRoutingActive() ? getRouterRuntime() : null;
  const pipeline = new InvestigationPipeline({
    ...(routing
      ? {
          llmProviderFactory: (coordinator) =>
            new ProviderRouter({
              coordinator,
              endpoints: routing.llmEndpoints,
              registry: routing.registry,
              confidentialRoutingEnabled: routing.confidentialRoutingEnabled,
              contractFingerprint: (task, promptVersion) =>
                behaviorContracts?.get(task, promptVersion),
            }),
        }
      : { llmProvider: geminiProvider }),
    searchProvider: getProductionSearchProvider(),
    fetchProvider: new SafeContentFetchProvider({ maxBytes: 1024 * 1024 }),
    maxCandidatesPerClaim: 3,
    fetchTimeoutMs: 10000,
    maxTotalBudget: budgetConfig.maxTotalBudget,
    protectedComparisonBudget: budgetConfig.protectedComparisonBudget,
    reservedForFraming: budgetConfig.reservedForFraming,
    maxRequestsPerWindow: budgetConfig.maxRequestsPerWindow,
    rollingWindowMs: budgetConfig.rollingWindowMs,
    comparisonConcurrency: budgetConfig.maxConcurrency,
    investigationTimeoutMs: budgetConfig.investigationTimeoutMs,
    framingReserveMs: budgetConfig.framingReserveMs,
    maxRetries: budgetConfig.maxRetries,
    requestPacingMs: budgetConfig.minIntervalMs,
    sharedLimiter: getSharedProviderLimiter(),
    // The web layer persists evidence and the report record together in one transaction
    // (report-store.ts), so the pipeline's built-in persistence stays off here.
    dbClient: undefined,
    ...overrides,
  });

  return { pipeline, modelProvenance };
}

/**
 * Core investigation execution logic, decoupled from NextRequest for straightforward testing.
 */
export async function executeInvestigationRequest(
  rawBody: string,
  contentType: string | null,
  requestId: string,
  options: InvestigationExecutionOptions = {},
): Promise<{
  status: number;
  body: InvestigationResponse | InvestigationErrorResponse;
  headers?: Record<string, string>;
}> {
  // 1. Enforce application/json media type
  if (!contentType || !contentType.toLowerCase().includes('application/json')) {
    return {
      status: 415,
      body: {
        error: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Unsupported Content-Type header. Expected application/json.',
        requestId,
      },
    };
  }

  // 2. Enforce raw body byte size limit
  const bodyBytes = Buffer.byteLength(rawBody, 'utf8');
  if (bodyBytes > MAX_RAW_BODY_BYTES) {
    return {
      status: 413,
      body: {
        error: 'PAYLOAD_TOO_LARGE',
        message: `Request body exceeds maximum size limit of ${MAX_RAW_BODY_BYTES / 1024} KB.`,
        requestId,
      },
    };
  }

  // 3. Parse JSON safely
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return {
      status: 400,
      body: {
        error: 'MALFORMED_JSON',
        message: 'Request body must be valid JSON.',
        requestId,
      },
    };
  }

  // 4. Validate schema with Zod
  const validation = InvestigationRequestSchema.safeParse(parsedJson);
  if (!validation.success) {
    const firstIssue = validation.error.issues[0]?.message ?? 'Invalid request payload.';
    return {
      status: 400,
      body: {
        error: 'VALIDATION_ERROR',
        message: firstIssue,
        requestId,
        details: validation.error.format(),
      },
    };
  }

  const { text } = validation.data;

  // 4a. Demo Access Key verification (timing-safe check; required in production)
  const demoCheck = validateDemoAccess(options.demoAccessKey);
  if (!demoCheck.allowed) {
    if (demoCheck.reason === 'UNCONFIGURED_IN_PRODUCTION') {
      return {
        status: 503,
        body: {
          error: 'CONFIGURATION_ERROR',
          message:
            'Server DEMO_ACCESS_KEY must be explicitly configured in production to guard live investigations.',
          requestId,
        },
      };
    }
    return {
      status: 401,
      body: {
        error: 'DEMO_ACCESS_REQUIRED',
        message: 'A valid demo access key is required to use this service.',
        requestId,
      },
    };
  }

  // 4b. Client IP sliding-window throttling
  if (options.clientIp) {
    const throttleCheck = checkClientThrottle(options.clientIp);
    if (!throttleCheck.allowed) {
      return {
        status: 429,
        body: {
          error: 'CLIENT_THROTTLED',
          message:
            'Too many investigation requests from this client. Please wait before submitting again.',
          requestId,
        },
        headers: {
          'Retry-After': String(throttleCheck.retryAfterSeconds ?? 60),
        },
      };
    }
  }

  // 4c. Process-wide global investigation allowance
  const allowance = getProcessAllowanceState();
  if (allowance.exhausted) {
    return {
      status: 429,
      body: {
        error: 'GLOBAL_ALLOWANCE_EXHAUSTED',
        message:
          'The server demonstration quota has been reached for this server process (process limit exceeded). This limit resets when the application process restarts or when reconfigured by the administrator.',
        requestId,
      },
    };
  }

  // 5. Check server configuration (credentials must be present)
  if (!options.pipeline) {
    const configCheck = checkServerConfiguration();
    if (!configCheck.isConfigured) {
      return {
        status: 503,
        body: {
          error: 'CONFIGURATION_ERROR',
          message: 'Server-side provider credentials are not configured.',
          requestId,
          details: { missing: configCheck.missing },
        },
      };
    }
  }

  // 6. Concurrency guard: limit concurrent investigations per instance
  const acquired = tryAcquireConcurrencySlot();
  if (!acquired) {
    return {
      status: 503,
      body: {
        error: 'SERVER_BUSY',
        message:
          'Server is currently at maximum concurrent investigation capacity. Please retry shortly.',
        requestId,
      },
      headers: {
        'Retry-After': '5',
      },
    };
  }
  incrementProcessAllowance();

  try {
    const attempt = await runInvestigationAttempt({
      text,
      requestId,
      options,
      issueAccessToken: true,
    });
    if (attempt.kind === 'ERROR') {
      return { status: attempt.status, body: attempt.body, headers: attempt.headers };
    }

    // Anonymous demo-mode runs are persisted only when a database is configured, under the hash
    // of their one-time access token. They never receive an owner.
    let response = attempt.response;
    const dbClient = options.dbClient ?? getDatabaseClient();
    if (dbClient && attempt.accessTokenHash) {
      const persisted = await persistLegacyTokenReport(dbClient, {
        result: attempt.result,
        response,
        accessTokenHash: attempt.accessTokenHash,
      });
      response = persisted
        ? { ...response, persisted: true, persistenceStatus: 'PERSISTED' }
        : { ...response, persisted: false, persistenceStatus: 'PERSISTENCE_FAILED' };
    }

    return { status: 200, body: response };
  } finally {
    releaseConcurrencySlot();
  }
}

export interface InvestigationAttemptInput {
  text: string;
  requestId: string;
  options?: InvestigationExecutionOptions;
  /** Generate a one-time report access token (anonymous demo mode only). */
  issueAccessToken?: boolean;
  /** Use this investigation id (durable jobs create the row before the run). */
  investigationId?: string;
  /** Cancels the run: owner cancellation, lost lease or shutdown. */
  signal?: AbortSignal;
  /** Overrides the service deadline, for example to respect a job deadline. */
  deadlineMs?: number;
  onStageEvent?: (record: StageExecutionRecord) => void;
  /**
   * The submitted document whose selected scope is the investigation text. Claims are mapped
   * back to document regions and the input extraction policy is applied before formatting.
   */
  inputDocument?: PreparedDocument;
  /**
   * Expected check blocks for Editorial Review child investigations.
   */
  reviewCheckBlocks?: Array<{ blockId: string; scopeStart: number; scopeEnd: number }>;
}

export type InvestigationAttemptResult =
  | {
      kind: 'REPORT';
      response: InvestigationResponse;
      result: InvestigationExecutionResult;
      durationMs: number;
      accessTokenHash?: string;
    }
  | {
      kind: 'ERROR';
      status: number;
      body: InvestigationErrorResponse;
      headers?: Record<string, string>;
      /** Stable error code (equals body.error). */
      errorCode: string;
    };

/**
 * Runs one investigation attempt with the service deadline and maps every outcome to either a
 * formatted report or a typed error. Shared by the synchronous demo endpoint and the durable job
 * worker so both produce identical reports and identical error codes. Callers own admission
 * control (throttles, allowances, concurrency slots).
 */
export async function runInvestigationAttempt(
  input: InvestigationAttemptInput,
): Promise<InvestigationAttemptResult> {
  const { text, requestId } = input;
  const options = input.options ?? {};
  const error = (
    status: number,
    body: InvestigationErrorResponse,
    headers?: Record<string, string>,
  ): InvestigationAttemptResult => ({
    kind: 'ERROR',
    status,
    body,
    headers,
    errorCode: body.error,
  });

  const startTime = Date.now();
  console.log(
    JSON.stringify({
      level: 'INFO',
      event: 'INVESTIGATION_REQUEST_START',
      requestId,
      textLength: text.length,
      timestamp: new Date().toISOString(),
    }),
  );

  try {
    if (!options.pipeline && isModelRoutingActive()) await ensureBehaviorContracts();
    const { pipeline, modelProvenance } = createProductionPipeline(options);
    const budgetConfig = loadValidatedBudgetConfig(process.env);
    const deadlineMs = input.deadlineMs ?? options.deadlineMs ?? budgetConfig.serviceDeadlineMs;
    const abortController = new AbortController();

    for (const signal of [options.signal, input.signal]) {
      if (!signal) continue;
      if (signal.aborted) {
        abortController.abort(signal.reason);
      } else {
        signal.addEventListener('abort', () => abortController.abort(signal.reason), {
          once: true,
        });
      }
    }

    let timerId: ReturnType<typeof setTimeout> | undefined;
    const deadlinePromise = new Promise<never>((_, reject) => {
      timerId = setTimeout(() => {
        const deadlineErr = new InvestigationDeadlineExceededError(
          `Investigation exceeded allocated execution deadline of ${deadlineMs}ms.`,
        );
        abortController.abort(deadlineErr);
        reject(deadlineErr);
      }, deadlineMs);
    });

    let reportAccessToken: string | undefined;
    let accessTokenHash: string | undefined;
    if (input.issueAccessToken) {
      reportAccessToken =
        crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
      accessTokenHash = crypto.createHash('sha256').update(reportAccessToken).digest('hex');
    }

    let result: InvestigationExecutionResult;
    try {
      result = await Promise.race([
        pipeline.runInvestigation(text, {
          signal: abortController.signal,
          deadlineMs,
          metadata: accessTokenHash ? { accessTokenHash } : undefined,
          investigationId: input.investigationId,
          onStageEvent: input.onStageEvent,
          ...(input.reviewCheckBlocks ? { reviewCheckBlocks: input.reviewCheckBlocks } : {}),
        }),
        deadlinePromise,
      ]);
    } finally {
      if (timerId) clearTimeout(timerId);
    }
    const durationMs = Date.now() - startTime;

    if (result.pipelineRun.hasFailed) {
      const errorMsg =
        result.pipelineRun.fatalError?.errorMessage ?? 'Pipeline failed before completing result.';
      console.error(
        JSON.stringify({
          level: 'ERROR',
          event: 'INVESTIGATION_PIPELINE_FAILED',
          requestId,
          durationMs,
          // Category only. Stage messages can contain provider output or user text.
          failureCategory: classifyProviderFailure(new Error(errorMsg)),
        }),
      );
      const isUpstreamUnavailable =
        errorMsg.toLowerCase().includes('upstream') ||
        errorMsg.includes('503') ||
        errorMsg.includes('502') ||
        errorMsg.toLowerCase().includes('high demand') ||
        errorMsg.toLowerCase().includes('rate limit') ||
        errorMsg.toLowerCase().includes('timeout') ||
        errorMsg.toLowerCase().includes('provider');

      return error(
        isUpstreamUnavailable ? 503 : 500,
        {
          error: isUpstreamUnavailable
            ? 'UPSTREAM_PROVIDER_UNAVAILABLE'
            : 'PIPELINE_EXECUTION_FAILED',
          // Static text only. The stage message can contain provider output or submitted text.
          message: isUpstreamUnavailable
            ? 'Upstream AI provider is temporarily unavailable or experiencing high demand. Please retry shortly.'
            : 'The investigation could not be completed because of an internal error.',
          requestId,
        },
        isUpstreamUnavailable ? { 'Retry-After': '5' } : undefined,
      );
    }

    let regions: ReturnType<typeof mapClaimRegions> | undefined;
    if (input.inputDocument) {
      regions = mapClaimRegions(input.inputDocument, result.report.claims);
      applyInputExtractionPolicy(result, regions, input.inputDocument);
    }

    let response = formatFrontendResponse({
      requestId,
      submittedText: text,
      durationMs,
      result,
      modelProvenance,
      accessToken: reportAccessToken,
    });
    if (input.inputDocument && regions) {
      response = attachInputDocument(response, input.inputDocument, regions);
    }

    console.log(
      JSON.stringify({
        level: 'INFO',
        event: 'INVESTIGATION_REQUEST_SUCCESS',
        requestId,
        investigationId: response.investigationId,
        durationMs,
        status: response.status,
        technicalNoticeCodes: Array.from(
          new Set((response.technicalNotices ?? []).map((n) => n.code)),
        ),
        claimsCount: response.claims.length,
        sourcesCount: response.sources.length,
        citationsCount: response.citations.length,
        timestamp: new Date().toISOString(),
      }),
    );

    return { kind: 'REPORT', response, result, durationMs, accessTokenHash };
  } catch (err: unknown) {
    const durationMs = Date.now() - startTime;
    const errorName = err instanceof Error ? err.name : 'UnknownError';
    const errorMessage = err instanceof Error ? err.message : String(err);

    console.error(
      JSON.stringify({
        level: 'ERROR',
        event: 'INVESTIGATION_REQUEST_ERROR',
        requestId,
        durationMs,
        errorName,
        // Category only. The raw message can contain provider output or user text.
        failureCategory: classifyProviderFailure(err),
      }),
    );

    if (
      err instanceof InvestigationDeadlineExceededError ||
      (err instanceof Error && err.name === 'InvestigationDeadlineExceededError')
    ) {
      return error(504, {
        error: 'DEADLINE_EXCEEDED',
        message: 'Investigation exceeded the allocated execution deadline. Please retry shortly.',
        requestId,
      });
    }

    if (err instanceof SearchAuthError || err instanceof GeminiAuthError) {
      return error(503, {
        error: 'PROVIDER_AUTH_ERROR',
        message: 'Upstream provider authentication failed. Please verify API keys.',
        requestId,
      });
    }

    if (err instanceof GeminiRateLimitError) {
      return error(
        503,
        {
          error: 'PROVIDER_RATE_LIMIT',
          message: 'Upstream LLM provider rate limit exceeded. Please retry in a few moments.',
          requestId,
        },
        { 'Retry-After': '10' },
      );
    }

    const isUpstreamFailure =
      err instanceof GeminiProviderError ||
      errorMessage.includes('503') ||
      errorMessage.includes('502') ||
      errorMessage.toLowerCase().includes('high demand') ||
      errorMessage.toLowerCase().includes('upstream') ||
      errorMessage.toLowerCase().includes('timeout') ||
      errorMessage.toLowerCase().includes('timed out') ||
      errorMessage.toLowerCase().includes('rate limit');

    if (isUpstreamFailure) {
      return error(
        503,
        {
          error: 'UPSTREAM_PROVIDER_UNAVAILABLE',
          message:
            'Upstream AI provider is temporarily unavailable or experiencing high demand. Please retry shortly.',
          requestId,
        },
        { 'Retry-After': '5' },
      );
    }

    return error(500, {
      error: 'INTERNAL_ERROR',
      message: 'An unexpected internal error occurred during the investigation.',
      requestId,
    });
  }
}
