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
