import type { ILLMProvider, ProviderModelConfig } from './interfaces';
import {
  GeminiAuthError,
  GeminiProviderError,
  GeminiRateLimitError,
  MalformedModelOutputError,
} from './errors';

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  promptFeedback?: {
    blockReason?: string;
  };
}

export interface GeminiLLMProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  defaultTimeoutMs?: number;
  fetchFn?: typeof fetch;
  maxRetries?: number;
  disableRetries?: boolean;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

/**
 * Combines a request timeout with an optional external AbortSignal.
 */
export function combineSignals(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => {
    const timeoutErr = new Error(`Gemini request timed out after ${timeoutMs}ms`);
    timeoutErr.name = 'TimeoutError';
    timeoutController.abort(timeoutErr);
  }, timeoutMs);

  if (!externalSignal) {
    return {
      signal: timeoutController.signal,
      cleanup: () => clearTimeout(timeoutId),
    };
  }

  if (typeof AbortSignal.any === 'function') {
    const combined = AbortSignal.any([timeoutController.signal, externalSignal]);
    return {
      signal: combined,
      cleanup: () => clearTimeout(timeoutId),
    };
  }

  const combinedController = new AbortController();
  const forwardAbort = () => {
    combinedController.abort(externalSignal.reason);
  };
  const forwardTimeout = () => {
    combinedController.abort(timeoutController.signal.reason);
  };
  if (externalSignal.aborted) {
    clearTimeout(timeoutId);
    combinedController.abort(externalSignal.reason);
    return { signal: combinedController.signal, cleanup: () => {} };
  }
  externalSignal.addEventListener('abort', forwardAbort, { once: true });
  timeoutController.signal.addEventListener('abort', forwardTimeout, { once: true });

  return {
    signal: combinedController.signal,
    cleanup: () => {
      clearTimeout(timeoutId);
      externalSignal.removeEventListener('abort', forwardAbort);
      timeoutController.signal.removeEventListener('abort', forwardTimeout);
    },
  };
}

/**
 * Parses HTTP Retry-After header, supporting integer seconds or HTTP-Date.
 * Returns delay in milliseconds, or null if absent/invalid.
 */
export function parseRetryAfter(header: string | null | undefined): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;

  // 1. Numeric seconds (e.g. "5" or "12")
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) {
    return seconds >= 0 ? Math.round(seconds * 1000) : null;
  }

  // 2. HTTP-Date (e.g. "Wed, 21 Oct 2026 07:28:00 GMT")
  const dateEpoch = Date.parse(trimmed);
  if (!Number.isNaN(dateEpoch)) {
    const diff = dateEpoch - Date.now();
    return diff > 0 ? diff : 0;
  }

  return null;
}

/**
 * Extracts retry delay in ms from response headers or Google RPC JSON error body (e.g. RetryInfo).
 */
export function parseRetryDelayFromResponse(
  retryAfterHeader: string | null | undefined,
  errorBody?: string | null,
): number | null {
  // 1. Check HTTP Header first
  const fromHeader = parseRetryAfter(retryAfterHeader);
  if (fromHeader !== null) return fromHeader;

  // 2. Check Google RPC RetryInfo in JSON response body
  if (errorBody && errorBody.trim().length > 0) {
    try {
      const parsed = JSON.parse(errorBody);
      // Check details array for type.googleapis.com/google.rpc.RetryInfo
      if (Array.isArray(parsed?.error?.details)) {
        for (const detail of parsed.error.details) {
          if (typeof detail?.retryDelay === 'string') {
            const match = /^([\d.]+)s?$/i.exec(detail.retryDelay.trim());
            if (match && match[1]) {
              const sec = parseFloat(match[1]);
              if (!Number.isNaN(sec) && sec >= 0) {
                return Math.round(sec * 1000);
              }
            }
          }
        }
      }
      // Check error message string for "retry after X s"
      if (typeof parsed?.error?.message === 'string') {
        const msg = parsed.error.message;
        const retryMatch =
          /retry\s+after\s+([\d.]+)\s*s/i.exec(msg) || /retry\s+in\s+([\d.]+)\s*s/i.exec(msg);
        if (retryMatch && retryMatch[1]) {
          const sec = parseFloat(retryMatch[1]);
          if (!Number.isNaN(sec) && sec >= 0) {
            return Math.round(sec * 1000);
          }
        }
      }
    } catch {
      // Not JSON, regex test raw string
      const retryMatch =
        /retry\s+after\s+([\d.]+)\s*s/i.exec(errorBody) ||
        /retry\s+in\s+([\d.]+)\s*s/i.exec(errorBody);
      if (retryMatch && retryMatch[1]) {
        const sec = parseFloat(retryMatch[1]);
        if (!Number.isNaN(sec) && sec >= 0) {
          return Math.round(sec * 1000);
        }
      }
    }
  }

  return null;
}

export class GeminiLLMProvider implements ILLMProvider {
  readonly name = 'gemini';
  private apiKey?: string;
  private model: string;
  private baseUrl: string;
  private defaultTimeoutMs: number;
  private fetchFn: typeof fetch;
  private maxRetries: number;
  private baseDelayMs: number;
  private maxDelayMs: number;
  private sleepFn: (ms: number) => Promise<void>;
  private lastActualModel?: string;

  constructor(options: GeminiLLMProviderOptions = {}) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? process.env['GEMINI_MODEL'] ?? 'gemini-3.1-flash-lite';
    this.baseUrl = (options.baseUrl ?? 'https://generativelanguage.googleapis.com').replace(
      /\/+$/,
      '',
    );
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 25000;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.maxRetries = options.disableRetries ? 0 : (options.maxRetries ?? 2);
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 10000;
    this.sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /**
   * Disables internal provider retries. Used when wrapped by ProviderBudgetCoordinator
   * to ensure single-retry-ownership without nested multiplication.
   */
  disableInternalRetries(): void {
    this.maxRetries = 0;
  }

  private resolveApiKey(): string {
    const key = this.apiKey ?? process.env['GEMINI_API_KEY'];
    if (!key) {
      throw new GeminiAuthError(
        'GEMINI_API_KEY is not configured in options or environment variables.',
      );
    }
    return key;
  }

  getModelProvenance(): { requestedModel: string; actualModel: string } {
    const isDeprecated = this.model === 'gemini-2.5-flash' || this.model === 'gemini-2.0-flash';
    return {
      requestedModel: this.model,
      actualModel: this.lastActualModel ?? (isDeprecated ? 'gemini-3.1-flash-lite' : this.model),
    };
  }

  private calculateDelay(attempt: number, retryAfterHeader?: string | null): number {
    const parsedRetryAfter = parseRetryAfter(retryAfterHeader);
    if (parsedRetryAfter !== null) {
      return Math.min(Math.max(parsedRetryAfter, 0), this.maxDelayMs);
    }

    // Bounded exponential backoff with jitter
    const exponential = this.baseDelayMs * Math.pow(2, attempt);
    const jitter = this.baseDelayMs > 0 ? Math.floor(Math.random() * 500) : 0;
    return Math.min(exponential + jitter, this.maxDelayMs);
  }

  private async executeGenerateContent(
    model: string,
    key: string,
    requestBody: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<GeminiApiResponse> {
    let resolvedModel = model;
    // Map known discontinued/deprecated models to supported flash-lite model
    if (resolvedModel === 'gemini-2.5-flash' || resolvedModel === 'gemini-2.0-flash') {
      resolvedModel = 'gemini-3.1-flash-lite';
    }
    this.lastActualModel = resolvedModel;

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const url = `${this.baseUrl}/v1beta/models/${resolvedModel}:generateContent?key=${encodeURIComponent(key)}`;
      let response: Response;
      const { signal: combinedSignal, cleanup } = combineSignals(timeoutMs, signal);

      try {
        response = await this.fetchFn(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestBody),
          signal: combinedSignal,
        });
      } catch (err: unknown) {
        if (signal?.aborted) {
          throw signal.reason ?? new Error('Gemini request cancelled');
        }
        if (err instanceof Error && err.name === 'TimeoutError') {
          lastError = new GeminiProviderError(
            `Gemini request timed out after ${timeoutMs}ms`,
            undefined,
            true,
          );
        } else {
          lastError = new GeminiProviderError(
            `Network error communicating with Gemini API: ${err instanceof Error ? err.message : String(err)}`,
            undefined,
            true,
          );
        }

        if (attempt < this.maxRetries) {
          const delay = this.calculateDelay(attempt);
          await this.sleepFn(delay);
          continue;
        }
        throw lastError;
      } finally {
        cleanup();
      }

      if (!response.ok) {
        let errorBody = '';
        try {
          errorBody = await response.text();
        } catch {
          // ignore
        }

        // If a model is deprecated / not found on new accounts, fallback to supported gemini-3.1-flash-lite
        if (
          response.status === 404 &&
          (errorBody.includes('no longer available') || errorBody.includes('NOT_FOUND')) &&
          resolvedModel !== 'gemini-3.1-flash-lite'
        ) {
          resolvedModel = 'gemini-3.1-flash-lite';
          this.lastActualModel = resolvedModel;
          continue;
        }

        // Non-retryable authentication/permission errors
        if (response.status === 401 || response.status === 403) {
          throw new GeminiAuthError(`Gemini authentication error (HTTP ${response.status})`);
        }

        // Non-retryable client errors (400, other 404s, etc.)
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          throw new GeminiProviderError(
            `Gemini API returned error HTTP ${response.status}: ${errorBody || response.statusText}`,
            response.status,
            false,
          );
        }

        // Retryable: 429 (rate limit) or 503 (demand spike) or other 5xx
        const isRateLimit = response.status === 429;
        const isRetryable = isRateLimit || response.status >= 500;
        const retryAfterHeader = response.headers?.get ? response.headers.get('retry-after') : null;
        const parsedRetryDelay = parseRetryDelayFromResponse(retryAfterHeader, errorBody);

        if (isRetryable && attempt < this.maxRetries) {
          const delay =
            parsedRetryDelay !== null
              ? Math.min(Math.max(parsedRetryDelay, 0), this.maxDelayMs)
              : this.calculateDelay(attempt, retryAfterHeader);
          await this.sleepFn(delay);
          continue;
        }

        if (isRateLimit) {
          throw new GeminiRateLimitError(
            'Gemini API rate limit exceeded',
            parsedRetryDelay ?? undefined,
            errorBody || undefined,
          );
        }

        throw new GeminiProviderError(
          `Gemini API returned error HTTP ${response.status}: ${errorBody || response.statusText}`,
          response.status,
          isRetryable,
        );
      }

      let data: GeminiApiResponse;
      try {
        data = (await response.json()) as GeminiApiResponse;
      } catch (err) {
        throw new MalformedModelOutputError(
          'Gemini API did not return valid JSON response body',
          String(err),
        );
      }

      return data;
    }

    throw lastError ?? new GeminiProviderError('Gemini request failed after retries');
  }

  async generateText(prompt: string, config?: ProviderModelConfig): Promise<string> {
    const key = this.resolveApiKey();
    const modelToUse = config?.model ?? this.model;
    const timeoutMs = config?.timeoutMs ?? this.defaultTimeoutMs;

    const requestBody: Record<string, unknown> = {
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature: config?.temperature ?? 0,
        ...(config?.maxTokens ? { maxOutputTokens: config.maxTokens } : {}),
      },
    };

    if (config?.systemInstruction) {
      requestBody['system_instruction'] = {
        parts: [{ text: config.systemInstruction }],
      };
    }

    const data = await this.executeGenerateContent(
      modelToUse,
      key,
      requestBody,
      timeoutMs,
      config?.signal,
    );

    const candidate = data?.candidates?.[0];
    if (!candidate) {
      const promptFeedback = data?.promptFeedback;
      if (promptFeedback?.blockReason) {
        throw new GeminiProviderError(
          `Gemini prompt blocked: ${promptFeedback.blockReason}`,
          400,
          false,
        );
      }
      throw new MalformedModelOutputError(
        'Gemini returned no candidates in response',
        JSON.stringify(data),
      );
    }

    const textPart = candidate?.content?.parts?.[0]?.text;
    if (typeof textPart !== 'string') {
      throw new MalformedModelOutputError(
        'Gemini candidate has no text part',
        JSON.stringify(candidate),
      );
    }

    return textPart.trim();
  }

  async generateStructured<T>(
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    const key = this.resolveApiKey();
    const modelToUse = config?.model ?? this.model;
    const timeoutMs = config?.timeoutMs ?? this.defaultTimeoutMs;

    const augmentedPrompt = `${prompt}\n\nYou MUST return a valid JSON object matching this schema description:\n${schemaDescription}\nOutput only raw JSON, without any commentary or markdown formatting outside the JSON.`;

    const requestBody: Record<string, unknown> = {
      contents: [
        {
          role: 'user',
          parts: [{ text: augmentedPrompt }],
        },
      ],
      generationConfig: {
        temperature: config?.temperature ?? 0,
        responseMimeType: 'application/json',
        ...(config?.maxTokens ? { maxOutputTokens: config.maxTokens } : {}),
      },
    };

    if (config?.systemInstruction) {
      requestBody['system_instruction'] = {
        parts: [{ text: config.systemInstruction }],
      };
    }

    const data = await this.executeGenerateContent(
      modelToUse,
      key,
      requestBody,
      timeoutMs,
      config?.signal,
    );

    const candidate = data?.candidates?.[0];
    if (!candidate) {
      throw new MalformedModelOutputError(
        'Gemini returned no candidates in structured response',
        JSON.stringify(data),
      );
    }

    const textPart = candidate?.content?.parts?.[0]?.text;
    if (typeof textPart !== 'string') {
      throw new MalformedModelOutputError(
        'Gemini candidate has no text part',
        JSON.stringify(candidate),
      );
    }

    let clean = textPart.trim();
    if (clean.startsWith('```json')) {
      clean = clean.slice(7);
    } else if (clean.startsWith('```')) {
      clean = clean.slice(3);
    }
    if (clean.endsWith('```')) {
      clean = clean.slice(0, -3);
    }
    clean = clean.trim();

    try {
      return JSON.parse(clean) as T;
    } catch (err) {
      throw new MalformedModelOutputError(
        `Failed to parse model output as JSON: ${err instanceof Error ? err.message : String(err)}`,
        clean,
      );
    }
  }
}
