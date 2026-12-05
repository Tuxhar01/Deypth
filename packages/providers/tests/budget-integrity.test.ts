import { describe, expect, it } from 'vitest';
import {
  BudgetExhaustedError,
  BudgetReservedError,
  CoordinatedLLMProvider,
  FramingTimeReservedError,
  GeminiRateLimitError,
  InvestigationTimeoutError,
  MockLLMProvider,
  ProviderBudgetCoordinator,
  SharedProviderLimiter,
  classifyProviderFailure,
  isProviderCausedFailure,
  loadValidatedBudgetConfig,
  resolveDeadlineEnvelope,
} from '../src';

const noSleep = () => Promise.resolve();

function transientFailure(): Error {
  return new Error('503 service temporarily unavailable (demand spike)');
}

describe('Phase 5A: retry reservations keep protected framing capacity', () => {
  it('a comparison that keeps failing cannot retry into the framing request reserve', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 6,
      protectedComparisonBudget: 1,
      reservedForFraming: 2,
      maxRetries: 10,
      baseDelayMs: 0,
      minIntervalMs: 0,
      sleepFn: noSleep,
    });

    let attempts = 0;
    const failure = transientFailure();
    await expect(
      coordinator.execute(async () => {
        attempts++;
        throw failure;
      }, 'COMPARISON'),
    ).rejects.toBe(failure); // the real provider failure is reported, not a budget skip

    // 6 total, 2 reserved: attempts are allowed while remaining > 2 (6, 5, 4, 3) = 4 attempts
    expect(attempts).toBe(4);
    expect(coordinator.getRemainingBudget()).toBe(2);
    expect(coordinator.getTelemetry().retriesBlockedByReservation).toBe(1);

    // The reserve is still intact for framing
    await expect(coordinator.execute(async () => 'framed', 'FRAMING')).resolves.toBe('framed');
  });

  it('a preliminary request cannot retry into protected comparison or framing capacity', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 12,
      protectedComparisonBudget: 8,
      reservedForFraming: 3,
      maxRetries: 5,
      baseDelayMs: 0,
      minIntervalMs: 0,
      sleepFn: noSleep,
    });

    let attempts = 0;
    await expect(
      coordinator.execute(async () => {
        attempts++;
        throw transientFailure();
      }, 'PRELIMINARY'),
    ).rejects.toBeInstanceOf(BudgetReservedError);

    // remaining must exceed 8 + 3 = 11. Only the first attempt (remaining 12) is admitted.
    expect(attempts).toBe(1);
    expect(coordinator.getRemainingBudget()).toBe(11);
  });

  it('concurrent comparisons cannot jointly overshoot the framing reserve', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 5,
      protectedComparisonBudget: 1,
      reservedForFraming: 3,
      maxConcurrency: 4,
      maxRetries: 0,
      minIntervalMs: 0,
      sleepFn: noSleep,
    });

    const settled = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        coordinator.execute(async () => {
          await new Promise((r) => setTimeout(r, 5));
          return 'ok';
        }, 'COMPARISON'),
      ),
    );

    const fulfilled = settled.filter((s) => s.status === 'fulfilled').length;
    const rejected = settled.filter(
      (s) => s.status === 'rejected' && s.reason instanceof BudgetReservedError,
    ).length;

    // Dispatch is allowed while remaining > 3, so exactly 2 of 4 start (remaining 5, then 4).
    expect(fulfilled).toBe(2);
    expect(rejected).toBe(2);
    expect(coordinator.getTelemetry().physicalAttempts).toBe(2);
    expect(coordinator.getRemainingBudget()).toBe(3);
  });

  it('exhausting the total budget is reported as budget exhaustion, never a provider failure', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 1,
      reservedForFraming: 0,
      protectedComparisonBudget: 0,
      maxRetries: 0,
      minIntervalMs: 0,
      sleepFn: noSleep,
    });
    await coordinator.execute(async () => 'first', 'FRAMING');
    const err = await coordinator.execute(async () => 'second', 'FRAMING').catch((e) => e);
    expect(err).toBeInstanceOf(BudgetExhaustedError);
    expect(classifyProviderFailure(err)).toBe('BUDGET_EXHAUSTED');
    expect(isProviderCausedFailure(classifyProviderFailure(err))).toBe(false);
  });
});

describe('Phase 5A: wall-clock protection for framing', () => {
  it('refuses non-framing dispatch inside the framing time reserve but allows framing', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() + 60_000,
      framingReserveMs: 90_000, // the whole window is reserved
      maxRetries: 0,
      minIntervalMs: 0,
      sleepFn: noSleep,
    });

    const comparison = await coordinator.execute(async () => 'x', 'COMPARISON').catch((e) => e);
    expect(comparison).toBeInstanceOf(FramingTimeReservedError);
    expect(comparison).toBeInstanceOf(BudgetReservedError); // handled as a skip by the stages
    expect(classifyProviderFailure(comparison)).toBe('DEADLINE_RESERVED');
    expect(coordinator.getTelemetry().timeReservedSkips).toBeGreaterThan(0);

    await expect(coordinator.execute(async () => 'framed', 'FRAMING')).resolves.toBe('framed');
  });

  it('a rate-limit wait that would run into the framing reserve is skipped, not waited out', async () => {
    const limiter = new SharedProviderLimiter({
      maxRequestsPerWindow: 1,
      rollingWindowMs: 1000,
      minIntervalMs: 0,
    });
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() + 3000,
      framingReserveMs: 2500,
      sharedLimiter: limiter,
      maxRetries: 0,
      minIntervalMs: 0,
    });

    // Consume the single slot in the window with a framing-class request
    await coordinator.execute(async () => 'a', 'FRAMING');

    // Waiting ~1000ms would land inside the reserved tail (starts at ~500ms)
    const err = await coordinator.execute(async () => 'b', 'COMPARISON').catch((e) => e);
    expect(err).toBeInstanceOf(FramingTimeReservedError);
  });

  it('a backoff that would run into the framing reserve is not slept and reports the real failure', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() + 1000,
      framingReserveMs: 900,
      maxRetries: 3,
      baseDelayMs: 300,
      minIntervalMs: 0,
    });

    let attempts = 0;
    const failure = transientFailure();
    const started = Date.now();
    const err = await coordinator
      .execute(async () => {
        attempts++;
        throw failure;
      }, 'COMPARISON')
      .catch((e) => e);

    expect(err).toBe(failure);
    expect(attempts).toBe(1);
    expect(Date.now() - started).toBeLessThan(250); // no backoff sleep was taken
    expect(coordinator.getTelemetry().retriesBlockedByReservation).toBe(1);
  });

  it('distinguishes a passed deadline from a reservation skip', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() - 1,
      framingReserveMs: 1000,
      maxRetries: 0,
      minIntervalMs: 0,
      sleepFn: noSleep,
    });
    const err = await coordinator.execute(async () => 'x', 'FRAMING').catch((e) => e);
    expect(err).toBeInstanceOf(InvestigationTimeoutError);
    expect(classifyProviderFailure(err)).toBe('DEADLINE_EXHAUSTED');
  });

  it('clamps in-flight request timeouts to the time each priority may use', async () => {
    const deadline = Date.now() + 50_000;
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: deadline,
      framingReserveMs: 40_000,
      maxRetries: 0,
      minIntervalMs: 0,
      sleepFn: noSleep,
    });

    const comparisonCap = coordinator.getDispatchTimeCapMs('COMPARISON')!;
    expect(comparisonCap).toBeLessThanOrEqual(10_000);
    expect(coordinator.clampTimeoutMs(25_000, 'COMPARISON')).toBeLessThanOrEqual(10_000);
    // Framing may use the whole remaining window, bounded by its own request timeout
    expect(coordinator.clampTimeoutMs(25_000, 'FRAMING')).toBe(25_000);
    expect(coordinator.clampTimeoutMs(undefined, 'FRAMING')).toBe(25_000);

    // Without a deadline the requested value is left untouched
    const open = new ProviderBudgetCoordinator({ minIntervalMs: 0 });
    expect(open.clampTimeoutMs(undefined, 'COMPARISON')).toBeUndefined();
    expect(open.clampTimeoutMs(12_000, 'COMPARISON')).toBe(12_000);
  });

  it('passes the clamped timeout to the inner provider at dispatch time', async () => {
    const mock = new MockLLMProvider({ structuredHandler: () => ({ ok: true }) });
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() + 50_000,
      framingReserveMs: 40_000,
      maxRetries: 0,
      minIntervalMs: 0,
      sleepFn: noSleep,
    });
    const provider = new CoordinatedLLMProvider(mock, coordinator);

    provider.setPriority('COMPARISON');
    await provider.generateStructured('p', 's', { timeoutMs: 25_000 });
    provider.setPriority('FRAMING');
    await provider.generateStructured('p', 's');

    const [comparisonCall, framingCall] = mock.recordedCalls;
    expect(comparisonCall?.config?.timeoutMs).toBeLessThanOrEqual(10_000);
    expect(framingCall?.config?.timeoutMs).toBe(25_000);
  });

  it('rate-limit hints still honor the framing reserve for comparisons', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() + 10_000,
      framingReserveMs: 9_000,
      maxRetries: 2,
      baseDelayMs: 0,
      minIntervalMs: 0,
      sleepFn: noSleep,
    });
    const rateLimited = new GeminiRateLimitError('429 quota', 5_000);
    const err = await coordinator
      .execute(async () => {
        throw rateLimited;
      }, 'COMPARISON')
      .catch((e) => e);
    expect(err).toBe(rateLimited);
    expect(classifyProviderFailure(err)).toBe('RATE_LIMITED');
    expect(isProviderCausedFailure('RATE_LIMITED')).toBe(true);
  });
});

describe('Phase 5A: failure classification', () => {
  it('separates provider, deadline, budget and cancellation causes', () => {
    const abort = new Error('Investigation cancelled');
    abort.name = 'AbortError';
    const deadline = new Error('Investigation exceeded allocated deadline');
    deadline.name = 'InvestigationDeadlineExceededError';

    expect(classifyProviderFailure(new Error('503 high demand'))).toBe('PROVIDER_UNAVAILABLE');
    expect(classifyProviderFailure(new Error('Gemini request timed out after 25000ms'))).toBe(
      'REQUEST_TIMEOUT',
    );
    expect(classifyProviderFailure(new GeminiRateLimitError())).toBe('RATE_LIMITED');
    expect(classifyProviderFailure(new BudgetReservedError())).toBe('BUDGET_RESERVED');
    expect(classifyProviderFailure(new FramingTimeReservedError())).toBe('DEADLINE_RESERVED');
    expect(classifyProviderFailure(new BudgetExhaustedError())).toBe('BUDGET_EXHAUSTED');
    expect(classifyProviderFailure(new InvestigationTimeoutError())).toBe('DEADLINE_EXHAUSTED');
    expect(classifyProviderFailure(deadline)).toBe('DEADLINE_EXHAUSTED');
    expect(classifyProviderFailure(abort)).toBe('CANCELLED');
  });

  it('only provider-caused categories count as provider failures', () => {
    for (const category of [
      'BUDGET_RESERVED',
      'DEADLINE_RESERVED',
      'BUDGET_EXHAUSTED',
      'DEADLINE_EXHAUSTED',
      'CANCELLED',
    ] as const) {
      expect(isProviderCausedFailure(category)).toBe(false);
    }
    for (const category of [
      'RATE_LIMITED',
      'REQUEST_TIMEOUT',
      'PROVIDER_UNAVAILABLE',
      'INVALID_MODEL_OUTPUT',
    ] as const) {
      expect(isProviderCausedFailure(category)).toBe(true);
    }
  });
});

describe('Phase 5A: deadline configuration', () => {
  it('keeps the current effective production envelope when INVESTIGATION_DEADLINE_MS=110000', () => {
    const config = loadValidatedBudgetConfig({
      INVESTIGATION_DEADLINE_MS: '110000',
      MAX_TOTAL_BUDGET: '19',
      PROTECTED_COMPARISON_BUDGET: '8',
      RESERVED_FOR_FRAMING: '3',
    });
    const envelope = resolveDeadlineEnvelope(config);
    // Documented behavior: the variable is the SERVICE deadline; the pipeline deadline is 5s earlier.
    expect(envelope.serviceDeadlineMs).toBe(110_000);
    expect(envelope.pipelineDeadlineMs).toBe(105_000);
    expect(envelope.finalizationMarginMs).toBe(5_000);
    expect(envelope.framingReserveMs).toBe(30_000);
  });

  it('defaults to 115s service and 110s pipeline deadlines with a 30s framing reserve', () => {
    const envelope = resolveDeadlineEnvelope(loadValidatedBudgetConfig({}));
    expect(envelope).toEqual({
      serviceDeadlineMs: 115_000,
      pipelineDeadlineMs: 110_000,
      framingReserveMs: 30_000,
      finalizationMarginMs: 5_000,
    });
  });

  it('rejects a framing reserve that is not smaller than the pipeline deadline', () => {
    expect(() =>
      loadValidatedBudgetConfig({ INVESTIGATION_TIMEOUT_MS: '60000', FRAMING_RESERVE_MS: '60000' }),
    ).toThrow(/framingReserveMs/);
  });

  it('keeps a proportionate reserve when a short pipeline timeout is configured', () => {
    const config = loadValidatedBudgetConfig({ INVESTIGATION_TIMEOUT_MS: '20000' });
    expect(config.framingReserveMs).toBeLessThan(config.investigationTimeoutMs);
  });

  it('does not increase any existing request or quota default', () => {
    const config = loadValidatedBudgetConfig({});
    expect(config.maxTotalBudget).toBe(19);
    expect(config.protectedComparisonBudget).toBe(8);
    expect(config.reservedForFraming).toBe(3);
    expect(config.maxRequestsPerWindow).toBe(12);
    expect(config.maxConcurrency).toBe(2);
    expect(config.maxComparisonsPerClaim).toBe(4);
  });
});
