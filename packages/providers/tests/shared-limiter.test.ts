import { describe, expect, it } from 'vitest';
import {
  BudgetExhaustedError,
  MockLLMProvider,
  ProviderBudgetCoordinator,
  SharedProviderLimiter,
  type ILLMProvider,
} from '../src';

describe('Phase 3B: SharedProviderLimiter Architecture Suite', () => {
  it('shares rolling-window rate limits across independent ProviderBudgetCoordinator instances', async () => {
    // 3 physical requests allowed per 500ms window
    const sharedLimiter = new SharedProviderLimiter({
      maxRequestsPerWindow: 3,
      rollingWindowMs: 500,
      minIntervalMs: 0,
    });

    const mockLLM: ILLMProvider = new MockLLMProvider({
      textHandler: () => 'OK',
    });

    const coordinator1 = new ProviderBudgetCoordinator({
      maxTotalBudget: 5,
      reservedForFraming: 0,
      maxConcurrency: 1,
      minIntervalMs: 0,
      sharedLimiter,
    });

    const coordinator2 = new ProviderBudgetCoordinator({
      maxTotalBudget: 5,
      reservedForFraming: 0,
      maxConcurrency: 1,
      minIntervalMs: 0,
      sharedLimiter,
    });

    const start = Date.now();

    // Coordinator 1 executes 2 requests
    await coordinator1.execute(() => mockLLM.generateText('req-1-1'));
    await coordinator1.execute(() => mockLLM.generateText('req-1-2'));

    // Coordinator 2 executes 1 request (3rd in the window)
    await coordinator2.execute(() => mockLLM.generateText('req-2-1'));

    // Both coordinators have shared the 3-request rolling window
    expect(sharedLimiter.getTimestamps()).toHaveLength(3);

    // 4th request from Coordinator 2 must wait for the rolling window to roll off
    await coordinator2.execute(() => mockLLM.generateText('req-2-2'));
    const elapsed = Date.now() - start;

    // Must have waited at least ~400ms for the oldest timestamp to exit the 500ms window
    expect(elapsed).toBeGreaterThanOrEqual(400);
  });

  it('shares provider cooldown across independent coordinators', async () => {
    const sharedLimiter = new SharedProviderLimiter({
      minIntervalMs: 0,
      rollingWindowMs: 60000,
    });

    const mockLLM: ILLMProvider = new MockLLMProvider({
      textHandler: () => 'OK',
    });

    const coordinator1 = new ProviderBudgetCoordinator({
      maxTotalBudget: 5,
      reservedForFraming: 0,
      maxConcurrency: 1,
      minIntervalMs: 0,
      sharedLimiter,
    });

    const coordinator2 = new ProviderBudgetCoordinator({
      maxTotalBudget: 5,
      reservedForFraming: 0,
      maxConcurrency: 1,
      minIntervalMs: 0,
      sharedLimiter,
    });

    // Coordinator 1 executes an initial request
    await coordinator1.execute(() => mockLLM.generateText('req-before-cooldown'));

    // Coordinator 1 sets cooldown of 250ms
    const cooldownDurationMs = 250;
    sharedLimiter.setCooldown(Date.now() + cooldownDurationMs);

    const start = Date.now();
    // Coordinator 2 dispatches a request - it must honor the shared cooldown
    await coordinator2.execute(() => mockLLM.generateText('req-after-cooldown'));
    const elapsed = Date.now() - start;

    expect(elapsed).toBeGreaterThanOrEqual(200);
  });

  it('preserves investigation-local budget isolation across distinct coordinators', async () => {
    const sharedLimiter = new SharedProviderLimiter({
      minIntervalMs: 0,
      rollingWindowMs: 60000,
    });

    const mockLLM: ILLMProvider = new MockLLMProvider({
      textHandler: () => 'OK',
    });

    // Coordinator 1 has a strict budget of 2 requests
    const coordinator1 = new ProviderBudgetCoordinator({
      maxTotalBudget: 2,
      reservedForFraming: 0,
      maxConcurrency: 1,
      minIntervalMs: 0,
      sharedLimiter,
    });

    // Coordinator 2 has a budget of 3 requests
    const coordinator2 = new ProviderBudgetCoordinator({
      maxTotalBudget: 3,
      reservedForFraming: 0,
      maxConcurrency: 1,
      minIntervalMs: 0,
      sharedLimiter,
    });

    // Coordinator 1 exhausts its 2 requests
    await coordinator1.execute(() => mockLLM.generateText('c1-1'));
    await coordinator1.execute(() => mockLLM.generateText('c1-2'));

    // 3rd request on Coordinator 1 throws BudgetExhaustedError
    await expect(coordinator1.execute(() => mockLLM.generateText('c1-3'))).rejects.toThrow(
      BudgetExhaustedError,
    );

    // Coordinator 2 can STILL execute its requests independently
    const res1 = await coordinator2.execute(() => mockLLM.generateText('c2-1'));
    const res2 = await coordinator2.execute(() => mockLLM.generateText('c2-2'));

    expect(res1).toBe('OK');
    expect(res2).toBe('OK');
    expect(coordinator1.getTelemetry().physicalAttempts).toBe(2);
    expect(coordinator2.getTelemetry().physicalAttempts).toBe(2);
  });

  it('preserves cancellation isolation: aborting one coordinator does not abort others', async () => {
    const sharedLimiter = new SharedProviderLimiter({
      minIntervalMs: 0,
      rollingWindowMs: 60000,
    });

    const mockLLM: ILLMProvider = new MockLLMProvider({
      textHandler: () => 'OK',
    });

    const abortController1 = new AbortController();

    const coordinator1 = new ProviderBudgetCoordinator({
      maxTotalBudget: 5,
      reservedForFraming: 0,
      sharedLimiter,
    });

    const coordinator2 = new ProviderBudgetCoordinator({
      maxTotalBudget: 5,
      reservedForFraming: 0,
      sharedLimiter,
    });

    // Abort coordinator 1
    abortController1.abort(new Error('User cancelled investigation 1'));

    // Coordinator 1 rejects immediately with cancellation reason
    await expect(
      coordinator1.execute(() => mockLLM.generateText('c1-aborted'), 'NORMAL', {
        signal: abortController1.signal,
      }),
    ).rejects.toThrow('Investigation cancelled');

    // Coordinator 2 continues unaffected
    const res = await coordinator2.execute(() => mockLLM.generateText('c2-active'));
    expect(res).toBe('OK');
  });
});
