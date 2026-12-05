import {
  FramingTimeReservedError,
  ProviderQuotaExhaustedError,
  RateWindowWaitError,
} from './errors';

export interface ProviderQuotaLimiterOptions {
  /** Maximum physical requests inside the rolling window (RPM when the window is 60s). */
  maxRequestsPerWindow?: number;
  /** Rolling window length in ms. Default 60,000. */
  rollingWindowMs?: number;
  /** Minimum delay between consecutive grants. Default 250. */
  minIntervalMs?: number;
  /** Maximum estimated tokens inside the rolling window (TPM when the window is 60s). */
  maxTokensPerWindow?: number;
  /** Maximum requests per UTC day. Not waited out: exceeding it throws ProviderQuotaExhaustedError. */
  maxRequestsPerDay?: number;
  /** Clock, for tests. */
  now?: () => number;
}

export interface QuotaAcquireParams {
  deadlineMs?: number;
  /** Tail of the deadline window this caller may not wait into (framing reserve). */
  reservedTailMs?: number;
  signal?: AbortSignal;
  sleepFn: (ms: number) => Promise<void>;
  /**
   * Rolling-window slots that only framing-class callers may use. Callers that are not
   * framing-class see a window capacity reduced by this number. Clamped so they keep at least one.
   */
  reservedWindowSlots?: number;
  /** True for FRAMING and CRITICAL callers: they may use the reserved slots. */
  mayUseReservedSlots?: boolean;
  /** Estimated tokens for this request, counted against the token window. */
  estimatedTokens?: number;
}

export interface DispatchGrant {
  rateLimitWaitMs: number;
  pacedWaitMs: number;
  /** Returns the granted capacity. Call it when the request is not dispatched after all. Idempotent. */
  release(): void;
}

interface WindowEntry {
  at: number;
  tokens: number;
  released: boolean;
}

function abortError(): Error {
  const err = new Error('Investigation cancelled while waiting for provider rate limiter');
  err.name = 'AbortError';
  return err;
}

/**
 * Process-wide limiter for one provider quota group (RPM window, TPM window, daily count, cooldown,
 * pacing). Instances are shared across investigations of a single process.
 *
 * A grant is recorded synchronously inside `acquire` in the same turn in which every condition was
 * verified, so concurrent callers can never jointly overshoot the window. After every wait all
 * conditions are checked again, including after a pacing sleep.
 */
export class ProviderQuotaLimiter {
  private entries: WindowEntry[] = [];
  private lastGrantAt = 0;
  private cooldownUntil = 0;
  private dayKey = '';
  private dayCount = 0;
  readonly maxRequestsPerWindow?: number;
  readonly rollingWindowMs: number;
  readonly minIntervalMs: number;
  readonly maxTokensPerWindow?: number;
  readonly maxRequestsPerDay?: number;
  private readonly clock: () => number;

  constructor(options: ProviderQuotaLimiterOptions = {}) {
    this.maxRequestsPerWindow = options.maxRequestsPerWindow;
    this.rollingWindowMs = Math.max(1000, options.rollingWindowMs ?? 60000);
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? 250);
    this.maxTokensPerWindow = options.maxTokensPerWindow;
    this.maxRequestsPerDay = options.maxRequestsPerDay;
    this.clock = options.now ?? Date.now;
  }

  private prune(now: number): void {
    const start = now - this.rollingWindowMs;
    this.entries = this.entries.filter((e) => e.at > start);
  }

  private rollDay(now: number): void {
    const key = new Date(now).toISOString().slice(0, 10);
    if (key !== this.dayKey) {
      this.dayKey = key;
      this.dayCount = 0;
    }
  }

  /** Timestamps of grants currently inside the window. */
  getTimestamps(): number[] {
    this.prune(this.clock());
    return this.entries.map((e) => e.at);
  }

  getRequestsToday(): number {
    this.rollDay(this.clock());
    return this.dayCount;
  }

  getCooldownUntil(): number {
    return this.cooldownUntil;
  }

  setCooldown(untilMs: number): void {
    if (untilMs > this.cooldownUntil) this.cooldownUntil = untilMs;
  }

  /** Records a dispatch made outside `acquire`. Retained for callers that do not use grants. */
  recordPhysicalDispatch(timestamp: number = this.clock()): void {
    this.lastGrantAt = timestamp;
    this.entries.push({ at: timestamp, tokens: 0, released: false });
  }

  private assertWaitFits(
    now: number,
    waitMs: number,
    deadlineMs: number | undefined,
    reservedTailMs: number,
    description: string,
  ): void {
    if (deadlineMs === undefined) return;
    if (now + waitMs >= deadlineMs) {
      throw new RateWindowWaitError(
        `Waiting ${waitMs}ms for ${description} would pass the investigation deadline.`,
      );
    }
    if (reservedTailMs > 0 && now + waitMs >= deadlineMs - reservedTailMs) {
      throw new FramingTimeReservedError(
        `Waiting ${waitMs}ms for ${description} would consume the wall-clock time reserved for statement framing.`,
      );
    }
  }

  async acquire(params: QuotaAcquireParams): Promise<DispatchGrant> {
    const { deadlineMs, signal, sleepFn } = params;
    const reservedTailMs = Math.max(0, params.reservedTailMs ?? 0);
    const tokens = Math.max(0, Math.floor(params.estimatedTokens ?? 0));
    let rateLimitWaitMs = 0;
    let pacedWaitMs = 0;

    if (this.maxTokensPerWindow !== undefined && tokens > this.maxTokensPerWindow) {
      throw new ProviderQuotaExhaustedError(
        'Request is larger than the provider token window and can never be admitted.',
      );
    }

    while (true) {
      if (signal?.aborted) throw abortError();
      const now = this.clock();

      // 1. Provider cooldown (for example from Retry-After)
      if (this.cooldownUntil > now) {
        const wait = this.cooldownUntil - now;
        this.assertWaitFits(now, wait, deadlineMs, reservedTailMs, 'provider cooldown');
        rateLimitWaitMs += wait;
        await sleepFn(wait);
        continue;
      }

      // 2. Daily quota. It is not waited out.
      if (this.maxRequestsPerDay !== undefined) {
        this.rollDay(now);
        if (this.dayCount >= this.maxRequestsPerDay) {
          throw new ProviderQuotaExhaustedError('Provider daily request quota is used up.');
        }
      }

      this.prune(now);

      // 3. Request window, minus the slots reserved for framing
      const max = this.maxRequestsPerWindow;
      if (max !== undefined && max > 0) {
        const reserved = params.mayUseReservedSlots
          ? 0
          : Math.min(Math.max(0, params.reservedWindowSlots ?? 0), Math.max(0, max - 1));
        const capacity = max - reserved;
        if (this.entries.length >= capacity) {
          const blocking = this.entries[this.entries.length - capacity]!;
          const wait = blocking.at + this.rollingWindowMs - now + 5;
          if (wait > 0) {
            this.assertWaitFits(now, wait, deadlineMs, reservedTailMs, 'rolling rate-limit window');
            rateLimitWaitMs += wait;
            await sleepFn(wait);
            continue;
          }
        }
      }

      // 4. Token window
      if (this.maxTokensPerWindow !== undefined && tokens > 0) {
        let used = this.entries.reduce((sum, e) => sum + e.tokens, 0);
        if (used + tokens > this.maxTokensPerWindow) {
          let freeAt = now;
          for (const e of this.entries) {
            if (used + tokens <= this.maxTokensPerWindow) break;
            used -= e.tokens;
            freeAt = e.at + this.rollingWindowMs;
          }
          const wait = Math.max(1, freeAt - now + 5);
          this.assertWaitFits(now, wait, deadlineMs, reservedTailMs, 'token window');
          rateLimitWaitMs += wait;
          await sleepFn(wait);
          continue;
        }
      }

      // 5. Pacing. All conditions are re-checked after the sleep.
      if (this.minIntervalMs > 0 && this.lastGrantAt > 0) {
        const elapsed = now - this.lastGrantAt;
        if (elapsed < this.minIntervalMs) {
          const wait = this.minIntervalMs - elapsed;
          this.assertWaitFits(now, wait, deadlineMs, reservedTailMs, 'request pacing');
          pacedWaitMs += wait;
          await sleepFn(wait);
          continue;
        }
      }

      // Grant, recorded synchronously in the turn that verified every condition.
      const entry: WindowEntry = { at: now, tokens, released: false };
      this.entries.push(entry);
      this.lastGrantAt = now;
      this.rollDay(now);
      this.dayCount++;
      return {
        rateLimitWaitMs,
        pacedWaitMs,
        release: () => {
          if (entry.released) return;
          entry.released = true;
          const idx = this.entries.indexOf(entry);
          if (idx !== -1) this.entries.splice(idx, 1);
          this.dayCount = Math.max(0, this.dayCount - 1);
        },
      };
    }
  }

  resetForTesting(): void {
    this.entries = [];
    this.lastGrantAt = 0;
    this.cooldownUntil = 0;
    this.dayKey = '';
    this.dayCount = 0;
  }
}
