import { describe, expect, it } from 'vitest';
import {
  BudgetReservedError,
  FramingTimeReservedError,
  ProviderBudgetCoordinator,
  ProviderQuotaExhaustedError,
  ProviderQuotaLimiter,
  RateWindowWaitError,
  classifyProviderFailure,
} from '../src';

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('Phase 5B: rolling-window capacity protection for framing', () => {
  it('non-framing callers cannot fill the window: one slot stays free for framing', async () => {
    const limiter = new ProviderQuotaLimiter({
      maxRequestsPerWindow: 3,
      rollingWindowMs: 60_000,
      minIntervalMs: 0,
    });
    const common = { sleepFn: realSleep, reservedWindowSlots: 1 };
    await limiter.acquire({ ...common });
    await limiter.acquire({ ...common });

    // A third non-framing request has to wait for the window. With a hard deadline soon, it is refused.
    await expect(
      limiter.acquire({ ...common, deadlineMs: Date.now() + 1000 }),
    ).rejects.toBeInstanceOf(RateWindowWaitError);

    // Framing still gets the reserved slot immediately.
    const framing = await limiter.acquire({ ...common, mayUseReservedSlots: true });
    expect(framing.rateLimitWaitMs).toBe(0);
    expect(limiter.getTimestamps()).toHaveLength(3);
  });

  it('is concurrency safe: simultaneous callers never exceed the window', async () => {
    const limiter = new ProviderQuotaLimiter({
      maxRequestsPerWindow: 2,
      rollingWindowMs: 300,
      minIntervalMs: 0,
    });
    let peak = 0;
    const run = async () => {
      await limiter.acquire({ sleepFn: realSleep });
      peak = Math.max(peak, limiter.getTimestamps().length);
    };
    await Promise.all(Array.from({ length: 6 }, run));
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('re-checks the window after a pacing sleep', async () => {
    const limiter = new ProviderQuotaLimiter({
      maxRequestsPerWindow: 2,
      rollingWindowMs: 60_000,
      minIntervalMs: 40,
    });
    const grants: number[] = [];
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        // The third caller can only be admitted after the window reopens; it must not slip
        // through because pacing finished first.
        try {
          await limiter.acquire({ sleepFn: realSleep, deadlineMs: Date.now() + 500 });
          grants.push(Date.now());
        } catch (err) {
          expect(err).toBeInstanceOf(RateWindowWaitError);
        }
      }),
    );
    expect(grants).toHaveLength(2);
    expect(limiter.getTimestamps()).toHaveLength(2);
  });

  it('returns capacity when a grant is released', async () => {
    const limiter = new ProviderQuotaLimiter({ maxRequestsPerWindow: 1, minIntervalMs: 0 });
    const grant = await limiter.acquire({ sleepFn: realSleep });
    expect(limiter.getTimestamps()).toHaveLength(1);
    grant.release();
    grant.release();
    expect(limiter.getTimestamps()).toHaveLength(0);
    expect(limiter.getRequestsToday()).toBe(0);
  });

  it('coordinator releases the window grant when admission fails after the wait', async () => {
    const limiter = new ProviderQuotaLimiter({ maxRequestsPerWindow: 5, minIntervalMs: 0 });
    const coordinator = new ProviderBudgetCoordinator({
      sharedLimiter: limiter,
      maxTotalBudget: 4,
      reservedForFraming: 3,
      maxRetries: 0,
      minIntervalMs: 0,
    });
    // remaining 4 > 3 so one comparison is admitted, then the reservation binds
    await coordinator.execute(async () => 'a', 'COMPARISON');
    await expect(coordinator.execute(async () => 'b', 'COMPARISON')).rejects.toBeInstanceOf(
      BudgetReservedError,
    );
    expect(limiter.getTimestamps()).toHaveLength(1);
  });

  it('coordinator reserves a window slot for framing through reservedFramingWindowSlots', async () => {
    const limiter = new ProviderQuotaLimiter({
      maxRequestsPerWindow: 2,
      rollingWindowMs: 60_000,
      minIntervalMs: 0,
    });
    const coordinator = new ProviderBudgetCoordinator({
      sharedLimiter: limiter,
      deadlineMs: Date.now() + 5000,
      reservedFramingWindowSlots: 1,
      reservedForFraming: 0,
      maxRetries: 0,
      minIntervalMs: 0,
    });
    await coordinator.execute(async () => 'c1', 'COMPARISON');
    const blocked = await coordinator.execute(async () => 'c2', 'COMPARISON').catch((e) => e);
    expect(blocked).toBeInstanceOf(RateWindowWaitError);
    await expect(coordinator.execute(async () => 'framing', 'FRAMING')).resolves.toBe('framing');
  });
});

describe('Phase 5B: rate-window waits are not reported as an exhausted deadline', () => {
  it('classifies a window wait that cannot fit as RATE_WINDOW_WAIT', async () => {
    const limiter = new ProviderQuotaLimiter({
      maxRequestsPerWindow: 1,
      rollingWindowMs: 30_000,
      minIntervalMs: 0,
    });
    const coordinator = new ProviderBudgetCoordinator({
      sharedLimiter: limiter,
      deadlineMs: Date.now() + 20_000,
      maxRetries: 0,
      minIntervalMs: 0,
    });
    await coordinator.execute(async () => 'x', 'FRAMING');
    const err = await coordinator.execute(async () => 'y', 'FRAMING').catch((e) => e);
    expect(err).toBeInstanceOf(RateWindowWaitError);
    expect(classifyProviderFailure(err)).toBe('RATE_WINDOW_WAIT');
  });

  it('keeps reservation skips distinct from the hard deadline', async () => {
    expect(classifyProviderFailure(new FramingTimeReservedError())).toBe('DEADLINE_RESERVED');
    expect(classifyProviderFailure(new ProviderQuotaExhaustedError())).toBe('QUOTA_EXHAUSTED');
  });
});

describe('Phase 5B: releasing framing reservations', () => {
  it('lifts the request-budget reserve only after an explicit release', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 3,
      reservedForFraming: 3,
      maxRetries: 0,
      minIntervalMs: 0,
    });
    await expect(coordinator.execute(async () => 'a', 'COMPARISON')).rejects.toBeInstanceOf(
      BudgetReservedError,
    );
    coordinator.releaseFramingReservations();
    expect(coordinator.areFramingReservationsReleased).toBe(true);
    await expect(coordinator.execute(async () => 'a', 'COMPARISON')).resolves.toBe('a');
  });

  it('lifts the wall-clock tail and the window slot after release', async () => {
    const limiter = new ProviderQuotaLimiter({
      maxRequestsPerWindow: 2,
      rollingWindowMs: 60_000,
      minIntervalMs: 0,
    });
    const coordinator = new ProviderBudgetCoordinator({
      sharedLimiter: limiter,
      deadlineMs: Date.now() + 60_000,
      framingReserveMs: 90_000,
      reservedFramingWindowSlots: 1,
      reservedForFraming: 0,
      maxRetries: 0,
      minIntervalMs: 0,
    });
    await expect(coordinator.execute(async () => 'a', 'COMPARISON')).rejects.toBeInstanceOf(
      FramingTimeReservedError,
    );
    coordinator.releaseFramingReservations();
    await expect(coordinator.execute(async () => 'a', 'COMPARISON')).resolves.toBe('a');
    await expect(coordinator.execute(async () => 'b', 'COMPARISON')).resolves.toBe('b');
  });

  it('does not release anything on its own when budget or time is merely short', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 1,
      reservedForFraming: 1,
      maxRetries: 0,
      minIntervalMs: 0,
    });
    await expect(coordinator.execute(async () => 'a', 'COMPARISON')).rejects.toBeInstanceOf(
      BudgetReservedError,
    );
    expect(coordinator.areFramingReservationsReleased).toBe(false);
    expect(coordinator.effectiveReservedForFraming).toBe(1);
  });
});

describe('Phase 5B: provider quota limits', () => {
  it('refuses, rather than waits for, an exhausted daily quota', async () => {
    const limiter = new ProviderQuotaLimiter({ maxRequestsPerDay: 2, minIntervalMs: 0 });
    await limiter.acquire({ sleepFn: realSleep });
    await limiter.acquire({ sleepFn: realSleep });
    await expect(limiter.acquire({ sleepFn: realSleep })).rejects.toBeInstanceOf(
      ProviderQuotaExhaustedError,
    );
  });

  it('refuses a request larger than the token window and holds back a full token window', async () => {
    const limiter = new ProviderQuotaLimiter({
      maxTokensPerWindow: 1000,
      rollingWindowMs: 60_000,
      minIntervalMs: 0,
    });
    await expect(
      limiter.acquire({ sleepFn: realSleep, estimatedTokens: 5000 }),
    ).rejects.toBeInstanceOf(ProviderQuotaExhaustedError);
    await limiter.acquire({ sleepFn: realSleep, estimatedTokens: 800 });
    await expect(
      limiter.acquire({
        sleepFn: realSleep,
        estimatedTokens: 400,
        deadlineMs: Date.now() + 2000,
      }),
    ).rejects.toBeInstanceOf(RateWindowWaitError);
  });

  it('honours a provider cooldown', async () => {
    const limiter = new ProviderQuotaLimiter({ minIntervalMs: 0 });
    limiter.setCooldown(Date.now() + 5000);
    await expect(
      limiter.acquire({ sleepFn: realSleep, deadlineMs: Date.now() + 1000 }),
    ).rejects.toBeInstanceOf(RateWindowWaitError);
  });
});

describe('Phase 5B: single physical-attempt accounting with dispatchOnce', () => {
  it('counts one attempt per call and never retries inside the coordinator', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 10,
      reservedForFraming: 0,
      maxRetries: 3,
      minIntervalMs: 0,
    });
    let calls = 0;
    const err = await coordinator
      .dispatchOnce(async () => {
        calls++;
        throw new Error('503 service unavailable');
      }, 'COMPARISON')
      .catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(calls).toBe(1);
    expect(coordinator.getTelemetry().physicalAttempts).toBe(1);
    expect(coordinator.getTelemetry().attemptOutcomes['PROVIDER_UNAVAILABLE']).toBe(1);
  });

  it('shares one investigation budget across attempts that use different quota groups', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 3,
      reservedForFraming: 0,
      minIntervalMs: 0,
    });
    const a = new ProviderQuotaLimiter({ minIntervalMs: 0 });
    const b = new ProviderQuotaLimiter({ minIntervalMs: 0 });
    await coordinator.dispatchOnce(async () => 1, 'COMPARISON', { limiter: a });
    await coordinator.dispatchOnce(async () => 2, 'COMPARISON', { limiter: b, attempt: 1 });
    await coordinator.dispatchOnce(async () => 3, 'COMPARISON', { limiter: a, attempt: 2 });
    await expect(
      coordinator.dispatchOnce(async () => 4, 'COMPARISON', { limiter: b, attempt: 3 }),
    ).rejects.toThrow(/budget/i);
    expect(coordinator.getTelemetry().physicalAttempts).toBe(3);
    expect(a.getTimestamps()).toHaveLength(2);
    expect(b.getTimestamps()).toHaveLength(1);
  });

  it('propagates cancellation to the wait for provider capacity', async () => {
    const limiter = new ProviderQuotaLimiter({
      maxRequestsPerWindow: 1,
      rollingWindowMs: 60_000,
      minIntervalMs: 0,
    });
    const coordinator = new ProviderBudgetCoordinator({ minIntervalMs: 0 });
    await coordinator.dispatchOnce(async () => 'x', 'NORMAL', { limiter });
    const controller = new AbortController();
    const pending = coordinator
      .dispatchOnce(async () => 'y', 'NORMAL', { limiter, signal: controller.signal })
      .catch((e) => e);
    setTimeout(() => controller.abort(), 20);
    const err = await pending;
    expect(classifyProviderFailure(err)).toBe('CANCELLED');
    expect(limiter.getTimestamps()).toHaveLength(1);
  });
});
