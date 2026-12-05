import type { RoutingTelemetry, SearchRoutingTelemetry } from '@ghostwriter/providers';
import type {
  ClaimSourceComparisonMetrics,
  EvidenceCollectionMetrics,
  SourceDiscoveryMetrics,
  StatementFramingEvidenceOutcome,
  StageExecutionRecord,
  TechnicalNotice,
} from '@ghostwriter/core';
import type { ProviderBudgetTelemetry } from '@ghostwriter/providers';
import type { InvestigationOutcomeStatus } from './status';

/**
 * Structured per-investigation telemetry.
 *
 * Redaction by construction: every field is a number, a boolean, or a value from a fixed set
 * (stage names, enum outcomes, notice codes, a validated commit hash). There is no field that
 * can hold a prompt, user text, a URL, a query, a snapshot, an error message or a secret.
 * `resolveDeploymentCommit` is the only free-form input and it accepts hexadecimal only.
 */
export interface InvestigationTelemetry {
  schemaVersion: 1;
  deploymentCommit?: string;
  totalDurationMs: number;
  stageDurationsMs: Record<string, number>;
  provider: {
    logicalOperations: number;
    physicalAttempts: number;
    retries: number;
    retriesBlockedByReservation: number;
    timeReservedSkips: number;
    rateLimitHits: number;
    rateLimitWaitMs: number;
    backoffWaitMs: number;
    budgetExclusions: number;
    cancelledOperations: number;
    peakConcurrency: number;
    attemptsByPriority: Record<string, number>;
    attemptOutcomes: Record<string, number>;
  };
  discovery?: SourceDiscoveryMetrics;
  evidenceCollection?: EvidenceCollectionMetrics;
  /** Model and search routing counts. Provider and model ids and counts only. */
  routing?: { llm?: RoutingTelemetry; search?: SearchRoutingTelemetry };
  comparisons: {
    sources: number;
    attempted: number;
    successful: number;
    failed: number;
    skipped: number;
    deadlineSkipped: number;
    timeReservedSkipped: number;
    rateWindowSkipped: number;
    budgetSkipped: number;
    failuresByCategory: Record<string, number>;
  };
  framing: {
    started: boolean;
    remainingRequestBudgetAtStart?: number;
    remainingTimeMsAtStart?: number;
    outcome?: StatementFramingEvidenceOutcome;
    /** True when deterministic analysis released the capacity held for framing. */
    reservationsReleased?: boolean;
  };
  technicalNoticeCodes: string[];
  finalStatus: InvestigationOutcomeStatus;
  /** Present only when the investigation threw before producing a report. */
  failureCategory?: string;
}

const COMMIT_ENV_KEYS = [
  'RENDER_GIT_COMMIT',
  'GIT_COMMIT',
  'SOURCE_VERSION',
  'VERCEL_GIT_COMMIT_SHA',
];
const COMMIT_PATTERN = /^[0-9a-f]{7,64}$/i;

/** Returns the deployed commit identity if the platform provides a valid hexadecimal hash. */
export function resolveDeploymentCommit(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  for (const key of COMMIT_ENV_KEYS) {
    const value = env[key]?.trim();
    if (value && COMMIT_PATTERN.test(value)) {
      return value.toLowerCase();
    }
  }
  return undefined;
}

function diffRecord(
  before: Record<string, number> = {},
  after: Record<string, number> = {},
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const key of Object.keys(after)) {
    const delta = (after[key] ?? 0) - (before[key] ?? 0);
    if (delta !== 0) result[key] = delta;
  }
  return result;
}

export function stageDurationsFromHistory(history: StageExecutionRecord[]): Record<string, number> {
  const durations: Record<string, number> = {};
  for (const record of history) {
    if (!record.startedAt || !record.completedAt) continue;
    const ms = Date.parse(record.completedAt) - Date.parse(record.startedAt);
    if (Number.isFinite(ms) && ms >= 0) {
      durations[record.stage] = (durations[record.stage] ?? 0) + ms;
    }
  }
  return durations;
}

export function buildInvestigationTelemetry(params: {
  totalDurationMs: number;
  stageHistory: StageExecutionRecord[];
  providerBefore?: ProviderBudgetTelemetry;
  providerAfter?: ProviderBudgetTelemetry;
  discovery?: SourceDiscoveryMetrics;
  evidenceCollection?: EvidenceCollectionMetrics;
  comparison?: ClaimSourceComparisonMetrics;
  framing: InvestigationTelemetry['framing'];
  routing?: InvestigationTelemetry['routing'];
  technicalNotices: TechnicalNotice[];
  finalStatus: InvestigationOutcomeStatus;
  deploymentCommit?: string;
  failureCategory?: string;
}): InvestigationTelemetry {
  const before = params.providerBefore;
  const after = params.providerAfter;
  const delta = (key: keyof ProviderBudgetTelemetry): number =>
    Math.max(0, Number(after?.[key] ?? 0) - Number(before?.[key] ?? 0));

  const failuresByCategory: Record<string, number> = {};
  for (const reason of params.comparison?.failureReasons ?? []) {
    const key = reason.category ?? 'PROVIDER_UNAVAILABLE';
    failuresByCategory[key] = (failuresByCategory[key] ?? 0) + 1;
  }

  const cmp = params.comparison;
  return {
    schemaVersion: 1,
    ...(params.deploymentCommit ? { deploymentCommit: params.deploymentCommit } : {}),
    totalDurationMs: params.totalDurationMs,
    stageDurationsMs: stageDurationsFromHistory(params.stageHistory),
    provider: {
      logicalOperations: delta('logicalOperations'),
      physicalAttempts: delta('physicalAttempts'),
      retries: delta('retryAttempts'),
      retriesBlockedByReservation: delta('retriesBlockedByReservation'),
      timeReservedSkips: delta('timeReservedSkips'),
      rateLimitHits: delta('rateLimitHits'),
      rateLimitWaitMs: delta('rateLimitWaitMs'),
      backoffWaitMs: delta('backoffWaitMs'),
      budgetExclusions: delta('budgetExclusions'),
      cancelledOperations: delta('cancelledOperations'),
      peakConcurrency: after?.peakConcurrency ?? 0,
      attemptsByPriority: diffRecord(before?.attemptsByPriority, after?.attemptsByPriority),
      attemptOutcomes: diffRecord(before?.attemptOutcomes, after?.attemptOutcomes),
    },
    ...(params.discovery ? { discovery: params.discovery } : {}),
    ...(params.evidenceCollection ? { evidenceCollection: params.evidenceCollection } : {}),
    ...(params.routing ? { routing: params.routing } : {}),
    comparisons: {
      sources: cmp?.totalSources ?? 0,
      attempted: cmp?.attemptedComparisons ?? 0,
      successful: cmp?.successfulComparisons ?? 0,
      failed: cmp?.failedComparisons ?? 0,
      skipped: cmp?.skippedComparisons ?? 0,
      deadlineSkipped: cmp?.deadlineSkippedCount ?? 0,
      timeReservedSkipped: cmp?.timeReservedSkippedCount ?? 0,
      rateWindowSkipped: cmp?.rateWindowSkippedCount ?? 0,
      budgetSkipped: cmp?.budgetSkippedCount ?? 0,
      failuresByCategory,
    },
    framing: params.framing,
    technicalNoticeCodes: Array.from(new Set(params.technicalNotices.map((n) => n.code))),
    finalStatus: params.finalStatus,
    ...(params.failureCategory ? { failureCategory: params.failureCategory } : {}),
  };
}

/** Emits one structured log line. Telemetry is redacted by construction (see above). */
export function logInvestigationTelemetry(
  telemetry: InvestigationTelemetry,
  context: { investigationId: string },
): void {
  console.log(
    JSON.stringify({
      level: 'INFO',
      event: 'INVESTIGATION_TELEMETRY',
      investigationId: context.investigationId,
      timestamp: new Date().toISOString(),
      telemetry,
    }),
  );
}
