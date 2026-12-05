export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  /** Consecutive failures that open the circuit. Default 3. */
  failureThreshold?: number;
  /** How long the circuit stays open before a single probe is allowed. Default 60s. */
  cooldownMs?: number;
  now?: () => number;
}

/**
 * Per-endpoint circuit breaker. Process-wide state, no investigation-local data.
 * After the cooldown one probe request is allowed (HALF_OPEN). Its outcome closes or reopens it.
 */
export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private consecutiveFailures = 0;
  private openUntil = 0;
  private probeInFlight = false;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 3);
    this.cooldownMs = Math.max(0, options.cooldownMs ?? 60_000);
    this.now = options.now ?? Date.now;
  }

  getState(): CircuitState {
    if (this.state === 'OPEN' && this.now() >= this.openUntil) return 'HALF_OPEN';
    return this.state;
  }

  /** Reserves permission for one request. Synchronous so concurrent callers cannot both probe. */
  tryAcquire(): boolean {
    const state = this.getState();
    if (state === 'CLOSED') return true;
    if (state === 'HALF_OPEN') {
      if (this.probeInFlight) return false;
      this.state = 'HALF_OPEN';
      this.probeInFlight = true;
      return true;
    }
    return false;
  }

  /** Non-reserving check for scheduling and diagnostics. */
  isAvailable(): boolean {
    const state = this.getState();
    return state === 'CLOSED' || (state === 'HALF_OPEN' && !this.probeInFlight);
  }

  recordSuccess(): void {
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.probeInFlight = false;
  }

  /** `cooldownMs` overrides the default, for example from a Retry-After header. */
  recordFailure(cooldownMs?: number): void {
    this.probeInFlight = false;
    this.consecutiveFailures++;
    if (this.state === 'HALF_OPEN' || this.consecutiveFailures >= this.failureThreshold) {
      this.open(cooldownMs);
    }
  }

  /** Opens at once, for failures that retrying cannot fix (rejected credentials, no credit). */
  trip(cooldownMs?: number): void {
    this.probeInFlight = false;
    this.consecutiveFailures = this.failureThreshold;
    this.open(cooldownMs);
  }

  /** Releases a probe reservation that ended in a skip, not a provider outcome. */
  releaseProbe(): void {
    this.probeInFlight = false;
  }

  private open(cooldownMs?: number): void {
    this.state = 'OPEN';
    this.openUntil = this.now() + Math.max(0, cooldownMs ?? this.cooldownMs);
  }

  reset(): void {
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openUntil = 0;
    this.probeInFlight = false;
  }
}
