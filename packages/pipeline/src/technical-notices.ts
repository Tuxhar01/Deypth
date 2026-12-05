import type {
  ClaimSourceComparisonMetrics,
  EvidenceCollectionMetrics,
  SourceDiscoveryMetrics,
  StatementFramingEvidenceOutcome,
  TechnicalNotice,
  TechnicalNoticeCode,
} from '@ghostwriter/core';

/**
 * Technical notice codes that mean the investigation is technically incomplete in a way the
 * user should see in the overall status. Search and fetch gaps are routine (pages block bots,
 * links rot) and BUDGET_RESERVED is the normal protective mode, so they are informational.
 */
export const STATUS_DRIVING_NOTICE_CODES: ReadonlySet<TechnicalNoticeCode> = new Set([
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_RATE_LIMITED',
  'REQUEST_TIMEOUT',
  'DEADLINE_EXHAUSTED',
  'BUDGET_EXHAUSTED',
  'PROVIDERS_EXHAUSTED',
  'NO_QUALIFIED_PROVIDER',
  'CONFIDENTIALITY_BLOCKED',
]);

export interface TechnicalNoticeInput {
  comparison?: ClaimSourceComparisonMetrics;
  discovery?: SourceDiscoveryMetrics;
  evidence?: EvidenceCollectionMetrics;
  framingOutcome?: StatementFramingEvidenceOutcome;
}

/**
 * Builds one notice per distinct cause. Messages carry counts only: no provider error text,
 * URLs, queries or user content.
 */
export function buildTechnicalNotices(input: TechnicalNoticeInput): TechnicalNotice[] {
  const notices: TechnicalNotice[] = [];
  const push = (code: TechnicalNoticeCode, message: string, count?: number) => {
    if (!notices.some((n) => n.code === code && n.message === message)) {
      notices.push({ code, message, ...(count !== undefined ? { count } : {}) });
    }
  };

  const cmp = input.comparison;
  if (cmp) {
    const byCategory: Record<string, number> = {};
    for (const reason of cmp.failureReasons) {
      const key =
        reason.category ?? (reason.isTimeout ? 'REQUEST_TIMEOUT' : 'PROVIDER_UNAVAILABLE');
      byCategory[key] = (byCategory[key] ?? 0) + 1;
    }
    const providerUnavailable =
      (byCategory['PROVIDER_UNAVAILABLE'] ?? 0) + (byCategory['INVALID_MODEL_OUTPUT'] ?? 0);
    if (providerUnavailable > 0) {
      push(
        'PROVIDER_UNAVAILABLE',
        `Technical notice: ${providerUnavailable} of ${cmp.totalSources} evidence source(s) could not be evaluated due to temporary AI provider unavailability.`,
        providerUnavailable,
      );
    }
    const routing: Array<[string, TechnicalNoticeCode, string]> = [
      [
        'PROVIDERS_EXHAUSTED',
        'PROVIDERS_EXHAUSTED',
        'every eligible AI provider failed or was unavailable',
      ],
      [
        'NO_QUALIFIED_PROVIDER',
        'NO_QUALIFIED_PROVIDER',
        'no AI provider is qualified for this task',
      ],
      [
        'CONFIDENTIALITY_BLOCKED',
        'CONFIDENTIALITY_BLOCKED',
        'no AI route with a verified confidentiality policy is available',
      ],
    ];
    for (const [category, code, cause] of routing) {
      const n = byCategory[category] ?? 0;
      if (n > 0) {
        push(
          code,
          `Technical notice: ${n} evidence comparison(s) could not be completed because ${cause}.`,
          n,
        );
      }
    }
    if ((byCategory['RATE_LIMITED'] ?? 0) > 0) {
      const n = byCategory['RATE_LIMITED']!;
      push(
        'PROVIDER_RATE_LIMITED',
        `Technical notice: ${n} evidence comparison(s) could not be completed because the AI provider rate limit was reached.`,
        n,
      );
    }
    if ((byCategory['REQUEST_TIMEOUT'] ?? 0) > 0) {
      const n = byCategory['REQUEST_TIMEOUT']!;
      push(
        'REQUEST_TIMEOUT',
        `Technical notice: ${n} evidence comparison(s) were abandoned because the AI provider request timed out.`,
        n,
      );
    }
    const timeReserved = cmp.timeReservedSkippedCount ?? 0;
    const rateWindow = cmp.rateWindowSkippedCount ?? 0;
    const hardDeadline = Math.max(0, (cmp.deadlineSkippedCount ?? 0) - timeReserved - rateWindow);
    if (hardDeadline > 0) {
      push(
        'DEADLINE_EXHAUSTED',
        `Technical notice: ${hardDeadline} candidate comparison(s) were not run because the investigation deadline was reached.`,
        hardDeadline,
      );
    }
    if (timeReserved > 0) {
      push(
        'TIME_RESERVED',
        `Coverage notice: ${timeReserved} candidate comparison(s) were not run to keep wall-clock time for statement framing. The investigation deadline itself was not reached.`,
        timeReserved,
      );
    }
    if (rateWindow > 0) {
      push(
        'PROVIDER_RATE_LIMITED',
        `Technical notice: ${rateWindow} candidate comparison(s) were not run because provider request capacity (rate window or quota) was not available before the deadline.`,
        rateWindow,
      );
    }
    if ((cmp.budgetSkippedCount ?? 0) > 0) {
      const n = cmp.budgetSkippedCount!;
      push(
        'BUDGET_RESERVED',
        `Coverage notice: ${n} candidate comparison(s) were skipped to preserve provider request budget for statement framing.`,
        n,
      );
    }
  }

  const disc = input.discovery;
  if (disc && (disc.searchesFailed > 0 || disc.searchesSkippedForDeadline > 0)) {
    const n = disc.searchesFailed + disc.searchesSkippedForDeadline;
    push(
      'SEARCH_INCOMPLETE',
      `Technical notice: ${n} web search(es) failed or were not run before the discovery time limit, so discovered sources may be incomplete.`,
      n,
    );
  }

  const ev = input.evidence;
  if (ev && ev.fetchesFailed + ev.fetchesTimedOut + ev.fetchesCancelled > 0) {
    const n = ev.fetchesFailed + ev.fetchesTimedOut + ev.fetchesCancelled;
    push(
      'FETCH_INCOMPLETE',
      `Technical notice: ${n} candidate source page(s) could not be retrieved, so evidence coverage may be incomplete.`,
      n,
    );
  }

  switch (input.framingOutcome) {
    case 'INVESTIGATION_TIMEOUT':
      push(
        'DEADLINE_EXHAUSTED',
        'Technical notice: statement framing could not be completed before the investigation deadline.',
      );
      break;
    case 'PROVIDER_QUOTA_EXCEEDED':
      push(
        'PROVIDER_RATE_LIMITED',
        'Technical notice: statement framing could not be completed because the AI provider rate limit was reached.',
      );
      break;
    case 'PROVIDER_UNAVAILABLE':
      push(
        'PROVIDER_UNAVAILABLE',
        'Technical notice: statement framing could not be completed because the AI provider was unavailable.',
      );
      break;
    case 'BUDGET_EXHAUSTED':
      push(
        'BUDGET_EXHAUSTED',
        'Technical notice: statement framing could not be completed because the provider request budget was exhausted.',
      );
      break;
    default:
      break;
  }

  return notices;
}

/** Framing outcomes that mean the optional stage could not run to a finding for a technical reason. */
export function isFramingTechnicalFailure(outcome?: StatementFramingEvidenceOutcome): boolean {
  return (
    outcome === 'INVESTIGATION_TIMEOUT' ||
    outcome === 'PROVIDER_QUOTA_EXCEEDED' ||
    outcome === 'PROVIDER_UNAVAILABLE' ||
    outcome === 'BUDGET_EXHAUSTED'
  );
}

export function hasStatusDrivingNotice(notices: TechnicalNotice[]): boolean {
  return notices.some((n) => STATUS_DRIVING_NOTICE_CODES.has(n.code));
}
