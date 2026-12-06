import { describe, expect, it } from 'vitest';
import {
  CircuitBreaker,
  MockContentFetchProvider,
  MockSearchProvider,
  PROMPT_VERSIONS,
  type ProviderBudgetCoordinator,
  ProviderError,
  ProviderQuotaLimiter,
  ProviderRateLimitError,
  ProviderRouter,
  QualificationRegistry,
  SearchProviderError,
  SearchRouter,
  createEndpoint,
  type ILLMProvider,
  type LlmTaskClass,
  type ProviderModelConfig,
  type RouterEndpoint,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';

/**
 * Phase 5B.2 provider failover acceptance. The real pipeline runs through the real router. Faults
 * are injected deterministically into the endpoints, so no live quota is spent and every scenario
 * is reproducible.
 */

const CLAIM = 'The probe launched in 2021 and reached orbit in 2022.';
const PAGE = 'https://www.nasa.gov/mission';
const FP = 'f'.repeat(64);
const TASKS: LlmTaskClass[] = ['CLAIM_EXTRACTION', 'QUERY_GENERATION', 'COMPARISON', 'FRAMING'];

function answer(prompt: string): unknown {
  if (prompt.includes('extract atomic, verifiable factual claims'))
    return { claims: [{ claimText: CLAIM }] };
  if (prompt.includes('missing contextual dimensions')) return { queries: [] };
  if (prompt.includes('targeted, neutral web search queries')) return { queries: ['probe launch'] };
  if (prompt.includes('forensic evidence comparison agent')) {
    return {
      proposedQuote: CLAIM,
      stance: 'SUPPORTS',
      relevance: 'DIRECTLY_RELEVANT',
      entityAlignment: 'EXACT_MATCH',
      predicateRelation: 'EQUIVALENT',
      temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
      modality: 'FACTUAL_HISTORICAL',
      evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
      contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
      quantityScope: 'NOT_APPLICABLE',
      quoteSubstantiatesStance: true,
      hasMaterialOmission: false,
      framingCategory: 'ACCURATELY_FRAMED',
      divergenceNotes: 'Direct statement.',
    };
  }
  if (prompt.includes('epistemological framing analyst')) {
    return {
      proposedFraming: 'ACCURATELY_FRAMED',
      materialImplication: 'None.',
      hasMaterialOmission: false,
      explanation: 'No omission in the evaluated sample.',
    };
  }
  return {};
}

type Fault = (call: number, prompt: string, config?: ProviderModelConfig) => unknown;

class FaultyAdapter implements ILLMProvider {
  readonly name: string;
  calls = 0;
  signals: Array<AbortSignal | undefined> = [];
  constructor(
    name: string,
    private fault?: Fault,
  ) {
    this.name = name;
  }
  async generateText(): Promise<string> {
    throw new Error('not used');
  }
  async generateStructured<T>(
    prompt: string,
    _s: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    this.calls++;
    this.signals.push(config?.signal);
    if (config?.signal?.aborted) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    const injected = this.fault?.(this.calls, prompt, config);
    if (injected instanceof Error) throw injected;
    if (injected !== undefined) return injected as T;
    return answer(prompt) as T;
  }
}

function endpoint(
  providerId: string,
  modelId: string,
  adapter: ILLMProvider,
  breaker = new CircuitBreaker(),
): RouterEndpoint {
  return createEndpoint({
    providerId,
    modelId,
    adapter,
    tasks: TASKS,
    limiter: new ProviderQuotaLimiter({ minIntervalMs: 0 }),
    breaker,
    isConfigured: () => true,
  });
}

/** Incumbent baseline for gemini:m1; fallback records with a fingerprint for every task and prompt. */
function registry(): QualificationRegistry {
  const r = QualificationRegistry.withIncumbentBaseline('m1');
  const pairs: Array<[LlmTaskClass, string]> = [
    ['CLAIM_EXTRACTION', PROMPT_VERSIONS.CLAIM_EXTRACTION],
    ['CLAIM_EXTRACTION', PROMPT_VERSIONS.CLAIM_RELATIONSHIPS],
    ['QUERY_GENERATION', PROMPT_VERSIONS.QUERY_GENERATION],
    ['QUERY_GENERATION', PROMPT_VERSIONS.CONTEXTUAL_QUERY_GENERATION],
    ['COMPARISON', PROMPT_VERSIONS.COMPARISON],
    ['FRAMING', PROMPT_VERSIONS.FRAMING],
  ];
  for (const [task, promptVersion] of pairs) {
    r.add({
      providerId: 'cloudflare',
      modelId: 'fallback-a',
      task,
      promptVersion,
      status: 'QUALIFIED',
      datasetVersion: 'test',
      evaluatedOn: '2026-12-06',
      stagesPassed: 3,
      behaviorFingerprint: FP,
    });
  }
  return r;
}

function pipelineWith(
  endpoints: RouterEndpoint[],
  extra: {
    maxTotalBudget?: number;
    reservedForFraming?: number;
    search?: MockSearchProvider | SearchRouter;
  } = {},
) {
  let router: ProviderRouter | undefined;
  let coordinator: ProviderBudgetCoordinator | undefined;
  const pipeline = new InvestigationPipeline({
    llmProviderFactory: (c) => {
      coordinator = c;
      router = new ProviderRouter({
        coordinator: c,
        endpoints,
        registry: registry(),
        contractFingerprint: () => FP,
      });
      return router;
    },
    searchProvider:
      extra.search ??
      new MockSearchProvider({ defaultResults: [{ title: 't', url: PAGE, snippet: 's' }] }),
    fetchProvider: new MockContentFetchProvider({
      urlMap: { [PAGE]: { body: `Mission\n${CLAIM}` } },
    }),
    requestPacingMs: 0,
    maxRetries: 0,
    maxTotalBudget: extra.maxTotalBudget,
    reservedForFraming: extra.reservedForFraming,
  });
  return { pipeline, router: () => router!, coordinator: () => coordinator! };
}

const serviceDown = () => new ProviderError('[gemini] HTTP 503', true);

describe('Phase 5B.2 failover acceptance', () => {
  it('primary unavailable: the qualified fallback serves every task and the verdict is unchanged', async () => {
    const primary = new FaultyAdapter('gemini', () => serviceDown());
    const fallback = new FaultyAdapter('cloudflare');
    const { pipeline, router, coordinator } = pipelineWith([
      endpoint('gemini', 'm1', primary),
      endpoint('cloudflare', 'fallback-a', fallback),
    ]);
    const result = await pipeline.runInvestigation(CLAIM);

    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(fallback.calls).toBeGreaterThanOrEqual(4);
    // One accounting mechanism: every request any endpoint received was admitted and counted once.
    expect(coordinator().getTelemetry().physicalAttempts).toBe(primary.calls + fallback.calls);
    // Provenance names the endpoint that served each successful call.
    const outcomes = router().getRoutingTelemetry().outcomesByEndpoint;
    expect(outcomes['cloudflare:fallback-a']?.['SUCCESS']).toBe(fallback.calls);
    expect(outcomes['gemini:m1']?.['SUCCESS'] ?? 0).toBe(0);
    expect(
      router()
        .getAttemptRecords()
        .every((r) => r.provenance.promptVersion),
    ).toBe(true);
  });

  it('circuit breaker: after repeated failures the primary is skipped without further attempts', async () => {
    const primary = new FaultyAdapter('gemini', () => serviceDown());
    const fallback = new FaultyAdapter('cloudflare');
    const breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 60_000 });
    const { pipeline } = pipelineWith([
      endpoint('gemini', 'm1', primary, breaker),
      endpoint('cloudflare', 'fallback-a', fallback),
    ]);
    await pipeline.runInvestigation(CLAIM);
    expect(breaker.getState()).toBe('OPEN');
    expect(primary.calls).toBe(3); // the threshold, then never again
    expect(fallback.calls).toBeGreaterThan(primary.calls);
  });

  it('rate limit: Retry-After cools the primary down and the run continues on the fallback', async () => {
    const primary = new FaultyAdapter(
      'gemini',
      () => new ProviderRateLimitError('gemini', 120_000),
    );
    const fallback = new FaultyAdapter('cloudflare');
    const eps = [endpoint('gemini', 'm1', primary), endpoint('cloudflare', 'fallback-a', fallback)];
    const { pipeline } = pipelineWith(eps);
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(eps[0]!.limiter.getCooldownUntil()).toBeGreaterThan(Date.now() + 60_000);
    // The pipeline deadline is shorter than the cooldown, so later calls go straight to the fallback.
    expect(primary.calls).toBeLessThanOrEqual(3);
  });

  it('timeout: a primary that times out is failed over within the same call', async () => {
    const timeout = () => {
      const e = new Error('request timed out after 25000ms');
      e.name = 'TimeoutError';
      return e;
    };
    const primary = new FaultyAdapter('gemini', (_n, prompt) =>
      prompt.includes('forensic evidence comparison') ? timeout() : undefined,
    );
    const fallback = new FaultyAdapter('cloudflare');
    const { pipeline, router } = pipelineWith([
      endpoint('gemini', 'm1', primary),
      endpoint('cloudflare', 'fallback-a', fallback),
    ]);
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(
      router().getRoutingTelemetry().outcomesByEndpoint['gemini:m1']?.['REQUEST_TIMEOUT'],
    ).toBeGreaterThan(0);
  });

  it('malformed output: one counted repair on the same endpoint, then failover, all within budget', async () => {
    const primary = new FaultyAdapter('gemini', (_n, prompt) =>
      prompt.includes('forensic evidence comparison') ? { stance: 'PROBABLY' } : undefined,
    );
    const fallback = new FaultyAdapter('cloudflare');
    const { pipeline, router, coordinator } = pipelineWith([
      endpoint('gemini', 'm1', primary),
      endpoint('cloudflare', 'fallback-a', fallback),
    ]);
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(router().getRoutingTelemetry().repairAttempts).toBeGreaterThan(0);
    expect(coordinator().getTelemetry().physicalAttempts).toBe(primary.calls + fallback.calls);
  });

  it('shared request budget: failover attempts never exceed the investigation budget', async () => {
    const primary = new FaultyAdapter('gemini', () => serviceDown());
    const fallback = new FaultyAdapter('cloudflare', () => serviceDown());
    const { pipeline, coordinator } = pipelineWith(
      [endpoint('gemini', 'm1', primary), endpoint('cloudflare', 'fallback-a', fallback)],
      {
        maxTotalBudget: 7,
        reservedForFraming: 1,
      },
    );
    await pipeline.runInvestigation(CLAIM).catch(() => undefined);
    expect(primary.calls + fallback.calls).toBeLessThanOrEqual(7);
    expect(coordinator().getTelemetry().physicalAttempts).toBe(primary.calls + fallback.calls);
  });

  it('framing capacity: with a tight budget comparisons stop early and framing still gets its request', async () => {
    const primary = new FaultyAdapter('gemini');
    const { pipeline, router } = pipelineWith([endpoint('gemini', 'm1', primary)], {
      maxTotalBudget: 6,
      reservedForFraming: 1,
    });
    const result = await pipeline.runInvestigation(CLAIM);
    const framingAttempts = router()
      .getAttemptRecords()
      .filter((r) => r.provenance.task === 'FRAMING');
    expect(framingAttempts.length).toBe(1);
    expect(result.telemetry?.framing.started).toBe(true);
  });

  it('provider exhaustion: every endpoint down yields a named technical outcome, never a verdict', async () => {
    const a = new FaultyAdapter('gemini', () => serviceDown());
    const b = new FaultyAdapter('cloudflare', () => serviceDown());
    const { pipeline } = pipelineWith([
      endpoint('gemini', 'm1', a),
      endpoint('cloudflare', 'fallback-a', b),
    ]);
    const result = await pipeline.runInvestigation(CLAIM).catch((e: unknown) => e as Error);
    if (result instanceof Error) {
      // The run stopped because every comparison failed: a technical failure, not a verdict.
      expect(result.message).toMatch(/PROVIDERS_EXHAUSTED|provider/i);
    } else {
      expect(result.report.claims.every((c) => c.factualStatus === 'UNVERIFIABLE')).toBe(true);
      expect(result.telemetry?.finalStatus).not.toBe('COMPLETED');
    }
  });

  it('cancellation: an abort stops routing and no endpoint receives a request afterwards', async () => {
    const controller = new AbortController();
    const primary = new FaultyAdapter('gemini', (n) => {
      if (n === 2) controller.abort();
      return undefined;
    });
    const fallback = new FaultyAdapter('cloudflare');
    const { pipeline } = pipelineWith([
      endpoint('gemini', 'm1', primary),
      endpoint('cloudflare', 'fallback-a', fallback),
    ]);
    await pipeline.runInvestigation(CLAIM, { signal: controller.signal }).catch(() => undefined);
    const before = primary.calls + fallback.calls;
    expect(fallback.calls).toBe(0);
    expect(before).toBeLessThanOrEqual(3);
    // Every request that was made carried the investigation's signal.
    expect(primary.signals.every((s) => s !== undefined)).toBe(true);
  });

  it('search failover inside an investigation: the second provider serves and the switch is recorded', async () => {
    const failing = {
      name: 'serper',
      search: async () => {
        throw new SearchProviderError('serper', 'HTTP 500', 500, true);
      },
    };
    const working = new MockSearchProvider({
      defaultResults: [{ title: 't', url: PAGE, snippet: 's' }],
    });
    const search = new SearchRouter({
      endpoints: [
        {
          id: 'serper',
          provider: failing,
          breaker: new CircuitBreaker(),
          isConfigured: () => true,
        },
        {
          id: 'tavily',
          provider: working,
          breaker: new CircuitBreaker(),
          isConfigured: () => true,
        },
      ],
    });
    const { pipeline } = pipelineWith([endpoint('gemini', 'm1', new FaultyAdapter('gemini'))], {
      search,
    });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(result.telemetry?.routing?.search?.failovers).toBeGreaterThan(0);
    expect(working.recordedQueries.length).toBeGreaterThan(0);
  });

  it('a model without a matching qualification is never used, even as the last resort', async () => {
    const primary = new FaultyAdapter('gemini', () => serviceDown());
    const unqualified = new FaultyAdapter('groq');
    const { pipeline } = pipelineWith([
      endpoint('gemini', 'm1', primary),
      endpoint('groq', 'not-qualified', unqualified),
    ]);
    await pipeline.runInvestigation(CLAIM).catch(() => undefined);
    expect(unqualified.calls).toBe(0);
  });
});
