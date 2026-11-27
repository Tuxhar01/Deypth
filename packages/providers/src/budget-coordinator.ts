import type { ILLMProvider, ProviderModelConfig } from './interfaces';
import {
  BudgetReservedError,
  GeminiRateLimitError,
  InvestigationTimeoutError,
  ProviderError,
} from './errors';

export interface ProviderBudgetCoordinatorOptions {
  /** Maximum number of concurrent requests executing simultaneously across the pipeline. Default: 2 */
  maxConcurrency?: number;
  /** Minimum delay in ms between consecutive request dispatches (pacing interval). Default: 250ms */
  minIntervalMs?: number;
  /** Maximum retry attempts for transient errors (429, 503, network). Default: 3 */
  maxRetries?: number;
  /** Base delay for exponential backoff in ms. Default: 1000ms */
  baseDelayMs?: number;
  /** Maximum delay for backoff in ms. Default: 30000ms */
  maxDelayMs?: number;
  /** Overall investigation deadline timestamp in ms from Unix epoch. */
  deadlineMs?: number;
  /** Total maximum model request budget for the entire investigation. Optional. */
  maxTotalBudget?: number;
  /** Number of model requests reserved strictly for high-value stages (e.g. statement framing). Default: 2 */
  reservedForFraming?: number;
  /** Sleep function for testability with simulated time. */
  sleepFn?: (ms: number) => Promise<void>;
}

export interface ProviderBudgetTelemetry {
  attemptedRequests: number;
  completedRequests: number;
  failedRequests: number;
  retriedRequests: number;
  rateLimitHits: number;
  totalWaitTimeMs: number;
  peakConcurrency: number;
  activeConcurrency: number;
}

export type RequestPriority = 'CRITICAL' | 'NORMAL';

/**
 * Coordinates LLM provider requests across all pipeline stages with centralized
 * concurrency limits, request pacing, bounded exponential retries, and high-value stage quota preservation.
 */
export class ProviderBudgetCoordinator {
  readonly maxConcurrency: number;
  readonly minIntervalMs: number;
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly deadlineMs?: number;
  readonly maxTotalBudget?: number;
  readonly reservedForFraming: number;
  readonly sleepFn: (ms: number) => Promise<void>;

  private activeConcurrency = 0;
  private peakConcurrency = 0;
  private lastDispatchTime = 0;
  private waitQueue: Array<() => void> = [];

  private telemetry: ProviderBudgetTelemetry = {
    attemptedRequests: 0,
    completedRequests: 0,
    failedRequests: 0,
    retriedRequests: 0,
    rateLimitHits: 0,
    totalWaitTimeMs: 0,
    peakConcurrency: 0,
    activeConcurrency: 0,
  };

  constructor(options: ProviderBudgetCoordinatorOptions = {}) {
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 2);
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? 250);
    this.maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.baseDelayMs = Math.max(0, options.baseDelayMs ?? 1000);
    this.maxDelayMs = Math.max(0, options.maxDelayMs ?? 30000);
    this.deadlineMs = options.deadlineMs;
    this.maxTotalBudget = options.maxTotalBudget;
    this.reservedForFraming = Math.max(0, options.reservedForFraming ?? 2);
    this.sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  getTelemetry(): ProviderBudgetTelemetry {
    return {
      ...this.telemetry,
      peakConcurrency: this.peakConcurrency,
      activeConcurrency: this.activeConcurrency,
    };
  }

  /**
   * Returns whether a non-critical request (e.g. additional atomic comparison)
   * can be afforded without depleting the budget reserved for high-value stages.
   */
  canAffordNonCritical(): boolean {
    if (this.maxTotalBudget === undefined) return true;
    const remaining = this.maxTotalBudget - this.telemetry.attemptedRequests;
    return remaining > this.reservedForFraming;
  }

  private async acquireSlot(): Promise<void> {
    if (this.activeConcurrency < this.maxConcurrency) {
      this.activeConcurrency++;
      if (this.activeConcurrency > this.peakConcurrency) {
        this.peakConcurrency = this.activeConcurrency;
      }
      return;
    }

    await new Promise<void>((resolve) => {
      this.waitQueue.push(resolve);
    });
    this.activeConcurrency++;
    if (this.activeConcurrency > this.peakConcurrency) {
      this.peakConcurrency = this.activeConcurrency;
    }
  }

  private releaseSlot(): void {
    this.activeConcurrency = Math.max(0, this.activeConcurrency - 1);
    const next = this.waitQueue.shift();
    if (next) {
      next();
    }
  }

  private calculateDelay(attempt: number, retryDelayMs?: number | null): number {
    if (typeof retryDelayMs === 'number' && Number.isFinite(retryDelayMs)) {
      return Math.min(Math.max(retryDelayMs, 0), this.maxDelayMs);
    }
    const exponential = this.baseDelayMs * Math.pow(2, attempt);
    const jitter = this.baseDelayMs > 0 ? Math.floor(Math.random() * 500) : 0;
    return Math.min(exponential + jitter, this.maxDelayMs);
  }

  async execute<T>(task: () => Promise<T>, priority: RequestPriority = 'NORMAL'): Promise<T> {
    // 1. Budget reservation enforcement
    if (priority === 'NORMAL' && this.maxTotalBudget !== undefined) {
      const remaining = this.maxTotalBudget - this.telemetry.attemptedRequests;
      if (remaining <= this.reservedForFraming) {
        throw new BudgetReservedError(
          `Request skipped: remaining provider budget (${remaining}) is reserved for critical framing synthesis.`,
        );
      }
    }

    // 2. Total investigation deadline check
    if (this.deadlineMs !== undefined && Date.now() >= this.deadlineMs) {
      throw new InvestigationTimeoutError(
        `Total investigation deadline of ${new Date(this.deadlineMs).toISOString()} exceeded before request dispatch.`,
      );
    }

    // 3. Acquire concurrency slot
    await this.acquireSlot();

    try {
      // 4. Request pacing interval
      if (this.minIntervalMs > 0) {
        const now = Date.now();
        const elapsed = now - this.lastDispatchTime;
        if (elapsed < this.minIntervalMs && this.lastDispatchTime > 0) {
          const pacingWait = this.minIntervalMs - elapsed;
          this.telemetry.totalWaitTimeMs += pacingWait;
          await this.sleepFn(pacingWait);
        }
        this.lastDispatchTime = Date.now();
      }

      this.telemetry.attemptedRequests++;

      // 5. Bounded retry loop with exponential backoff, jitter, and RetryInfo / Retry-After delay
      let lastError: unknown;
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        // Deadline check before each retry attempt
        if (this.deadlineMs !== undefined && Date.now() >= this.deadlineMs) {
          throw new InvestigationTimeoutError(
            `Total investigation deadline exceeded during retry attempt ${attempt}.`,
          );
        }

        try {
          const result = await task();
          this.telemetry.completedRequests++;
          return result;
        } catch (err: unknown) {
          lastError = err;

          const isRateLimit =
            err instanceof GeminiRateLimitError ||
            (err instanceof Error &&
              (err.message.includes('429') ||
                err.message.includes('rate limit') ||
                err.message.includes('RESOURCE_EXHAUSTED')));

          const isTransient =
            isRateLimit ||
            (err instanceof ProviderError && err.isRetryable) ||
            (err instanceof Error &&
              (err.name === 'TimeoutError' ||
                err.message.includes('503') ||
                err.message.includes('demand spike') ||
                err.message.includes('ECONNRESET') ||
                err.message.includes('fetch failed')));

          if (isRateLimit) {
            this.telemetry.rateLimitHits++;
          }

          // If not retryable or retries exhausted, rethrow
          if (!isTransient || attempt >= this.maxRetries) {
            this.telemetry.failedRequests++;
            throw err;
          }

          // Determine backoff delay respecting RetryInfo / Retry-After if provided
          const retryHintMs =
            err instanceof GeminiRateLimitError && err.retryDelayMs !== undefined
              ? err.retryDelayMs
              : null;
          const delay = this.calculateDelay(attempt, retryHintMs);

          // Check if retry sleep would exceed deadline
          if (this.deadlineMs !== undefined && Date.now() + delay >= this.deadlineMs) {
            this.telemetry.failedRequests++;
            throw new InvestigationTimeoutError(
              `Investigation deadline would be exceeded during ${delay}ms backoff sleep.`,
            );
          }

          this.telemetry.retriedRequests++;
          this.telemetry.totalWaitTimeMs += delay;
          await this.sleepFn(delay);
        }
      }

      this.telemetry.failedRequests++;
      throw lastError;
    } finally {
      this.releaseSlot();
    }
  }

  wrapProvider(inner: ILLMProvider): CoordinatedLLMProvider {
    return new CoordinatedLLMProvider(inner, this);
  }
}

/**
 * ILLMProvider wrapper that routes all model calls through a shared ProviderBudgetCoordinator.
 */
export class CoordinatedLLMProvider implements ILLMProvider {
  readonly name: string;
  private inner: ILLMProvider;
  private coordinator: ProviderBudgetCoordinator;
  private currentPriority: RequestPriority = 'NORMAL';

  constructor(inner: ILLMProvider, coordinator: ProviderBudgetCoordinator) {
    this.inner = inner;
    this.coordinator = coordinator;
    this.name = `coordinated-${inner.name}`;
  }

  setPriority(priority: RequestPriority): void {
    this.currentPriority = priority;
  }

  getCoordinator(): ProviderBudgetCoordinator {
    return this.coordinator;
  }

  getInner(): ILLMProvider {
    return this.inner;
  }

  getModelProvenance() {
    return this.inner.getModelProvenance
      ? this.inner.getModelProvenance()
      : { requestedModel: 'unknown', actualModel: 'unknown' };
  }

  async generateText(prompt: string, config?: ProviderModelConfig): Promise<string> {
    return this.coordinator.execute(
      () => this.inner.generateText(prompt, config),
      this.currentPriority,
    );
  }

  async generateStructured<T>(
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    return this.coordinator.execute(
      () => this.inner.generateStructured<T>(prompt, schemaDescription, config),
      this.currentPriority,
    );
  }
}
