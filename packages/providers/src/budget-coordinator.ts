import type { ILLMProvider, ProviderModelConfig } from './interfaces';
import {
  BudgetExhaustedError,
  BudgetReservedError,
  GeminiRateLimitError,
  InvestigationTimeoutError,
  ProviderError,
} from './errors';
import { DEFAULT_PRODUCTION_BUDGET_CONFIG, type ProductionBudgetConfig } from './config';

export { DEFAULT_PRODUCTION_BUDGET_CONFIG, type ProductionBudgetConfig };

export interface SharedProviderLimiterOptions {
  /** Maximum physical requests allowed within the rolling window. Optional. */
  maxRequestsPerWindow?: number;
  /** Duration of the rolling window in ms. Default: 60,000ms */
  rollingWindowMs?: number;
  /** Minimum delay in ms between consecutive physical request dispatches (pacing interval). Default: 250ms */
  minIntervalMs?: number;
}

/**
 * Process-wide shared rate limiter for LLM provider dispatches.
 * Intended for single-instance Node.js deployments.
 * Maintains rolling-window physical dispatch timestamps, inter-request pacing,
 * and global provider cooldown across sequential investigations.
 * Does NOT hold investigation-local budget, cancellation, or telemetry state.
 */
export class SharedProviderLimiter {
  private dispatchTimestamps: number[] = [];
  private lastDispatchTime = 0;
  private cooldownUntil = 0;
  readonly maxRequestsPerWindow?: number;
  readonly rollingWindowMs: number;
  readonly minIntervalMs: number;

  constructor(options: SharedProviderLimiterOptions = {}) {
    this.maxRequestsPerWindow = options.maxRequestsPerWindow;
    this.rollingWindowMs = Math.max(1000, options.rollingWindowMs ?? 60000);
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? 250);
  }

  getTimestamps(): number[] {
    const now = Date.now();
    const windowStart = now - this.rollingWindowMs;
    this.dispatchTimestamps = this.dispatchTimestamps.filter((t) => t > windowStart);
    return [...this.dispatchTimestamps];
  }

  getCooldownUntil(): number {
    return this.cooldownUntil;
  }

  setCooldown(untilMs: number): void {
    if (untilMs > this.cooldownUntil) {
      this.cooldownUntil = untilMs;
    }
  }

  recordPhysicalDispatch(timestamp: number = Date.now()): void {
    this.lastDispatchTime = timestamp;
    this.dispatchTimestamps.push(timestamp);
  }

  async acquireDispatchPermission(params: {
    deadlineMs?: number;
    signal?: AbortSignal;
    sleepFn: (ms: number) => Promise<void>;
  }): Promise<{ rateLimitWaitMs: number; pacedWaitMs: number }> {
    const { deadlineMs, signal, sleepFn } = params;
    let rateLimitWaitMs = 0;
    let pacedWaitMs = 0;

    while (true) {
      if (signal?.aborted) {
        const err = new Error('Investigation cancelled while waiting for provider rate limiter');
        err.name = 'AbortError';
        throw err;
      }

      const now = Date.now();

      // 1. Check provider-wide cooldown (e.g. from 429 Retry-After)
      if (this.cooldownUntil > now) {
        const cooldownWait = this.cooldownUntil - now;
        if (deadlineMs !== undefined && now + cooldownWait >= deadlineMs) {
          throw new InvestigationTimeoutError(
            `Investigation deadline would be exceeded waiting ${cooldownWait}ms for provider cooldown.`,
          );
        }
        rateLimitWaitMs += cooldownWait;
        await sleepFn(cooldownWait);
        continue;
      }

      // 2. Enforce rolling-window limit if configured
      if (this.maxRequestsPerWindow && this.maxRequestsPerWindow > 0) {
        const windowStart = now - this.rollingWindowMs;
        this.dispatchTimestamps = this.dispatchTimestamps.filter((t) => t > windowStart);

        if (this.dispatchTimestamps.length >= this.maxRequestsPerWindow) {
          const oldest = this.dispatchTimestamps[0]!;
          const waitMs = oldest + this.rollingWindowMs - now + 5;
          if (waitMs > 0) {
            if (deadlineMs !== undefined && now + waitMs >= deadlineMs) {
              throw new InvestigationTimeoutError(
                `Investigation deadline would be exceeded waiting ${waitMs}ms for rolling rate-limit window.`,
              );
            }
            rateLimitWaitMs += waitMs;
            await sleepFn(waitMs);
            continue;
          }
        }
      }

      // 3. Enforce minInterval pacing between consecutive physical dispatches
      if (this.minIntervalMs > 0 && this.lastDispatchTime > 0) {
        const elapsed = now - this.lastDispatchTime;
        if (elapsed < this.minIntervalMs) {
          const paceDelay = this.minIntervalMs - elapsed;
          if (deadlineMs !== undefined && now + paceDelay >= deadlineMs) {
            throw new InvestigationTimeoutError(
              `Investigation deadline would be exceeded waiting ${paceDelay}ms for request pacing.`,
            );
          }
          pacedWaitMs += paceDelay;
          await sleepFn(paceDelay);
        }
      }

      // Both cooldown, rolling-window, and pacing satisfied
      return { rateLimitWaitMs, pacedWaitMs };
    }
  }

  resetForTesting(): void {
    this.dispatchTimestamps = [];
    this.lastDispatchTime = 0;
    this.cooldownUntil = 0;
  }
}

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
  /** Total maximum model request budget (physical attempts) for the entire investigation. Optional. */
  maxTotalBudget?: number;
  /** Number of model requests reserved strictly for factual comparisons. Default: 8 */
  protectedComparisonBudget?: number;
  /** Number of model requests reserved strictly for high-value stages (e.g. statement framing). Default: 3 */
  reservedForFraming?: number;
  /** Maximum physical requests allowed within the rolling window. Optional. */
  maxRequestsPerWindow?: number;
  /** Duration of the rolling window in ms. Default: 60,000ms */
  rollingWindowMs?: number;
  /** Shared process-wide provider rate limiter. Optional. If omitted, coordinator uses private pacing and rolling-window tracking. */
  sharedLimiter?: SharedProviderLimiter;
  /** Sleep function for testability with simulated time. */
  sleepFn?: (ms: number) => Promise<void>;
}

export interface ProviderBudgetTelemetry {
  logicalOperations: number;
  physicalAttempts: number;
  successfulOperations: number;
  failedOperations: number;
  retryAttempts: number;
  blockedRequests: number;
  rateLimitHits: number;
  rateLimitWaitMs: number;
  backoffWaitMs: number;
  totalWaitTimeMs: number;
  budgetExclusions: number;
  cancelledOperations: number;
  peakConcurrency: number;
  activeConcurrency: number;

  // Backward-compatibility aliases
  attemptedRequests: number;
  completedRequests: number;
  failedRequests: number;
  retriedRequests: number;
}

export type RequestPriority = 'CRITICAL' | 'FRAMING' | 'COMPARISON' | 'PRELIMINARY' | 'NORMAL';

export interface ExecuteOptions {
  signal?: AbortSignal;
}

/**
 * Coordinates LLM provider requests across all pipeline stages with centralized
 * concurrency limits, request pacing, bounded exponential retries, rolling-window rate limits,
 * end-to-end cancellation, and high-value stage quota preservation.
 */
export class ProviderBudgetCoordinator {
  readonly maxConcurrency: number;
  readonly minIntervalMs: number;
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly deadlineMs?: number;
  readonly maxTotalBudget?: number;
  readonly protectedComparisonBudget: number;
  readonly reservedForFraming: number;
  readonly maxRequestsPerWindow?: number;
  readonly rollingWindowMs: number;
  readonly sharedLimiter?: SharedProviderLimiter;
  readonly sleepFn: (ms: number) => Promise<void>;
  private isCustomSleep: boolean;

  private activeConcurrency = 0;
  private peakConcurrency = 0;
  private lastDispatchTime = 0;
  private dispatchTimestamps: number[] = [];
  private waitQueue: Array<() => void> = [];

  private telemetry: ProviderBudgetTelemetry = {
    logicalOperations: 0,
    physicalAttempts: 0,
    successfulOperations: 0,
    failedOperations: 0,
    retryAttempts: 0,
    blockedRequests: 0,
    rateLimitHits: 0,
    rateLimitWaitMs: 0,
    backoffWaitMs: 0,
    totalWaitTimeMs: 0,
    budgetExclusions: 0,
    cancelledOperations: 0,
    peakConcurrency: 0,
    activeConcurrency: 0,
    attemptedRequests: 0,
    completedRequests: 0,
    failedRequests: 0,
    retriedRequests: 0,
  };

  constructor(options: ProviderBudgetCoordinatorOptions = {}) {
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 2);
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? 250);
    this.maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.baseDelayMs = Math.max(0, options.baseDelayMs ?? 1000);
    this.maxDelayMs = Math.max(0, options.maxDelayMs ?? 30000);
    this.deadlineMs = options.deadlineMs;
    this.maxTotalBudget = options.maxTotalBudget;
    this.protectedComparisonBudget = Math.max(
      0,
      options.protectedComparisonBudget ??
        DEFAULT_PRODUCTION_BUDGET_CONFIG.protectedComparisonBudget,
    );
    this.reservedForFraming = Math.max(
      0,
      options.reservedForFraming ?? DEFAULT_PRODUCTION_BUDGET_CONFIG.reservedForFraming,
    );
    this.maxRequestsPerWindow = options.maxRequestsPerWindow;
    this.rollingWindowMs = Math.max(1000, options.rollingWindowMs ?? 60000);
    this.sharedLimiter = options.sharedLimiter;
    this.isCustomSleep = Boolean(options.sleepFn);
    this.sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  getTelemetry(): ProviderBudgetTelemetry {
    return {
      ...this.telemetry,
      peakConcurrency: this.peakConcurrency,
      activeConcurrency: this.activeConcurrency,
      attemptedRequests: this.telemetry.physicalAttempts,
      completedRequests: this.telemetry.successfulOperations,
      failedRequests: this.telemetry.failedOperations,
      retriedRequests: this.telemetry.retryAttempts,
    };
  }

  /**
   * Returns whether a preliminary request (e.g. claim extraction, query gen)
   * can be afforded without encroaching on protected comparisons and framing.
   */
  canAffordPreliminary(): boolean {
    if (this.maxTotalBudget === undefined) return true;
    const remaining = this.maxTotalBudget - this.telemetry.physicalAttempts;
    return remaining > this.protectedComparisonBudget + this.reservedForFraming;
  }

  /**
   * Returns whether a factual comparison request can be afforded
   * without depleting the budget reserved for statement framing.
   */
  canAffordComparison(): boolean {
    if (this.maxTotalBudget === undefined) return true;
    const remaining = this.maxTotalBudget - this.telemetry.physicalAttempts;
    return remaining > this.reservedForFraming;
  }

  /**
   * Returns whether a non-critical request (e.g. additional atomic comparison)
   * can be afforded without depleting the budget reserved for high-value stages.
   */
  canAffordNonCritical(): boolean {
    return this.canAffordComparison();
  }

  /**
   * Returns remaining physical request budget if configured.
   */
  getRemainingBudget(): number | undefined {
    if (this.maxTotalBudget === undefined) return undefined;
    return Math.max(0, this.maxTotalBudget - this.telemetry.physicalAttempts);
  }

  private async sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      const err = new Error('Investigation cancelled');
      err.name = 'AbortError';
      throw err;
    }
    if (ms <= 0) return;

    if (this.isCustomSleep) {
      await this.sleepFn(ms);
      if (signal?.aborted) {
        const err = new Error('Investigation cancelled');
        err.name = 'AbortError';
        throw err;
      }
      return;
    }

    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        const err = new Error('Investigation cancelled');
        err.name = 'AbortError';
        reject(err);
      };

      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  private async acquireSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      const err = new Error('Investigation cancelled while waiting for concurrency slot');
      err.name = 'AbortError';
      throw err;
    }

    if (this.activeConcurrency < this.maxConcurrency) {
      this.activeConcurrency++;
      if (this.activeConcurrency > this.peakConcurrency) {
        this.peakConcurrency = this.activeConcurrency;
      }
      return;
    }

    await new Promise<void>((resolve, reject) => {
      let onAbort: (() => void) | undefined;
      const entry = () => {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        resolve();
      };
      this.waitQueue.push(entry);

      if (signal) {
        onAbort = () => {
          const idx = this.waitQueue.indexOf(entry);
          if (idx !== -1) {
            this.waitQueue.splice(idx, 1);
          }
          const err = new Error('Investigation cancelled while waiting for concurrency slot');
          err.name = 'AbortError';
          reject(err);
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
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

  private async enforceRollingWindow(signal?: AbortSignal): Promise<void> {
    if (!this.maxRequestsPerWindow || this.maxRequestsPerWindow <= 0) return;

    while (true) {
      if (signal?.aborted) {
        const err = new Error('Investigation cancelled while waiting for rate limit window');
        err.name = 'AbortError';
        throw err;
      }

      const now = Date.now();
      const windowStart = now - this.rollingWindowMs;
      this.dispatchTimestamps = this.dispatchTimestamps.filter((t) => t > windowStart);

      if (this.dispatchTimestamps.length < this.maxRequestsPerWindow) {
        return;
      }

      const oldestTimestamp = this.dispatchTimestamps[0]!;
      const waitMs = oldestTimestamp + this.rollingWindowMs - now + 5;

      if (waitMs > 0) {
        if (this.deadlineMs !== undefined && now + waitMs >= this.deadlineMs) {
          throw new InvestigationTimeoutError(
            `Investigation deadline would be exceeded waiting ${waitMs}ms for rolling rate-limit window.`,
          );
        }

        this.telemetry.rateLimitWaitMs += waitMs;
        this.telemetry.totalWaitTimeMs += waitMs;
        await this.sleepWithAbort(waitMs, signal);
      }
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

  async execute<T>(
    task: () => Promise<T>,
    priority: RequestPriority = 'NORMAL',
    options?: ExecuteOptions,
  ): Promise<T> {
    this.telemetry.logicalOperations++;

    // 0. Check external abort signal
    if (options?.signal?.aborted) {
      this.telemetry.cancelledOperations++;
      const err = new Error('Investigation cancelled before request execution');
      err.name = 'AbortError';
      throw err;
    }

    // 1. Total request budget check (absolute limit across all requests)
    if (
      this.maxTotalBudget !== undefined &&
      this.telemetry.physicalAttempts >= this.maxTotalBudget
    ) {
      this.telemetry.budgetExclusions++;
      this.telemetry.blockedRequests++;
      throw new BudgetExhaustedError(
        `Request rejected: total request budget of ${this.maxTotalBudget} physical attempts exhausted.`,
      );
    }

    // 2. Budget reservation enforcement based on priority
    if (priority === 'PRELIMINARY' && this.maxTotalBudget !== undefined) {
      if (!this.canAffordPreliminary()) {
        const remaining = this.maxTotalBudget - this.telemetry.physicalAttempts;
        this.telemetry.budgetExclusions++;
        this.telemetry.blockedRequests++;
        throw new BudgetReservedError(
          `Preliminary request skipped: remaining provider budget (${remaining}) is reserved to protect factual comparisons (${this.protectedComparisonBudget}) and framing synthesis (${this.reservedForFraming}).`,
        );
      }
    } else if (
      (priority === 'NORMAL' || priority === 'COMPARISON') &&
      this.maxTotalBudget !== undefined
    ) {
      const remaining = this.maxTotalBudget - this.telemetry.physicalAttempts;
      if (remaining <= this.reservedForFraming) {
        this.telemetry.budgetExclusions++;
        this.telemetry.blockedRequests++;
        throw new BudgetReservedError(
          `Request skipped: remaining provider budget (${remaining}) is reserved for critical framing synthesis.`,
        );
      }
    }

    // 2. Total investigation deadline check
    if (this.deadlineMs !== undefined && Date.now() >= this.deadlineMs) {
      this.telemetry.blockedRequests++;
      throw new InvestigationTimeoutError(
        `Total investigation deadline of ${new Date(this.deadlineMs).toISOString()} exceeded before request dispatch.`,
      );
    }

    // 3. Acquire concurrency slot with cancellation awareness
    try {
      await this.acquireSlot(options?.signal);
    } catch (err) {
      if (options?.signal?.aborted) {
        this.telemetry.cancelledOperations++;
      }
      throw err;
    }

    try {
      let lastError: unknown;

      // 4. Bounded retry loop with single retry ownership
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        // Cancellation check
        if (options?.signal?.aborted) {
          this.telemetry.cancelledOperations++;
          const err = new Error('Investigation cancelled during retry execution');
          err.name = 'AbortError';
          throw err;
        }

        // Deadline check before attempt
        if (this.deadlineMs !== undefined && Date.now() >= this.deadlineMs) {
          this.telemetry.blockedRequests++;
          throw new InvestigationTimeoutError(
            `Total investigation deadline exceeded during attempt ${attempt}.`,
          );
        }

        // Check absolute total budget before each physical attempt (including retries)
        if (
          this.maxTotalBudget !== undefined &&
          this.telemetry.physicalAttempts >= this.maxTotalBudget
        ) {
          this.telemetry.budgetExclusions++;
          this.telemetry.blockedRequests++;
          throw new BudgetExhaustedError(
            `Attempt ${attempt} blocked: total request budget of ${this.maxTotalBudget} physical attempts exhausted.`,
          );
        }

        // Rate limit and pacing enforcement (delegated to sharedLimiter if configured)
        if (this.sharedLimiter) {
          const waitResult = await this.sharedLimiter.acquireDispatchPermission({
            deadlineMs: this.deadlineMs,
            signal: options?.signal,
            sleepFn: (ms) => this.sleepWithAbort(ms, options?.signal),
          });
          if (waitResult.rateLimitWaitMs > 0) {
            this.telemetry.rateLimitWaitMs += waitResult.rateLimitWaitMs;
            this.telemetry.totalWaitTimeMs += waitResult.rateLimitWaitMs;
          }
          if (waitResult.pacedWaitMs > 0) {
            this.telemetry.rateLimitWaitMs += waitResult.pacedWaitMs;
            this.telemetry.totalWaitTimeMs += waitResult.pacedWaitMs;
          }
        } else {
          // Rolling-window rate limit enforcement
          if (this.maxRequestsPerWindow !== undefined && this.maxRequestsPerWindow > 0) {
            await this.enforceRollingWindow(options?.signal);
          }

          // Inter-request pacing interval
          if (this.minIntervalMs > 0 && this.lastDispatchTime > 0) {
            const now = Date.now();
            const elapsed = now - this.lastDispatchTime;
            if (elapsed < this.minIntervalMs) {
              const pacingWait = this.minIntervalMs - elapsed;
              this.telemetry.rateLimitWaitMs += pacingWait;
              this.telemetry.totalWaitTimeMs += pacingWait;
              await this.sleepWithAbort(pacingWait, options?.signal);
            }
          }
        }

        const dispatchNow = Date.now();
        this.lastDispatchTime = dispatchNow;
        this.dispatchTimestamps.push(dispatchNow);
        if (this.sharedLimiter) {
          this.sharedLimiter.recordPhysicalDispatch(dispatchNow);
        }
        this.telemetry.physicalAttempts++;
        this.telemetry.attemptedRequests = this.telemetry.physicalAttempts;

        try {
          const result = await task();
          this.telemetry.successfulOperations++;
          this.telemetry.completedRequests = this.telemetry.successfulOperations;
          return result;
        } catch (err: unknown) {
          lastError = err;

          if (options?.signal?.aborted) {
            this.telemetry.cancelledOperations++;
            throw err;
          }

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
            if (this.sharedLimiter && err instanceof GeminiRateLimitError && err.retryDelayMs) {
              this.sharedLimiter.setCooldown(Date.now() + err.retryDelayMs);
            }
          }

          // If not retryable or retries exhausted, rethrow
          if (!isTransient || attempt >= this.maxRetries) {
            this.telemetry.failedOperations++;
            this.telemetry.failedRequests = this.telemetry.failedOperations;
            throw err;
          }

          // Check if another attempt is possible under maxTotalBudget
          if (
            this.maxTotalBudget !== undefined &&
            this.telemetry.physicalAttempts >= this.maxTotalBudget
          ) {
            this.telemetry.failedOperations++;
            this.telemetry.failedRequests = this.telemetry.failedOperations;
            throw new BudgetExhaustedError(
              `Retry aborted: total request budget of ${this.maxTotalBudget} physical attempts reached.`,
            );
          }

          // Check if preliminary retry would encroach on protected comparison budget
          if (priority === 'PRELIMINARY' && this.maxTotalBudget !== undefined) {
            const remaining = this.maxTotalBudget - this.telemetry.physicalAttempts;
            if (remaining <= this.protectedComparisonBudget + this.reservedForFraming) {
              this.telemetry.budgetExclusions++;
              this.telemetry.blockedRequests++;
              this.telemetry.failedOperations++;
              this.telemetry.failedRequests = this.telemetry.failedOperations;
              throw new BudgetReservedError(
                `Preliminary retry aborted: remaining provider budget (${remaining}) is reserved for protected comparisons (${this.protectedComparisonBudget}) and framing (${this.reservedForFraming}).`,
              );
            }
          }

          // Determine backoff delay respecting RetryInfo / Retry-After if provided
          const retryHintMs =
            err instanceof GeminiRateLimitError && err.retryDelayMs !== undefined
              ? err.retryDelayMs
              : null;
          const delay = this.calculateDelay(attempt, retryHintMs);

          // Check if retry sleep would exceed deadline
          if (this.deadlineMs !== undefined && Date.now() + delay >= this.deadlineMs) {
            this.telemetry.failedOperations++;
            this.telemetry.failedRequests = this.telemetry.failedOperations;
            throw new InvestigationTimeoutError(
              `Investigation deadline would be exceeded during ${delay}ms backoff sleep.`,
            );
          }

          this.telemetry.retryAttempts++;
          this.telemetry.retriedRequests = this.telemetry.retryAttempts;
          this.telemetry.backoffWaitMs += delay;
          this.telemetry.totalWaitTimeMs += delay;
          await this.sleepWithAbort(delay, options?.signal);
        }
      }

      this.telemetry.failedOperations++;
      this.telemetry.failedRequests = this.telemetry.failedOperations;
      throw lastError;
    } catch (err) {
      if (
        options?.signal?.aborted ||
        (err instanceof Error &&
          (err.name === 'AbortError' ||
            err.message.includes('cancelled') ||
            err.message.includes('aborted')))
      ) {
        this.telemetry.cancelledOperations++;
      }
      throw err;
    } finally {
      this.releaseSlot();
    }
  }

  wrapProvider(inner: ILLMProvider): CoordinatedLLMProvider {
    if (
      'disableInternalRetries' in inner &&
      typeof (inner as { disableInternalRetries?: () => void }).disableInternalRetries ===
        'function'
    ) {
      (inner as { disableInternalRetries: () => void }).disableInternalRetries();
    }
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
  private signal?: AbortSignal;

  constructor(inner: ILLMProvider, coordinator: ProviderBudgetCoordinator) {
    this.inner = inner;
    this.coordinator = coordinator;
    this.name = `coordinated-${inner.name}`;
  }

  setPriority(priority: RequestPriority): void {
    this.currentPriority = priority;
  }

  setSignal(signal?: AbortSignal): void {
    this.signal = signal;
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
    const effectiveSignal = config?.signal ?? this.signal;
    return this.coordinator.execute(
      () => this.inner.generateText(prompt, { ...config, signal: effectiveSignal }),
      this.currentPriority,
      { signal: effectiveSignal },
    );
  }

  async generateStructured<T>(
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    const effectiveSignal = config?.signal ?? this.signal;
    return this.coordinator.execute(
      () =>
        this.inner.generateStructured<T>(prompt, schemaDescription, {
          ...config,
          signal: effectiveSignal,
        }),
      this.currentPriority,
      { signal: effectiveSignal },
    );
  }
}
