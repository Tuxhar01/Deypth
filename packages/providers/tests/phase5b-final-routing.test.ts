import { describe, expect, it } from 'vitest';
import {
  CircuitBreaker,
  PROMPT_VERSIONS,
  ProviderBudgetCoordinator,
  ProviderQuotaLimiter,
  ProviderRouter,
  QualificationRegistry,
  SearchProviderError,
  SearchRouter,
  createEndpoint,
  type ILLMProvider,
  type ISearchProvider,
  type ISearchProviderResult,
  type SearchRequestOptions,
} from '../src';

/**
 * Phase 5B final. (1) The rolling-window slot reserved for framing also protects framing on a
 * non-Gemini router endpoint that has its own request window. (2) Follow-up searches can start from
 * the alternate search index, and failover still applies.
 */
const FP = 'f'.repeat(64);

function okAdapter(): ILLMProvider & { calls: number } {
  return {
    name: 'groq',
    calls: 0,
    async generateText() {
      return '';
    },
    async generateStructured<T>() {
      this.calls++;
      return { ok: true } as T;
    },
  };
}

describe('Phase 5B final: framing window reservation through the router', () => {
  it('non-framing calls cannot take the reserved slot on a fallback endpoint; framing can', async () => {
    const limiter = new ProviderQuotaLimiter({
      maxRequestsPerWindow: 2,
      rollingWindowMs: 60_000,
      minIntervalMs: 0,
    });
    const coordinator = new ProviderBudgetCoordinator({
      maxConcurrency: 2,
      minIntervalMs: 0,
      reservedFramingWindowSlots: 1,
      sleepFn: async () => {
        throw new Error('no wait expected');
      },
    });
    // The deadline is closer than the window, so a non-framing caller cannot wait for a free slot.
    coordinator.setDeadlineMs(Date.now() + 5_000);
    const registry = new QualificationRegistry();
    for (const [task, promptVersion] of [
      ['COMPARISON', PROMPT_VERSIONS.COMPARISON],
      ['FRAMING', PROMPT_VERSIONS.FRAMING],
    ] as const) {
      registry.add({
        providerId: 'groq',
        modelId: 'q',
        task,
        promptVersion,
        status: 'QUALIFIED',
        datasetVersion: 't',
        evaluatedOn: '2026-12-06',
        stagesPassed: 3,
        behaviorFingerprint: FP,
      });
    }
    const adapter = okAdapter();
    const router = new ProviderRouter({
      coordinator,
      endpoints: [
        createEndpoint({
          providerId: 'groq',
          modelId: 'q',
          adapter,
          tasks: ['COMPARISON', 'FRAMING'],
          limiter,
          breaker: new CircuitBreaker(),
          isConfigured: () => true,
        }),
      ],
      registry,
      contractFingerprint: () => FP,
    });
    const call = (task: 'COMPARISON' | 'FRAMING') =>
      router.generateStructured('p', '{}', {
        task,
        promptVersion: task === 'COMPARISON' ? PROMPT_VERSIONS.COMPARISON : PROMPT_VERSIONS.FRAMING,
      });

    router.setPriority('COMPARISON');
    await call('COMPARISON');
    await expect(call('COMPARISON')).rejects.toThrow();
    expect(adapter.calls).toBe(1);

    router.setPriority('FRAMING');
    await call('FRAMING');
    expect(adapter.calls).toBe(2);
  });
});

class Recording implements ISearchProvider {
  calls = 0;
  constructor(
    readonly name: string,
    private fail = false,
  ) {}
  async search(
    _q: string,
    _n?: number,
    _o?: SearchRequestOptions,
  ): Promise<ISearchProviderResult[]> {
    this.calls++;
    if (this.fail) throw new SearchProviderError(this.name, 'HTTP 503', 503, true);
    return [{ title: this.name, url: `https://${this.name}.example.org/x`, snippet: 's' }];
  }
}

function router(a: Recording, b: Recording) {
  return new SearchRouter({
    endpoints: [a, b].map((p) => ({
      id: p.name,
      provider: p,
      breaker: new CircuitBreaker(),
      isConfigured: () => true,
    })),
  });
}

describe('Phase 5B final: search index diversity for follow-up searches', () => {
  it('a follow-up search starts from the alternate index; an ordinary search does not', async () => {
    const tavily = new Recording('tavily');
    const serper = new Recording('serper');
    const r = router(tavily, serper);
    await r.search('q', 5);
    expect([tavily.calls, serper.calls]).toEqual([1, 0]);
    const res = await r.search('q', 5, { preferAlternateIndex: true });
    expect(res[0]!.title).toBe('serper');
    expect([tavily.calls, serper.calls]).toEqual([1, 1]);
    expect(r.getTelemetry().alternateIndexSearches).toBe(1);
  });

  it('fails over back to the first index when the alternate one fails (deterministic fault)', async () => {
    const tavily = new Recording('tavily');
    const serper = new Recording('serper', true);
    const r = router(tavily, serper);
    const res = await r.search('q', 5, { preferAlternateIndex: true });
    expect(res[0]!.title).toBe('tavily');
    expect(r.getTelemetry().failovers).toBe(1);
  });

  it('never adds a search: one logical search is still at most one attempt per provider', async () => {
    const tavily = new Recording('tavily', true);
    const serper = new Recording('serper', true);
    const r = router(tavily, serper);
    await expect(r.search('q', 5, { preferAlternateIndex: true })).rejects.toThrow();
    expect(tavily.calls + serper.calls).toBe(2);
  });
});
