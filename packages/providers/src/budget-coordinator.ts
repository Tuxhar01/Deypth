import type { ILLMProvider, ProviderModelConfig } from './interfaces';
import {
  BudgetExhaustedError,
  BudgetReservedError,
  FramingTimeReservedError,
  GeminiRateLimitError,
  InvestigationTimeoutError,
  ProviderError,
} from './errors';
import { DEFAULT_PRODUCTION_BUDGET_CONFIG, type ProductionBudgetConfig } from './config';
import { classifyProviderFailure, type ProviderFailureCategory } from './failure-classification';
import { ProviderQuotaLimiter, type ProviderQuotaLimiterOptions } from './quota-limiter';

export { DEFAULT_PRODUCTION_BUDGET_CONFIG, type ProductionBudgetConfig };

/** Per-call timeout applied when a caller supplies none and a deadline must still be enforced. */
export const DEFAULT_LLM_CALL_TIMEOUT_MS = 25000;

export type SharedProviderLimiterOptions = ProviderQuotaLimiterOptions;

/**
 * Process-wide shared rate limiter for LLM provider dispatches (single-instance Node.js).
 * It keeps rolling-window grants, pacing, daily and token counts and the provider cooldown across
 * investigations. It holds no investigation-local budget, cancellation or telemetry state.
 */
export class SharedProviderLimiter extends ProviderQuotaLimiter {}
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
  /**
   * Wall-clock tail of the deadline window reserved for statement framing, in ms.
   * Requests with any priority other than FRAMING or CRITICAL are not dispatched, and may not
   * wait or retry, into this tail. Default: 0 (no reservation) so direct constructions are unchanged.
   */
  framingReserveMs?: number;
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
  /**
   * Rolling-window slots that only framing-class requests may use, so other priorities cannot fill
   * the provider window and starve framing. Clamped so other priorities keep at least one slot.
   * Default 0 for direct constructions. Production wiring sets 1.
   */
  reservedFramingWindowSlots?: number;
  /** Shared process-wide provider rate limiter. Optional. If omitted, the coordinator uses a private limiter with the same logic. */
  sharedLimiter?: ProviderQuotaLimiter;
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
  /** Retries that were not attempted because they would have consumed protected capacity. */
  retriesBlockedByReservation: number;
  /** Requests skipped or cut short to preserve the framing wall-clock reserve. */
  timeReservedSkips: number;
  /** Physical attempts by request priority. */
  attemptsByPriority: Record<string, number>;
  /** Physical attempt outcomes: SUCCESS or a failure category. Contains no error text. */
  attemptOutcomes: Record<string, number>;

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
 *
 * Dispatch admission is a single synchronous check performed immediately before every physical
 * attempt, including retries, so concurrent callers can never jointly overshoot a reservation.
 */
export class ProviderBudgetCoordinator {
  readonly maxConcurrency: number;
  readonly minIntervalMs: number;
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly framingReserveMs: number;
  readonly maxTotalBudget?: number;
  readonly protectedComparisonBudget: number;
  readonly reservedForFraming: number;
  readonly maxRequestsPerWindow?: number;
  readonly rollingWindowMs: number;
  readonly sharedLimiter?: ProviderQuotaLimiter;
  readonly reservedFramingWindowSlots: number;
  private readonly limiter: ProviderQuotaLimiter;
  private framingReservationsReleased = false;
  readonly sleepFn: (ms: number) => Promise<void>;
  private isCustomSleep: boolean;
  private _deadlineMs?: number;

  private activeConcurrency = 0;
  private peakConcurrency = 0;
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
    retriesBlockedByReservation: 0,
    timeReservedSkips: 0,
    attemptsByPriority: {},
    attemptOutcomes: {},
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
    this._deadlineMs = options.deadlineMs;
    this.framingReserveMs = Math.max(0, options.framingReserveMs ?? 0);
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
    this.reservedFramingWindowSlots = Math.max(0, options.reservedFramingWindowSlots ?? 0);
    this.sharedLimiter = options.sharedLimiter;
    this.limiter =
      options.sharedLimiter ??
      new ProviderQuotaLimiter({
        maxRequestsPerWindow: this.maxRequestsPerWindow,
        rollingWindowMs: this.rollingWindowMs,
        minIntervalMs: this.minIntervalMs,
      });
    this.isCustomSleep = Boolean(options.sleepFn);
    this.sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Request budget currently held back for framing. Zero once the reservation has been released. */
  get effectiveReservedForFraming(): number {
    return this.framingReservationsReleased ? 0 : this.reservedForFraming;
  }

  /**
   * Releases the capacity held for statement framing: the request-budget reserve, the wall-clock
   * tail and the rolling-window slot. Call it only when deterministic analysis has established that
   * framing needs no model call, for example because a claim has an internal numerical contradiction.
   * Idempotent. Never call it merely because time or budget is short.
   */
  releaseFramingReservations(): void {
    this.framingReservationsReleased = true;
  }

  /** Re-arms the framing reservations at the start of a new investigation run. */
  restoreFramingReservations(): void {
    this.framingReservationsReleased = false;
  }

  get areFramingReservationsReleased(): boolean {
    return this.framingReservationsReleased;
  }
  get deadlineMs(): number | undefined {
    return this._deadlineMs;
  }

  /** Aligns the coordinator deadline with the investigation that is about to run. */
  setDeadlineMs(deadlineMs: number | undefined): void {
    this._deadlineMs = deadlineMs;
  }

  getTelemetry(): ProviderBudgetTelemetry {
    return {
      ...this.telemetry,
      attemptsByPriority: { ...this.telemetry.attemptsByPriority },
      attemptOutcomes: { ...this.telemetry.attemptOutcomes },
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
    return remaining > this.protectedComparisonBudget + this.effectiveReservedForFraming;
  }

  /**
   * Returns whether a factual comparison request can be afforded
   * without depleting the budget reserved for statement framing.
   */
  canAffordComparison(): boolean {
    if (this.maxTotalBudget === undefined) return true;
    const remaining = this.maxTotalBudget - this.telemetry.physicalAttempts;
    return remaining > this.effectiveReservedForFraming;
  }

  /**
   * Returns whether a non-critical request (e.g. additional atomic comparison)
   * can be afforded without depleting the budget reserved for high-value stages.
   */
  canAffordNonCritical(): boolean {
    return this.canAffordComparison() && !this.isFramingTimeReserved('NORMAL');
  }

  /**
   * Returns remaining physical request budget if configured.
   */
  getRemainingBudget(): number | undefined {
    if (this.maxTotalBudget === undefined) return undefined;
    return Math.max(0, this.maxTotalBudget - this.telemetry.physicalAttempts);
  }

  /** Returns remaining wall-clock time until the coordinator deadline, if configured. */
  getRemainingTimeMs(): number | undefined {
    if (this._deadlineMs === undefined) return undefined;
    return Math.max(0, this._deadlineMs - Date.now());
  }

  private reservedTailMs(priority: RequestPriority): number {
    if (this.framingReservationsReleased) return 0;
    return priority === 'FRAMING' || priority === 'CRITICAL' ? 0 : this.framingReserveMs;
  }

  /** True when the framing time reserve now blocks requests of this priority. */
  isFramingTimeReserved(priority: RequestPriority): boolean {
    const tail = this.reservedTailMs(priority);
    if (this._deadlineMs === undefined || tail <= 0) return false;
    return Date.now() >= this._deadlineMs - tail;
  }

  /**
   * Maximum time a request of this priority may still run, or undefined without a deadline.
   * Non-framing requests may not run into the framing reserve.
   */
  getDispatchTimeCapMs(priority: RequestPriority): number | undefined {
    if (this._deadlineMs === undefined) return undefined;
    return Math.max(0, this._deadlineMs - this.reservedTailMs(priority) - Date.now());
  }

  /**
   * Clamps a per-call timeout so an in-flight request cannot outlive the time its priority may use.
   * Without a deadline, the requested value is returned unchanged.
   */
  clampTimeoutMs(requestedMs: number | undefined, priority: RequestPriority): number | undefined {
    const cap = this.getDispatchTimeCapMs(priority);
    if (cap === undefined) return requestedMs;
    return Math.max(1, Math.min(requestedMs ?? DEFAULT_LLM_CALL_TIMEOUT_MS, cap));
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

  private calculateDelay(attempt: number, retryDelayMs?: number | null): number {
    if (typeof retryDelayMs === 'number' && Number.isFinite(retryDelayMs)) {
      return Math.min(Math.max(retryDelayMs, 0), this.maxDelayMs);
    }
    const exponential = this.baseDelayMs * Math.pow(2, attempt);
    const jitter = this.baseDelayMs > 0 ? Math.floor(Math.random() * 500) : 0;
    return Math.min(exponential + jitter, this.maxDelayMs);
  }

  /**
   * Synchronous dispatch admission. Must be called with no await between this check and the
   * physicalAttempts increment so that concurrent callers cannot jointly exceed a reservation.
   * Order: total budget, request reservation, hard deadline, framing time reservation.
   */
  private admitDispatch(priority: RequestPriority, attempt: number): void {
    const max = this.maxTotalBudget;
    if (max !== undefined) {
      if (this.telemetry.physicalAttempts >= max) {
        this.telemetry.budgetExclusions++;
        this.telemetry.blockedRequests++;
        throw new BudgetExhaustedError(
          attempt === 0
            ? `Request rejected: total request budget of ${max} physical attempts exhausted.`
            : `Attempt ${attempt} blocked: total request budget of ${max} physical attempts exhausted.`,
        );
      }
      const remaining = max - this.telemetry.physicalAttempts;
      if (
        priority === 'PRELIMINARY' &&
        remaining <= this.protectedComparisonBudget + this.effectiveReservedForFraming
      ) {
        this.telemetry.budgetExclusions++;
        this.telemetry.blockedRequests++;
        throw new BudgetReservedError(
          `Preliminary request skipped: remaining provider budget (${remaining}) is reserved to protect factual comparisons (${this.protectedComparisonBudget}) and framing synthesis (${this.effectiveReservedForFraming}).`,
        );
      }
      if (
        (priority === 'NORMAL' || priority === 'COMPARISON') &&
        remaining <= this.effectiveReservedForFraming
      ) {
        this.telemetry.budgetExclusions++;
        this.telemetry.blockedRequests++;
        throw new BudgetReservedError(
          `Request skipped: remaining provider budget (${remaining}) is reserved for critical framing synthesis.`,
        );
      }
    }

    if (this._deadlineMs !== undefined) {
      const now = Date.now();
      if (now >= this._deadlineMs) {
        this.telemetry.blockedRequests++;
        throw new InvestigationTimeoutError(
          attempt === 0
            ? `Total investigation deadline of ${new Date(this._deadlineMs).toISOString()} exceeded before request dispatch.`
            : `Total investigation deadline exceeded during attempt ${attempt}.`,
        );
      }
      const tail = this.reservedTailMs(priority);
      if (tail > 0 && now >= this._deadlineMs - tail) {
        this.telemetry.blockedRequests++;
        this.telemetry.timeReservedSkips++;
        throw new FramingTimeReservedError(
          `Request skipped: remaining wall-clock time (${this._deadlineMs - now}ms) is reserved for statement framing (${tail}ms).`,
        );
      }
    }
  }

  private recordAttemptOutcome(outcome: 'SUCCESS' | ProviderFailureCategory): void {
    this.telemetry.attemptOutcomes[outcome] = (this.telemetry.attemptOutcomes[outcome] ?? 0) + 1;
  }

  private isFramingClass(priority: RequestPriority): boolean {
    return priority === 'FRAMING' || priority === 'CRITICAL';
  }

  /** Waits for a limiter grant and folds the waits into telemetry. */
  private async acquireGrant(
    limiter: ProviderQuotaLimiter,
    priority: RequestPriority,
    signal?: AbortSignal,
    estimatedTokens?: number,
  ) {
    try {
      const grant = await limiter.acquire({
        deadlineMs: this._deadlineMs,
        reservedTailMs: this.reservedTailMs(priority),
        signal,
        sleepFn: (ms) => this.sleepWithAbort(ms, signal),
        reservedWindowSlots: this.framingReservationsReleased ? 0 : this.reservedFramingWindowSlots,
        mayUseReservedSlots: this.isFramingClass(priority),
        estimatedTokens,
      });
      const waited = grant.rateLimitWaitMs + grant.pacedWaitMs;
      if (waited > 0) {
        this.telemetry.rateLimitWaitMs += waited;
        this.telemetry.totalWaitTimeMs += waited;
      }
      return grant;
    } catch (err) {
      if (err instanceof FramingTimeReservedError) this.telemetry.timeReservedSkips++;
      throw err;
    }
  }

  /**
   * Counts one logical operation (one caller request) for routers that dispatch each physical
   * attempt themselves with dispatchOnce().
   */
  beginLogicalOperation(): void {
    this.telemetry.logicalOperations++;
  }

  /** Records how a router-owned logical operation ended. */
  endLogicalOperation(ok: boolean): void {
    if (ok) {
      this.telemetry.successfulOperations++;
      this.telemetry.completedRequests = this.telemetry.successfulOperations;
    } else {
      this.telemetry.failedOperations++;
      this.telemetry.failedRequests = this.telemetry.failedOperations;
    }
  }

  /**
   * Runs exactly one physical attempt: concurrency slot, limiter grant, atomic admission against
   * the investigation budget and deadline, then the task. There is no retry loop. The caller (the
   * provider router) owns retry and failover, so every physical attempt, including failover and
   * schema-repair attempts, is counted here once and nested retry multiplication cannot occur.
   * `limiter` selects the provider quota group for this attempt.
   */
  async dispatchOnce<T>(
    task: () => Promise<T>,
    priority: RequestPriority,
    options: {
      signal?: AbortSignal;
      limiter?: ProviderQuotaLimiter;
      estimatedTokens?: number;
      /** Zero-based index of this attempt inside the logical operation. */
      attempt?: number;
      /** Called with the failure category after a failed attempt, before the error is rethrown. */
      onFailure?: (err: unknown, category: ProviderFailureCategory) => void;
    } = {},
  ): Promise<T> {
    const { signal } = options;
    const attempt = options.attempt ?? 0;
    if (signal?.aborted) {
      this.telemetry.cancelledOperations++;
      const err = new Error('Investigation cancelled before request execution');
      err.name = 'AbortError';
      throw err;
    }
    this.admitDispatch(priority, attempt);
    try {
      await this.acquireSlot(signal);
    } catch (err) {
      if (signal?.aborted) this.telemetry.cancelledOperations++;
      throw err;
    }
    try {
      const grant = await this.acquireGrant(
        options.limiter ?? this.limiter,
        priority,
        signal,
        options.estimatedTokens,
      );
      if (signal?.aborted) {
        grant.release();
        this.telemetry.cancelledOperations++;
        const err = new Error('Investigation cancelled while waiting for provider capacity');
        err.name = 'AbortError';
        throw err;
      }
      try {
        this.admitDispatch(priority, attempt);
      } catch (admitErr) {
        grant.release();
        throw admitErr;
      }
      this.telemetry.physicalAttempts++;
      this.telemetry.attemptedRequests = this.telemetry.physicalAttempts;
      this.telemetry.attemptsByPriority[priority] =
        (this.telemetry.attemptsByPriority[priority] ?? 0) + 1;
      if (attempt > 0) {
        this.telemetry.retryAttempts++;
        this.telemetry.retriedRequests = this.telemetry.retryAttempts;
      }
      try {
        const result = await task();
        this.recordAttemptOutcome('SUCCESS');
        return result;
      } catch (err) {
        const category = classifyProviderFailure(err);
        this.recordAttemptOutcome(category);
        if (category === 'RATE_LIMITED') this.telemetry.rateLimitHits++;
        if (category === 'CANCELLED') this.telemetry.cancelledOperations++;
        options.onFailure?.(err, category);
        throw err;
      }
    } finally {
      this.releaseSlot();
    }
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

    // 1. Fail fast before queueing for a concurrency slot
    this.admitDispatch(priority, 0);

    // 2. Acquire concurrency slot with cancellation awareness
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

      // 3. Bounded retry loop with single retry ownership
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        // Cancellation check
        if (options?.signal?.aborted) {
          this.telemetry.cancelledOperations++;
          const err = new Error('Investigation cancelled during retry execution');
          err.name = 'AbortError';
          throw err;
        }

        // Rate-limit and pacing grant. Waits are bounded by the hard deadline and, for
        // non-framing priorities, by the framing time reserve. The grant is recorded atomically.
        const grant = await this.acquireGrant(this.limiter, priority, options?.signal);

        // Cancellation can arrive while waiting
        if (options?.signal?.aborted) {
          grant.release();
          this.telemetry.cancelledOperations++;
          const err = new Error('Investigation cancelled during retry execution');
          err.name = 'AbortError';
          throw err;
        }

        // Atomic admission immediately before dispatch (no await until the counter is updated)
        try {
          this.admitDispatch(priority, attempt);
        } catch (admitErr) {
          grant.release();
          if (
            attempt > 0 &&
            lastError !== undefined &&
            admitErr instanceof BudgetReservedError &&
            priority !== 'PRELIMINARY'
          ) {
            // The request already failed once. Report that provider failure instead of a skip.
            this.telemetry.retriesBlockedByReservation++;
            this.telemetry.failedOperations++;
            this.telemetry.failedRequests = this.telemetry.failedOperations;
            throw lastError;
          }
          throw admitErr;
        }
        this.telemetry.physicalAttempts++;
        this.telemetry.attemptedRequests = this.telemetry.physicalAttempts;
        this.telemetry.attemptsByPriority[priority] =
          (this.telemetry.attemptsByPriority[priority] ?? 0) + 1;

        try {
          const result = await task();
          this.telemetry.successfulOperations++;
          this.telemetry.completedRequests = this.telemetry.successfulOperations;
          this.recordAttemptOutcome('SUCCESS');
          return result;
        } catch (err: unknown) {
          lastError = err;
          this.recordAttemptOutcome(classifyProviderFailure(err));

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

          // A retry may never consume capacity protected for later stages.
          if (this.maxTotalBudget !== undefined) {
            const remaining = this.maxTotalBudget - this.telemetry.physicalAttempts;
            if (
              priority === 'PRELIMINARY' &&
              remaining <= this.protectedComparisonBudget + this.effectiveReservedForFraming
            ) {
              this.telemetry.budgetExclusions++;
              this.telemetry.blockedRequests++;
              this.telemetry.failedOperations++;
              this.telemetry.failedRequests = this.telemetry.failedOperations;
              this.telemetry.retriesBlockedByReservation++;
              throw new BudgetReservedError(
                `Preliminary retry aborted: remaining provider budget (${remaining}) is reserved for protected comparisons (${this.protectedComparisonBudget}) and framing (${this.effectiveReservedForFraming}).`,
              );
            }
            if (
              (priority === 'NORMAL' || priority === 'COMPARISON') &&
              remaining <= this.effectiveReservedForFraming
            ) {
              this.telemetry.retriesBlockedByReservation++;
              this.telemetry.failedOperations++;
              this.telemetry.failedRequests = this.telemetry.failedOperations;
              throw err;
            }
          }

          // Determine backoff delay respecting RetryInfo / Retry-After if provided
          const retryHintMs =
            err instanceof GeminiRateLimitError && err.retryDelayMs !== undefined
              ? err.retryDelayMs
              : null;
          const delay = this.calculateDelay(attempt, retryHintMs);

          // Check if retry sleep would exceed the deadline or the framing time reserve
          if (this._deadlineMs !== undefined) {
            const now = Date.now();
            if (now + delay >= this._deadlineMs) {
              this.telemetry.failedOperations++;
              this.telemetry.failedRequests = this.telemetry.failedOperations;
              throw new InvestigationTimeoutError(
                `Investigation deadline would be exceeded during ${delay}ms backoff sleep.`,
              );
            }
            const tail = this.reservedTailMs(priority);
            if (tail > 0 && now + delay >= this._deadlineMs - tail) {
              this.telemetry.retriesBlockedByReservation++;
              this.telemetry.timeReservedSkips++;
              this.telemetry.failedOperations++;
              this.telemetry.failedRequests = this.telemetry.failedOperations;
              throw err;
            }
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
 * Per-call timeouts are clamped at dispatch time so an in-flight request cannot outlive the
 * wall-clock time its priority may use.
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

  getPriority(): RequestPriority {
    return this.currentPriority;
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

  private buildConfig(
    config: ProviderModelConfig | undefined,
    signal: AbortSignal | undefined,
    priority: RequestPriority,
  ): ProviderModelConfig {
    const built: ProviderModelConfig = { ...config, signal };
    const clamped = this.coordinator.clampTimeoutMs(config?.timeoutMs, priority);
    if (clamped !== undefined) {
      built.timeoutMs = clamped;
    }
    return built;
  }

  async generateText(prompt: string, config?: ProviderModelConfig): Promise<string> {
    const effectiveSignal = config?.signal ?? this.signal;
    const priority = this.currentPriority;
    return this.coordinator.execute(
      () => this.inner.generateText(prompt, this.buildConfig(config, effectiveSignal, priority)),
      priority,
      { signal: effectiveSignal },
    );
  }

  async generateStructured<T>(
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    const effectiveSignal = config?.signal ?? this.signal;
    const priority = this.currentPriority;
    return this.coordinator.execute(
      () =>
        this.inner.generateStructured<T>(
          prompt,
          schemaDescription,
          this.buildConfig(config, effectiveSignal, priority),
        ),
      priority,
      { signal: effectiveSignal },
    );
  }
}
