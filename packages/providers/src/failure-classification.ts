import {
  BudgetExhaustedError,
  BudgetReservedError,
  FramingTimeReservedError,
  GeminiAuthError,
  GeminiRateLimitError,
  InvestigationTimeoutError,
  ConfidentialityBlockedError,
  MalformedModelOutputError,
  ModelOutputSchemaError,
  NoQualifiedProviderError,
  ProviderAuthError,
  ProviderPaymentRequiredError,
  ProviderRateLimitError,
  ProvidersExhaustedError,
  ProviderQuotaExhaustedError,
  RateWindowWaitError,
  SearchAuthError,
} from './errors';

/**
 * Cause categories for a failed or skipped external operation.
 *
 * Only the categories in `PROVIDER_CAUSED_FAILURE_CATEGORIES` mean that a provider misbehaved.
 * Budget, reservation, deadline and cancellation outcomes are internal decisions and must
 * never be reported as provider unavailability.
 */
export const PROVIDER_FAILURE_CATEGORIES = [
  'BUDGET_RESERVED',
  'DEADLINE_RESERVED',
  'BUDGET_EXHAUSTED',
  'DEADLINE_EXHAUSTED',
  'RATE_WINDOW_WAIT',
  'QUOTA_EXHAUSTED',
  'PROVIDERS_EXHAUSTED',
  'NO_QUALIFIED_PROVIDER',
  'CONFIDENTIALITY_BLOCKED',
  'CANCELLED',
  'AUTHENTICATION',
  'RATE_LIMITED',
  'REQUEST_TIMEOUT',
  'INVALID_MODEL_OUTPUT',
  'PROVIDER_UNAVAILABLE',
] as const;

export type ProviderFailureCategory = (typeof PROVIDER_FAILURE_CATEGORIES)[number];

export const PROVIDER_CAUSED_FAILURE_CATEGORIES: ReadonlySet<ProviderFailureCategory> = new Set([
  'RATE_LIMITED',
  'REQUEST_TIMEOUT',
  'INVALID_MODEL_OUTPUT',
  'PROVIDER_UNAVAILABLE',
  'PROVIDERS_EXHAUSTED',
]);

export function isProviderCausedFailure(category: ProviderFailureCategory): boolean {
  return PROVIDER_CAUSED_FAILURE_CATEGORIES.has(category);
}

/**
 * Classifies an error into a failure category without exposing its message.
 * Messages can contain URLs or user text and must not be forwarded to telemetry.
 */
export function classifyProviderFailure(err: unknown): ProviderFailureCategory {
  if (err instanceof FramingTimeReservedError) return 'DEADLINE_RESERVED';
  if (err instanceof BudgetReservedError) return 'BUDGET_RESERVED';
  if (err instanceof BudgetExhaustedError) return 'BUDGET_EXHAUSTED';
  if (err instanceof RateWindowWaitError) return 'RATE_WINDOW_WAIT';
  if (err instanceof ProviderQuotaExhaustedError) return 'QUOTA_EXHAUSTED';
  if (err instanceof InvestigationTimeoutError) return 'DEADLINE_EXHAUSTED';
  if (err instanceof ConfidentialityBlockedError) return 'CONFIDENTIALITY_BLOCKED';
  if (err instanceof NoQualifiedProviderError) return 'NO_QUALIFIED_PROVIDER';
  if (err instanceof ProvidersExhaustedError) return 'PROVIDERS_EXHAUSTED';
  if (err instanceof ProviderPaymentRequiredError) return 'QUOTA_EXHAUSTED';
  if (err instanceof ProviderRateLimitError) return 'RATE_LIMITED';
  if (err instanceof ModelOutputSchemaError) return 'INVALID_MODEL_OUTPUT';
  if (
    err instanceof GeminiAuthError ||
    err instanceof SearchAuthError ||
    err instanceof ProviderAuthError
  ) {
    return 'AUTHENTICATION';
  }

  const name = err instanceof Error ? err.name : '';
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();

  if (name === 'InvestigationDeadlineExceededError') return 'DEADLINE_EXHAUSTED';
  if (name === 'AbortError' || lower.includes('cancelled') || lower.includes('aborted')) {
    return 'CANCELLED';
  }
  if (
    err instanceof GeminiRateLimitError ||
    message.includes('429') ||
    message.includes('RESOURCE_EXHAUSTED') ||
    lower.includes('rate limit')
  ) {
    return 'RATE_LIMITED';
  }
  if (err instanceof MalformedModelOutputError) return 'INVALID_MODEL_OUTPUT';
  if (name === 'TimeoutError' || lower.includes('timed out') || lower.includes('timeout')) {
    return 'REQUEST_TIMEOUT';
  }
  return 'PROVIDER_UNAVAILABLE';
}
