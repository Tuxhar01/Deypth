export class ProviderError extends Error {
  readonly isRetryable: boolean;
  constructor(message: string, isRetryable: boolean = false) {
    super(message);
    this.name = 'ProviderError';
    this.isRetryable = isRetryable;
  }
}

export class GeminiProviderError extends ProviderError {
  readonly statusCode?: number;
  constructor(message: string, statusCode?: number, isRetryable: boolean = false) {
    super(message, isRetryable);
    this.name = 'GeminiProviderError';
    this.statusCode = statusCode;
  }
}

export class GeminiRateLimitError extends GeminiProviderError {
  readonly retryDelayMs?: number;
  readonly quotaDetails?: string;

  constructor(
    message: string = 'Gemini API rate limit exceeded',
    retryDelayMs?: number,
    quotaDetails?: string,
  ) {
    super(message, 429, true);
    this.name = 'GeminiRateLimitError';
    this.retryDelayMs = retryDelayMs;
    this.quotaDetails = quotaDetails;
  }
}

export class InvestigationTimeoutError extends ProviderError {
  constructor(message: string = 'Investigation deadline exceeded') {
    super(message, false);
    this.name = 'InvestigationTimeoutError';
  }
}

export class BudgetReservedError extends ProviderError {
  constructor(message: string = 'Request skipped to reserve quota for critical stage') {
    super(message, false);
    this.name = 'BudgetReservedError';
  }
}

/**
 * Raised when a non-framing request would run into the wall-clock window reserved for
 * statement framing and report finalization. It is a skip, not a provider failure.
 */
export class FramingTimeReservedError extends BudgetReservedError {
  constructor(
    message: string = 'Request skipped to preserve wall-clock time reserved for statement framing',
  ) {
    super(message);
    this.name = 'FramingTimeReservedError';
  }
}

export class BudgetExhaustedError extends ProviderError {
  constructor(message: string = 'Total investigation provider request budget exhausted') {
    super(message, false);
    this.name = 'BudgetExhaustedError';
  }
}

export class GeminiAuthError extends GeminiProviderError {
  constructor(message: string = 'Gemini API authentication failed. Check GEMINI_API_KEY.') {
    super(message, 401, false);
    this.name = 'GeminiAuthError';
  }
}

export class MalformedModelOutputError extends ProviderError {
  readonly rawOutput: string;
  constructor(message: string, rawOutput: string) {
    super(`${message}: ${rawOutput.slice(0, 300)}`, false);
    this.name = 'MalformedModelOutputError';
    this.rawOutput = rawOutput;
  }
}

export class SearchProviderError extends ProviderError {
  readonly providerName: string;
  readonly statusCode?: number;
  constructor(
    providerName: string,
    message: string,
    statusCode?: number,
    isRetryable: boolean = false,
  ) {
    super(`[${providerName}] ${message}`, isRetryable);
    this.name = 'SearchProviderError';
    this.providerName = providerName;
    this.statusCode = statusCode;
  }
}

export class SearchAuthError extends SearchProviderError {
  constructor(
    providerName: string,
    message: string = 'Search provider authentication failed. Check API key.',
  ) {
    super(providerName, message, 401, false);
    this.name = 'SearchAuthError';
  }
}

export class SsrfSecurityError extends Error {
  readonly url: string;
  readonly reason: string;
  constructor(url: string, reason: string) {
    super(`SSRF Security Violation for "${url}": ${reason}`);
    this.name = 'SsrfSecurityError';
    this.url = url;
    this.reason = reason;
  }
}

export class FetchError extends Error {
  readonly url: string;
  readonly statusCode?: number;
  constructor(url: string, message: string, statusCode?: number) {
    super(`Fetch error for "${url}": ${message}`);
    this.name = 'FetchError';
    this.url = url;
    this.statusCode = statusCode;
  }
}

export class FetchTimeoutError extends FetchError {
  constructor(url: string, timeoutMs: number) {
    super(url, `Request timed out after ${timeoutMs}ms`);
    this.name = 'FetchTimeoutError';
  }
}

/**
 * Raised when the local rate limiter (rolling window, cooldown or pacing) would have to wait past
 * the hard investigation deadline. It is a capacity wait, not an exhausted deadline: the deadline
 * was not reached, the provider's rate window simply cannot be waited out in time.
 */
export class RateWindowWaitError extends ProviderError {
  constructor(
    message: string = 'Provider rate window cannot be waited out before the investigation deadline',
  ) {
    super(message, false);
    this.name = 'RateWindowWaitError';
  }
}

/** Raised when a provider quota that does not renew within the investigation (for example daily) is used up. */
export class ProviderQuotaExhaustedError extends ProviderError {
  constructor(message: string = 'Provider quota exhausted') {
    super(message, false);
    this.name = 'ProviderQuotaExhaustedError';
  }
}

/** Credentials were rejected (HTTP 401 or 403). Never retried against the same endpoint. */
export class ProviderAuthError extends ProviderError {
  readonly providerId: string;
  constructor(providerId: string, message: string = 'Provider authentication failed') {
    super(`[${providerId}] ${message}`, false);
    this.name = 'ProviderAuthError';
    this.providerId = providerId;
  }
}

/** The account has no credit or its free allocation is exhausted (HTTP 402, or a quota error). */
export class ProviderPaymentRequiredError extends ProviderError {
  readonly providerId: string;
  constructor(providerId: string, message: string = 'Provider quota or credit exhausted') {
    super(`[${providerId}] ${message}`, false);
    this.name = 'ProviderPaymentRequiredError';
    this.providerId = providerId;
  }
}

/** HTTP rate limit from a provider, with the server's retry hint when it gave one. */
export class ProviderRateLimitError extends ProviderError {
  readonly providerId: string;
  readonly retryAfterMs?: number;
  constructor(providerId: string, retryAfterMs?: number) {
    super(`[${providerId}] HTTP 429 rate limit`, true);
    this.name = 'ProviderRateLimitError';
    this.providerId = providerId;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Model output failed Zod validation. Carries field paths only, never values. */
export class ModelOutputSchemaError extends ProviderError {
  readonly issuePaths: string[];
  constructor(issuePaths: string[]) {
    super(`Model output failed schema validation at: ${issuePaths.slice(0, 8).join(', ')}`, false);
    this.name = 'ModelOutputSchemaError';
    this.issuePaths = issuePaths;
  }
}

/** Every eligible provider failed or was unavailable for this call. */
export class ProvidersExhaustedError extends ProviderError {
  /** Outcome counts by failure category. No messages, prompts or provider names with credentials. */
  readonly attemptSummary: Record<string, number>;
  constructor(attemptSummary: Record<string, number>) {
    super('All eligible model providers failed or were unavailable for this request.', false);
    this.name = 'ProvidersExhaustedError';
    this.attemptSummary = attemptSummary;
  }
}

/** No endpoint is both configured and qualified for this task and prompt version. */
export class NoQualifiedProviderError extends ProviderError {
  constructor(message: string = 'No qualified model provider is available for this task.') {
    super(message, false);
    this.name = 'NoQualifiedProviderError';
  }
}

/** Confidential content has no route with a verified data policy. It is never sent elsewhere. */
export class ConfidentialityBlockedError extends ProviderError {
  constructor(
    message: string = 'No model or search route with a verified confidentiality policy is available.',
  ) {
    super(message, false);
    this.name = 'ConfidentialityBlockedError';
  }
}
