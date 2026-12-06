import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CircuitBreaker,
  ConfidentialityBlockedError,
  GEMINI_UNPAID_CONFIDENTIALITY,
  NoQualifiedProviderError,
  OpenAICompatibleProvider,
  PROMPT_VERSIONS,
  ProviderAuthError,
  ProviderBudgetCoordinator,
  ProviderError,
  ProviderPaymentRequiredError,
  ProviderQuotaLimiter,
  ProviderRateLimitError,
  ProviderRouter,
  ProvidersExhaustedError,
  QualificationRegistry,
  SearchAuthError,
  SearchProviderError,
  SearchRouter,
  buildRouterRuntime,
  classifyProviderFailure,
  createEndpoint,
  filterFreeOpenRouterModels,
  isConfidentialRouteEligible,
  type ConfidentialityMetadata,
  type ILLMProvider,
  type ISearchProvider,
  type ProviderModelConfig,
  type RouterEndpoint,
} from '../src';

interface Call {
  prompt: string;
  config?: ProviderModelConfig;
}

function adapter(
  handler: (call: Call, index: number) => unknown,
): ILLMProvider & { calls: Call[] } {
  const calls: Call[] = [];
  const run = async (prompt: string, config?: ProviderModelConfig) => {
    const index = calls.length;
    calls.push({ prompt, config });
    return handler({ prompt, config }, index);
  };
  return {
    name: 'fake',
    calls,
    generateText: async (p, c) => (await run(p, c)) as string,
    generateStructured: async <T>(p: string, _s: string, c?: ProviderModelConfig) =>
      (await run(p, c)) as T,
  };
}

const VERIFIED: ConfidentialityMetadata = {
  retention: 'NONE',
  training: 'NEVER',
  humanReview: 'NEVER',
  accountControlsVerified: true,
  verifiedOn: '2026-12-01',
};

function endpoint(
  providerId: string,
  modelId: string,
  a: ILLMProvider,
  extra: Partial<RouterEndpoint> = {},
): RouterEndpoint {
  return createEndpoint({
    providerId,
    modelId,
    adapter: a,
    tasks: ['CLAIM_EXTRACTION', 'QUERY_GENERATION', 'COMPARISON', 'FRAMING'],
    limiter: new ProviderQuotaLimiter({ minIntervalMs: 0 }),
    isConfigured: () => true,
    ...extra,
  });
}

const PV = PROMPT_VERSIONS.COMPARISON;
const FP = 'a'.repeat(64);
const cfg = (extra: Partial<ProviderModelConfig> = {}): ProviderModelConfig => ({
  task: 'COMPARISON',
  promptVersion: PV,
  ...extra,
});

function qualify(
  registry: QualificationRegistry,
  providerId: string,
  modelId: string,
  task: 'COMPARISON' | 'FRAMING' | 'CLAIM_EXTRACTION' | 'QUERY_GENERATION' = 'COMPARISON',
  promptVersion: string = PV,
) {
  registry.add({
    providerId,
    modelId,
    task,
    promptVersion,
    status: 'QUALIFIED',
    datasetVersion: 'test-1',
    evaluatedOn: '2026-12-01',
    stagesPassed: 3,
    behaviorFingerprint: FP,
  });
}

function setup(endpoints: RouterEndpoint[], registry?: QualificationRegistry, budget = 20) {
  const coordinator = new ProviderBudgetCoordinator({
    maxTotalBudget: budget,
    reservedForFraming: 0,
    protectedComparisonBudget: 0,
    minIntervalMs: 0,
    maxRetries: 3,
  });
  const reg = registry ?? QualificationRegistry.withIncumbentBaseline('m1');
  const router = new ProviderRouter({
    coordinator,
    endpoints,
    registry: reg,
    contractFingerprint: () => FP,
  });
  router.setPriority('COMPARISON');
  return { router, coordinator, registry: reg };
}

describe('Phase 5B router: qualification gates routing', () => {
  it('never sends a request to an unqualified model', async () => {
    const unqualified = adapter(() => ({ ok: true }));
    const { router } = setup([endpoint('groq', 'big-model', unqualified)]);
    await expect(router.generateStructured('p', 's', cfg())).rejects.toBeInstanceOf(
      NoQualifiedProviderError,
    );
    expect(unqualified.calls).toHaveLength(0);
  });

  it('qualification is exact: another prompt version or model is unqualified', async () => {
    const a = adapter(() => ({ ok: true }));
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    qualify(registry, 'groq', 'big-model', 'COMPARISON', PV);
    const { router } = setup([endpoint('groq', 'big-model', a)], registry);
    await expect(router.generateStructured('p', 's', cfg())).resolves.toEqual({ ok: true });
    await expect(
      router.generateStructured('p', 's', cfg({ promptVersion: 'comparison/v2' })),
    ).rejects.toBeInstanceOf(NoQualifiedProviderError);
    const other = adapter(() => ({ ok: true }));
    const { router: r2 } = setup([endpoint('groq', 'other-model', other)], registry);
    await expect(r2.generateStructured('p', 's', cfg())).rejects.toBeInstanceOf(
      NoQualifiedProviderError,
    );
    expect(other.calls).toHaveLength(0);
  });

  it('a call without task and prompt version fails closed', async () => {
    const a = adapter(() => ({}));
    const { router } = setup([endpoint('gemini', 'm1', a)]);
    await expect(router.generateStructured('p', 's')).rejects.toBeInstanceOf(
      NoQualifiedProviderError,
    );
    expect(a.calls).toHaveLength(0);
  });

  it('a QUALIFIED record needs evidence of evaluation', () => {
    const registry = new QualificationRegistry();
    expect(() =>
      registry.add({
        providerId: 'x',
        modelId: 'y',
        task: 'COMPARISON',
        promptVersion: PV,
        status: 'QUALIFIED',
      }),
    ).toThrow();
    expect(() => QualificationRegistry.fromJSON({ schemaVersion: 1, records: [{}] })).toThrow();
  });

  it('only the incumbent Gemini baseline is pre-registered', () => {
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    expect(registry.isQualified('gemini', 'm1', 'FRAMING', PROMPT_VERSIONS.FRAMING)).toBe(true);
    expect(registry.isQualified('gemini', 'm2', 'FRAMING', PROMPT_VERSIONS.FRAMING)).toBe(false);
    expect(registry.isQualified('groq', 'm1', 'FRAMING', PROMPT_VERSIONS.FRAMING)).toBe(false);
    expect(registry.all().every((r) => r.status === 'INCUMBENT_BASELINE')).toBe(true);
  });
});

describe('Phase 5B router: failover, shared budget and provenance', () => {
  function twoEndpoints(first: ILLMProvider, second: ILLMProvider) {
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    qualify(registry, 'groq', 'g1');
    return {
      registry,
      endpoints: [endpoint('gemini', 'm1', first), endpoint('groq', 'g1', second)],
    };
  }

  it('fails over to the next qualified endpoint and records provenance for each attempt', async () => {
    const down = adapter(() => {
      throw new ProviderError('[gemini] HTTP 503', true);
    });
    const up = adapter(() => ({ stance: 'SUPPORTS' }));
    const { registry, endpoints } = twoEndpoints(down, up);
    const { router, coordinator } = setup(endpoints, registry);

    await expect(router.generateStructured('p', 's', cfg())).resolves.toEqual({
      stance: 'SUPPORTS',
    });
    const records = router.getAttemptRecords();
    expect(records.map((r) => `${r.provenance.providerId}:${r.outcome}`)).toEqual([
      'gemini:PROVIDER_UNAVAILABLE',
      'groq:SUCCESS',
    ]);
    expect(router.getModelProvenance().actualModel).toBe('groq:g1');
    expect(router.getRoutingTelemetry().failovers).toBe(1);
    // Both physical attempts were admitted and counted once, by the coordinator.
    expect(coordinator.getTelemetry().physicalAttempts).toBe(2);
    expect(coordinator.getTelemetry().logicalOperations).toBe(1);
    expect(coordinator.getTelemetry().successfulOperations).toBe(1);
  });

  it('fallback attempts consume the same investigation budget', async () => {
    const down = adapter(() => {
      throw new ProviderError('[gemini] HTTP 503', true);
    });
    const up = adapter(() => ({ ok: 1 }));
    const { registry, endpoints } = twoEndpoints(down, up);
    const { router, coordinator } = setup(endpoints, registry, 3);

    await router.generateStructured('p', 's', cfg()); // 2 attempts
    // Gemini's breaker is still closed (one failure), so the next call tries it first: 1 attempt left.
    const err = await router.generateStructured('p', 's', cfg()).catch((e) => e);
    expect(coordinator.getTelemetry().physicalAttempts).toBe(3);
    expect(classifyProviderFailure(err)).toBe('BUDGET_EXHAUSTED');
    expect(up.calls.length + down.calls.length).toBe(3);
  });

  it('does not multiply retries: physical attempts equal adapter calls', async () => {
    const flaky = adapter(() => {
      throw new ProviderError('[gemini] HTTP 503', true);
    });
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    const { router, coordinator } = setup([endpoint('gemini', 'm1', flaky)], registry);
    const err = await router.generateStructured('p', 's', cfg()).catch((e) => e);
    expect(err).toBeInstanceOf(ProvidersExhaustedError);
    // Single endpoint: first try plus one retry. The coordinator's own maxRetries (3) is unused.
    expect(flaky.calls).toHaveLength(2);
    expect(coordinator.getTelemetry().physicalAttempts).toBe(2);
    expect(coordinator.getTelemetry().failedOperations).toBe(1);
  });

  it('reports provider exhaustion explicitly with category counts only', async () => {
    const a = adapter(() => {
      throw new ProviderError('[a] HTTP 500 secret-body-text', true);
    });
    const b = adapter(() => {
      throw new ProviderRateLimitError('b');
    });
    const { registry, endpoints } = twoEndpoints(a, b);
    const { router } = setup(endpoints, registry);
    const err = (await router.generateStructured('p', 's', cfg()).catch((e) => e)) as Error;
    expect(err).toBeInstanceOf(ProvidersExhaustedError);
    expect(classifyProviderFailure(err)).toBe('PROVIDERS_EXHAUSTED');
    expect((err as ProvidersExhaustedError).attemptSummary).toEqual({
      PROVIDER_UNAVAILABLE: 1,
      RATE_LIMITED: 1,
    });
    expect(err.message).not.toContain('secret-body-text');
  });

  it('applies Retry-After to the endpoint limiter and routes around it', async () => {
    const limited = adapter(() => {
      throw new ProviderRateLimitError('gemini', 5000);
    });
    const ok = adapter(() => ({ ok: true }));
    const { registry, endpoints } = twoEndpoints(limited, ok);
    const { router } = setup(endpoints, registry);
    await router.generateStructured('p', 's', cfg());
    expect(endpoints[0]!.limiter.getCooldownUntil()).toBeGreaterThan(Date.now() + 3000);
    // The next call waits on the cooldown only if time allows. Under a deadline it fails over at once.
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 10,
      reservedForFraming: 0,
      protectedComparisonBudget: 0,
      minIntervalMs: 0,
      deadlineMs: Date.now() + 2000,
    });
    const r2 = new ProviderRouter({
      coordinator,
      endpoints,
      registry,
      contractFingerprint: () => FP,
    });
    r2.setPriority('COMPARISON');
    limited.calls.length = 0;
    await expect(r2.generateStructured('p', 's', cfg())).resolves.toEqual({ ok: true });
    expect(limited.calls).toHaveLength(0);
  });

  it('opens a circuit after repeated failures and probes after the cooldown', async () => {
    let now = 1_000_000;
    const breaker = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 1000, now: () => now });
    breaker.recordFailure();
    expect(breaker.isAvailable()).toBe(true);
    breaker.recordFailure();
    expect(breaker.getState()).toBe('OPEN');
    expect(breaker.tryAcquire()).toBe(false);
    now += 1001;
    expect(breaker.getState()).toBe('HALF_OPEN');
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false); // only one probe
    breaker.recordFailure();
    expect(breaker.getState()).toBe('OPEN');
    now += 1001;
    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordSuccess();
    expect(breaker.getState()).toBe('CLOSED');
  });

  it('rejected credentials trip the breaker and the endpoint is skipped afterwards', async () => {
    const badKey = adapter(() => {
      throw new ProviderAuthError('gemini');
    });
    const ok = adapter(() => ({ ok: true }));
    const { registry, endpoints } = twoEndpoints(badKey, ok);
    const { router } = setup(endpoints, registry);
    await router.generateStructured('p', 's', cfg());
    await router.generateStructured('p', 's', cfg());
    expect(badKey.calls).toHaveLength(1);
    expect(endpoints[0]!.breaker.getState()).toBe('OPEN');
  });

  it('models in one account quota group share a limiter and its daily cap', async () => {
    const shared = new ProviderQuotaLimiter({ maxRequestsPerDay: 1, minIntervalMs: 0 });
    const a = adapter(() => ({ model: 'a' }));
    const b = adapter(() => ({ model: 'b' }));
    const registry = new QualificationRegistry();
    qualify(registry, 'cloudflare', 'a');
    qualify(registry, 'cloudflare', 'b');
    const { router } = setup(
      [
        endpoint('cloudflare', 'a', a, { limiter: shared }),
        endpoint('cloudflare', 'b', b, { limiter: shared }),
      ],
      registry,
    );
    await expect(router.generateStructured('p', 's', cfg())).resolves.toEqual({ model: 'a' });
    // The account quota is used up. The second model cannot add capacity.
    const err = await router.generateStructured('p', 's', cfg()).catch((e) => e);
    expect(err).toBeInstanceOf(ProvidersExhaustedError);
    expect(b.calls).toHaveLength(0);
  });

  it('skips endpoints whose context window cannot hold the prompt', async () => {
    const small = adapter(() => ({ who: 'small' }));
    const large = adapter(() => ({ who: 'large' }));
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    qualify(registry, 'groq', 'g1');
    const { router } = setup(
      [
        endpoint('gemini', 'm1', small, { contextWindowTokens: 2000 }),
        endpoint('groq', 'g1', large, { contextWindowTokens: 100000 }),
      ],
      registry,
    );
    await expect(router.generateStructured('x'.repeat(30000), 's', cfg())).resolves.toEqual({
      who: 'large',
    });
    expect(small.calls).toHaveLength(0);
  });
});

describe('Phase 5B router: structured output validation and repair', () => {
  const Schema = z.object({ stance: z.enum(['SUPPORTS', 'CONTRADICTS']) });

  it('repairs once with a counted attempt that names fields and never echoes values', async () => {
    const a = adapter((_c, i) =>
      i === 0 ? { stance: 'LEAKED-USER-TEXT' } : { stance: 'SUPPORTS' },
    );
    const { router, coordinator } = setup([endpoint('gemini', 'm1', a)]);
    const out = await router.generateStructured('p', 's', cfg({ outputSchema: Schema }));
    expect(out).toEqual({ stance: 'SUPPORTS' });
    expect(a.calls).toHaveLength(2);
    expect(a.calls[1]!.prompt).toContain('stance');
    expect(a.calls[1]!.prompt).not.toContain('LEAKED-USER-TEXT');
    expect(coordinator.getTelemetry().physicalAttempts).toBe(2);
    expect(router.getRoutingTelemetry().repairAttempts).toBe(1);
  });

  it('after a failed repair moves to another endpoint, then reports exhaustion', async () => {
    const bad1 = adapter(() => ({ stance: 'nope' }));
    const bad2 = adapter(() => ({ stance: 'nope' }));
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    qualify(registry, 'groq', 'g1');
    const { router } = setup(
      [endpoint('gemini', 'm1', bad1), endpoint('groq', 'g1', bad2)],
      registry,
    );
    const err = await router
      .generateStructured('p', 's', cfg({ outputSchema: Schema }))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ProvidersExhaustedError);
    expect(bad1.calls).toHaveLength(2); // original plus the one repair
    expect(bad2.calls).toHaveLength(1);
    // Bad answers are not an outage: no breaker opened.
    expect(router.getRoutingTelemetry().breakerStates['gemini:m1']).toBe('CLOSED');
  });
});

describe('Phase 5B router: cancellation and deadlines', () => {
  it('passes the abort signal and a clamped timeout to the adapter', async () => {
    const a = adapter(() => ({ ok: true }));
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() + 4000,
      minIntervalMs: 0,
    });
    const router = new ProviderRouter({
      contractFingerprint: () => FP,
      coordinator,
      endpoints: [endpoint('gemini', 'm1', a)],
      registry: QualificationRegistry.withIncumbentBaseline('m1'),
    });
    router.setPriority('COMPARISON');
    const controller = new AbortController();
    await router.generateStructured('p', 's', cfg({ signal: controller.signal, timeoutMs: 25000 }));
    expect(a.calls[0]!.config?.signal).toBeDefined();
    expect(a.calls[0]!.config!.timeoutMs!).toBeLessThanOrEqual(4000);
    expect(a.calls[0]!.config?.model).toBe('m1');
  });

  it('stops at once on cancellation and does not try other endpoints', async () => {
    const controller = new AbortController();
    const first = adapter(async () => {
      controller.abort();
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    });
    const second = adapter(() => ({ ok: true }));
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    qualify(registry, 'groq', 'g1');
    const { router } = setup(
      [endpoint('gemini', 'm1', first), endpoint('groq', 'g1', second)],
      registry,
    );
    const err = await router
      .generateStructured('p', 's', cfg({ signal: controller.signal }))
      .catch((e) => e);
    expect(classifyProviderFailure(err)).toBe('CANCELLED');
    expect(second.calls).toHaveLength(0);
  });

  it('a request-budget skip is a skip, not a provider failure', async () => {
    const a = adapter(() => ({ ok: true }));
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 3,
      reservedForFraming: 3,
      minIntervalMs: 0,
    });
    const router = new ProviderRouter({
      contractFingerprint: () => FP,
      coordinator,
      endpoints: [endpoint('gemini', 'm1', a)],
      registry: QualificationRegistry.withIncumbentBaseline('m1'),
    });
    router.setPriority('COMPARISON');
    const err = await router.generateStructured('p', 's', cfg()).catch((e) => e);
    expect(classifyProviderFailure(err)).toBe('BUDGET_RESERVED');
    expect(a.calls).toHaveLength(0);
  });
});

describe('Phase 5B confidentiality', () => {
  it('requires every verified fact; zero retention alone is not enough', () => {
    expect(isConfidentialRouteEligible(VERIFIED, true)).toBe(true);
    expect(isConfidentialRouteEligible(VERIFIED, false)).toBe(false);
    expect(isConfidentialRouteEligible(undefined, true)).toBe(false);
    expect(isConfidentialRouteEligible({ ...VERIFIED, humanReview: 'POSSIBLE' }, true)).toBe(false);
    expect(isConfidentialRouteEligible({ ...VERIFIED, training: 'UNKNOWN' }, true)).toBe(false);
    expect(
      isConfidentialRouteEligible({ ...VERIFIED, retention: 'LIMITED_OPERATIONAL' }, true),
    ).toBe(false);
    expect(isConfidentialRouteEligible({ ...VERIFIED, accountControlsVerified: false }, true)).toBe(
      false,
    );
    expect(isConfidentialRouteEligible({ ...VERIFIED, verifiedOn: undefined }, true)).toBe(false);
  });

  it('unpaid Gemini is never confidential-safe, even with the global switch on', async () => {
    expect(isConfidentialRouteEligible(GEMINI_UNPAID_CONFIDENTIALITY, true)).toBe(false);
    const a = adapter(() => ({ ok: true }));
    const router = new ProviderRouter({
      contractFingerprint: () => FP,
      coordinator: new ProviderBudgetCoordinator({ minIntervalMs: 0 }),
      endpoints: [endpoint('gemini', 'm1', a, { confidentiality: GEMINI_UNPAID_CONFIDENTIALITY })],
      registry: QualificationRegistry.withIncumbentBaseline('m1'),
      confidentialRoutingEnabled: true,
    });
    const err = await router
      .generateStructured('p', 's', cfg({ confidentiality: 'CONFIDENTIAL' }))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConfidentialityBlockedError);
    expect(classifyProviderFailure(err)).toBe('CONFIDENTIALITY_BLOCKED');
    expect(a.calls).toHaveLength(0);
  });

  it('confidential requests never fall back to a public route', async () => {
    const verified = adapter(() => {
      throw new ProviderError('[v] HTTP 503', true);
    });
    const publicRoute = adapter(() => ({ ok: true }));
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    qualify(registry, 'zdr', 'z1');
    const router = new ProviderRouter({
      contractFingerprint: () => FP,
      coordinator: new ProviderBudgetCoordinator({ minIntervalMs: 0, maxTotalBudget: 20 }),
      endpoints: [
        endpoint('zdr', 'z1', verified, { confidentiality: VERIFIED }),
        endpoint('gemini', 'm1', publicRoute, { confidentiality: GEMINI_UNPAID_CONFIDENTIALITY }),
      ],
      registry,
      confidentialRoutingEnabled: true,
    });
    router.setPriority('COMPARISON');
    const err = await router
      .generateStructured('p', 's', cfg({ confidentiality: 'CONFIDENTIAL' }))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ProvidersExhaustedError);
    expect(publicRoute.calls).toHaveLength(0);
  });

  it('is off by default in the environment', () => {
    const runtime = buildRouterRuntime({ env: {} });
    expect(runtime.confidentialRoutingEnabled).toBe(false);
    expect(
      runtime.llmEndpoints.every((e) => !isConfidentialRouteEligible(e.confidentiality, true)),
    ).toBe(true);
  });
});

describe('Phase 5B search router', () => {
  const searchEndpoint = (id: string, provider: ISearchProvider, extra = {}) => ({
    id,
    provider,
    breaker: new CircuitBreaker(),
    isConfigured: () => true,
    ...extra,
  });
  const search = (fn: () => unknown): ISearchProvider & { calls: number } => {
    const p = {
      name: 'x',
      calls: 0,
      search: async () => {
        p.calls++;
        return fn() as never;
      },
    };
    return p;
  };

  it('fails over in order and passes only the remaining time', async () => {
    const seen: Array<number | undefined> = [];
    const bad: ISearchProvider = {
      name: 'bad',
      search: async (_q, _m, o) => {
        seen.push(o?.timeoutMs);
        throw new SearchProviderError('bad', 'HTTP 500', 500, true);
      },
    };
    const good = search(() => [{ title: 't', url: 'https://a.example/x', snippet: '' }]);
    const router = new SearchRouter({
      endpoints: [searchEndpoint('serper', bad), searchEndpoint('tavily', good)],
    });
    const out = await router.search('q', 5, { timeoutMs: 8000 });
    expect(out).toHaveLength(1);
    expect(seen[0]).toBeLessThanOrEqual(8000);
    expect(router.getTelemetry().failovers).toBe(1);
  });

  it('does not fail over on cancellation', async () => {
    const controller = new AbortController();
    const first: ISearchProvider = {
      name: 'a',
      search: async () => {
        controller.abort();
        const e = new Error('aborted');
        e.name = 'AbortError';
        throw e;
      },
    };
    const second = search(() => []);
    const router = new SearchRouter({
      endpoints: [searchEndpoint('a', first), searchEndpoint('b', second)],
    });
    await expect(router.search('q', 5, { signal: controller.signal })).rejects.toThrow();
    expect(second.calls).toBe(0);
  });

  it('refuses confidential queries without a verified route', async () => {
    const p = search(() => []);
    const router = new SearchRouter({ endpoints: [searchEndpoint('a', p)] });
    await expect(router.search('q', 5, { confidentiality: 'CONFIDENTIAL' })).rejects.toBeInstanceOf(
      ConfidentialityBlockedError,
    );
    expect(p.calls).toBe(0);
  });

  it('respects a monthly cap and reports an authentication failure only if every provider rejected', async () => {
    const p = search(() => []);
    const capped = new SearchRouter({ endpoints: [searchEndpoint('a', p, { monthlyLimit: 2 })] });
    await capped.search('q');
    await capped.search('q');
    await expect(capped.search('q')).rejects.toBeInstanceOf(SearchProviderError);
    expect(p.calls).toBe(2);

    const reject: ISearchProvider = {
      name: 'r',
      search: async () => {
        throw new SearchAuthError('r');
      },
    };
    const allBad = new SearchRouter({
      endpoints: [searchEndpoint('a', reject), searchEndpoint('b', reject)],
    });
    await expect(allBad.search('q')).rejects.toBeInstanceOf(SearchAuthError);
  });

  it('skips unconfigured providers', async () => {
    const p = search(() => []);
    const router = new SearchRouter({
      endpoints: [searchEndpoint('a', p, { isConfigured: () => false })],
    });
    await expect(router.search('q')).rejects.toBeInstanceOf(SearchProviderError);
    expect(p.calls).toBe(0);
  });
});

describe('Phase 5B OpenAI-compatible adapter', () => {
  function fetchStub(status: number, body: unknown, headers: Record<string, string> = {}) {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fn = (async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(JSON.stringify(body), { status, headers });
    }) as unknown as typeof fetch;
    return { fn, requests };
  }
  const make = (fetchFn: typeof fetch, apiKey: string | undefined = 'sk-test-secret') =>
    new OpenAICompatibleProvider({
      providerId: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1/',
      apiKey,
      model: 'openai/gpt-oss-120b',
      fetchFn,
    });

  it('sends one authenticated chat completion request and parses JSON output', async () => {
    const { fn, requests } = fetchStub(200, {
      model: 'openai/gpt-oss-120b',
      choices: [{ message: { content: '```json\n{"a":1}\n```' } }],
    });
    const out = await make(fn).generateStructured<{ a: number }>('hello', 'schema', {
      temperature: 0,
    });
    expect(out).toEqual({ a: 1 });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    const headers = requests[0]!.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer sk-test-secret');
    const body = JSON.parse(requests[0]!.init.body as string);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(JSON.stringify(body)).not.toContain('sk-test-secret');
  });

  it('maps statuses to typed errors and never echoes the response body', async () => {
    const run = (status: number, headers = {}) =>
      make(fetchStub(status, { error: 'BODY-WITH-PROMPT-ECHO' }, headers).fn)
        .generateText('p')
        .then(
          () => new Error('no error'),
          (e: unknown) => e as Error,
        );
    const rate = await run(429, { 'retry-after': '7' });
    expect(rate).toBeInstanceOf(ProviderRateLimitError);
    expect((rate as ProviderRateLimitError).retryAfterMs).toBe(7000);
    expect(await run(401)).toBeInstanceOf(ProviderAuthError);
    expect(await run(403)).toBeInstanceOf(ProviderAuthError);
    expect(await run(402)).toBeInstanceOf(ProviderPaymentRequiredError);
    const server = await run(503);
    expect(classifyProviderFailure(server)).toBe('PROVIDER_UNAVAILABLE');
    for (const e of [rate, server]) expect(e.message).not.toContain('BODY-WITH-PROMPT-ECHO');
  });

  it('is disabled without a key and makes no request', async () => {
    const { fn, requests } = fetchStub(200, {});
    const provider = make(fn, '');
    expect(provider.isConfigured()).toBe(false);
    await expect(provider.generateText('p')).rejects.toBeInstanceOf(ProviderAuthError);
    expect(requests).toHaveLength(0);
  });

  it('reports unusable output without including it', async () => {
    const { fn } = fetchStub(200, { choices: [{ message: { content: 'not json SECRET' } }] });
    const err = await make(fn)
      .generateStructured('p', 's')
      .then(
        () => new Error('no error'),
        (e: unknown) => e as Error,
      );
    expect(classifyProviderFailure(err)).toBe('INVALID_MODEL_OUTPUT');
    expect(err.message).not.toContain('SECRET');
  });

  it('cancellation reaches the HTTP request', async () => {
    const controller = new AbortController();
    const fn = (async (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      })) as unknown as typeof fetch;
    const pending = make(fn)
      .generateText('p', { signal: controller.signal, timeoutMs: 5000 })
      .catch((e) => e as Error);
    setTimeout(() => controller.abort(), 10);
    expect(classifyProviderFailure(await pending)).toBe('CANCELLED');
  });
});

describe('Phase 5B runtime configuration', () => {
  it('builds every non-Gemini provider disabled when credentials are missing', () => {
    const runtime = buildRouterRuntime({ env: { GEMINI_API_KEY: 'g' } });
    const configured = runtime.llmEndpoints
      .filter((e) => e.isConfigured())
      .map((e) => e.providerId);
    expect(new Set(configured)).toEqual(new Set(['gemini']));
    expect(runtime.hasAlternativeLlmRoutes).toBe(false);
    expect(runtime.searchEndpoints.every((e) => !e.isConfigured())).toBe(true);
  });

  it('only free OpenRouter models are accepted', () => {
    expect(filterFreeOpenRouterModels(['a/b:free', 'c/d', 'e/f:free:extended'])).toEqual({
      accepted: ['a/b:free'],
      rejected: 2,
    });
    const runtime = buildRouterRuntime({
      env: { OPENROUTER_API_KEY: 'k', OPENROUTER_MODELS: 'a/b:free,c/d' },
    });
    const ids = runtime.llmEndpoints
      .filter((e) => e.providerId === 'openrouter')
      .map((e) => e.modelId);
    expect(ids).toEqual(['a/b:free']);
    expect(runtime.describe().rejectedOpenRouterModels).toBe(1);
  });

  it('Cloudflare models share one account-level limiter, Groq models do not', () => {
    const runtime = buildRouterRuntime({
      env: {
        CLOUDFLARE_ACCOUNT_ID: 'acct',
        CLOUDFLARE_API_TOKEN: 'tok',
        CLOUDFLARE_MODELS: '@cf/a,@cf/b',
        GROQ_API_KEY: 'k',
        GROQ_MODELS: 'g/a,g/b',
      },
    });
    const cf = runtime.llmEndpoints.filter((e) => e.providerId === 'cloudflare');
    const groq = runtime.llmEndpoints.filter((e) => e.providerId === 'groq');
    expect(cf).toHaveLength(2);
    expect(cf[0]!.limiter).toBe(cf[1]!.limiter);
    expect(groq[0]!.limiter).not.toBe(groq[1]!.limiter);
    expect(runtime.hasAlternativeLlmRoutes).toBe(true);
  });

  it('only the incumbent model is qualified; alternatives stay inactive for evidence tasks', async () => {
    const runtime = buildRouterRuntime({
      env: {
        GEMINI_API_KEY: 'g',
        GEMINI_MODEL: 'm1',
        GEMINI_FALLBACK_MODELS: 'm2',
        GROQ_API_KEY: 'k',
      },
    });
    const router = new ProviderRouter({
      contractFingerprint: () => FP,
      coordinator: new ProviderBudgetCoordinator({ minIntervalMs: 0 }),
      endpoints: runtime.llmEndpoints,
      registry: runtime.registry,
    });
    const chain = router.resolveChain('COMPARISON', PROMPT_VERSIONS.COMPARISON);
    expect(chain.map((e) => `${e.providerId}:${e.modelId}`)).toEqual(['gemini:m1']);
  });

  it('describe() contains no secrets', () => {
    const runtime = buildRouterRuntime({
      env: {
        GEMINI_API_KEY: 'SECRET-GEMINI',
        GROQ_API_KEY: 'SECRET-GROQ',
        CLOUDFLARE_API_TOKEN: 'SECRET-CF',
      },
    });
    expect(JSON.stringify(runtime.describe())).not.toContain('SECRET');
  });

  it('routing telemetry and provenance carry no prompts or secrets', async () => {
    const a = adapter(() => ({ ok: true }));
    const { router } = setup([endpoint('gemini', 'm1', a)]);
    await router.generateStructured('PROMPT-WITH-USER-TEXT', 'SCHEMA', cfg());
    const dump = JSON.stringify([router.getAttemptRecords(), router.getRoutingTelemetry()]);
    expect(dump).not.toContain('PROMPT-WITH-USER-TEXT');
    expect(dump).not.toContain('SCHEMA');
  });
});

describe('Phase 5B.2 OpenAI-compatible adapter completion budget', () => {
  it('sends a default completion budget and reports a truncated reply by finish reason, without content', async () => {
    const requests: string[] = [];
    const fn = (async (_url: string, init: RequestInit) => {
      requests.push(init.body as string);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"stance": "SUPP' }, finish_reason: 'length' }],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const provider = new OpenAICompatibleProvider({
      providerId: 'cloudflare',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/x/ai/v1',
      apiKey: 'k',
      model: '@cf/openai/gpt-oss-120b',
      fetchFn: fn,
      defaultMaxTokens: 4096,
    });
    const err = (await provider.generateStructured('p', 's').then(
      () => new Error('no error'),
      (e: unknown) => e as Error,
    )) as Error & { issuePaths?: string[] };
    expect(JSON.parse(requests[0]!).max_tokens).toBe(4096);
    expect(err.issuePaths).toEqual(['$json(finish=length)']);
    expect(err.message).not.toContain('SUPP');
    expect(provider.lastFinishReason).toBe('length');
  });

  it('an explicit maxTokens wins over the default', async () => {
    const requests: string[] = [];
    const fn = (async (_url: string, init: RequestInit) => {
      requests.push(init.body as string);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"a":1}' } }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const provider = new OpenAICompatibleProvider({
      providerId: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'k',
      model: 'm',
      fetchFn: fn,
      defaultMaxTokens: 4096,
    });
    await provider.generateStructured('p', 's', { maxTokens: 300 });
    expect(JSON.parse(requests[0]!).max_tokens).toBe(300);
  });
});
