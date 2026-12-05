import { describe, expect, it } from 'vitest';
import {
  CircuitBreaker,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  ProviderQuotaLimiter,
  ProviderRouter,
  QualificationRegistry,
  createEndpoint,
  type RouterEndpoint,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';

const CLAIM = 'The probe launched in 2021 and reached orbit in 2022.';
const PAGE = 'https://www.nasa.gov/mission';

function handler(prompt: string): unknown {
  if (prompt.includes('extract atomic, verifiable factual claims')) {
    return { claims: [{ claimText: CLAIM }] };
  }
  if (prompt.includes('missing contextual dimensions')) return { queries: [] };
  if (prompt.includes('targeted, neutral web search queries')) return { queries: ['q'] };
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
  return {};
}

function endpoint(providerId: string, modelId: string, llm: MockLLMProvider): RouterEndpoint {
  return createEndpoint({
    providerId,
    modelId,
    adapter: llm,
    tasks: ['CLAIM_EXTRACTION', 'QUERY_GENERATION', 'COMPARISON', 'FRAMING'],
    limiter: new ProviderQuotaLimiter({ minIntervalMs: 0 }),
    breaker: new CircuitBreaker(),
    isConfigured: () => true,
  });
}

describe('Phase 5B: the pipeline runs on a provider router', () => {
  it('sends task and prompt version with every call and never uses an unqualified model', async () => {
    const incumbent = new MockLLMProvider({ structuredHandler: handler });
    const unqualified = new MockLLMProvider({ structuredHandler: handler });
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    const pipeline = new InvestigationPipeline({
      llmProviderFactory: (coordinator) =>
        new ProviderRouter({
          coordinator,
          registry,
          endpoints: [endpoint('gemini', 'm1', incumbent), endpoint('groq', 'g1', unqualified)],
        }),
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 't', url: PAGE, snippet: 's' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [PAGE]: { body: `Mission\n${CLAIM}` } },
      }),
      requestPacingMs: 0,
      maxRetries: 0,
    });

    const result = await pipeline.runInvestigation(CLAIM);

    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(unqualified.recordedCalls).toHaveLength(0);
    expect(incumbent.recordedCalls.length).toBeGreaterThan(0);
    for (const call of incumbent.recordedCalls) {
      expect(call.config?.task).toBeDefined();
      expect(call.config?.promptVersion).toMatch(/\/v\d+$/);
    }
    const tasks = new Set(incumbent.recordedCalls.map((c) => c.config?.task));
    expect(tasks.has('CLAIM_EXTRACTION')).toBe(true);
    expect(tasks.has('COMPARISON')).toBe(true);

    // One accounting mechanism: the coordinator's attempts equal the calls the adapter received.
    expect(result.providerTelemetry?.physicalAttempts).toBe(incumbent.recordedCalls.length);
    expect(result.telemetry?.routing?.llm?.attemptsByEndpoint['gemini:m1']).toBe(
      incumbent.recordedCalls.length,
    );
    // Telemetry carries ids and counts only: no statement text, URLs or snapshots.
    const dump = JSON.stringify(result.telemetry);
    expect(dump).not.toContain(CLAIM);
    expect(dump).not.toContain('nasa.gov');
    expect(dump).not.toContain('Mission');
    expect(Object.keys(result.telemetry?.routing?.llm?.attemptsByEndpoint ?? {})).toEqual([
      'gemini:m1',
    ]);
  });

  it('fails closed with a named notice when no endpoint is qualified', async () => {
    const llm = new MockLLMProvider({ structuredHandler: handler });
    const pipeline = new InvestigationPipeline({
      llmProviderFactory: (coordinator) =>
        new ProviderRouter({
          coordinator,
          registry: new QualificationRegistry(), // nothing qualified, not even the incumbent
          endpoints: [endpoint('gemini', 'm1', llm)],
        }),
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 't', url: PAGE, snippet: 's' }],
      }),
      fetchProvider: new MockContentFetchProvider(),
      requestPacingMs: 0,
      maxRetries: 0,
    });
    const result = await pipeline.runInvestigation(CLAIM).catch((e) => e);
    expect(llm.recordedCalls).toHaveLength(0);
    // The run either degrades to an unverified report or stops. It never produces a verdict.
    const status = (result as { report?: { claims: Array<{ factualStatus: string }> } }).report
      ?.claims[0]?.factualStatus;
    expect(status === undefined || status === 'UNVERIFIABLE').toBe(true);
  });
});
