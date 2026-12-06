import { describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  ProviderBudgetCoordinator,
  type ISearchProviderResult,
} from '@ghostwriter/providers';
import { InvestigationPipeline, type InvestigationExecutionResult } from '../src';

interface Page {
  url: string;
  body: string;
  quote: string;
  stance: 'SUPPORTS' | 'CONTRADICTS';
}

function comparison(page: Page): Record<string, unknown> {
  const supports = page.stance === 'SUPPORTS';
  return {
    proposedQuote: page.quote,
    stance: page.stance,
    relevance: 'DIRECTLY_RELEVANT',
    entityAlignment: 'EXACT_MATCH',
    predicateRelation: supports ? 'EQUIVALENT' : 'MUTUALLY_EXCLUSIVE',
    temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
    modality: 'FACTUAL_HISTORICAL',
    evidenceEntailmentRelation: supports ? 'AFFIRMS_PROPOSITION' : 'REFUTES_PROPOSITION',
    contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
    quantityScope: 'NOT_APPLICABLE',
    quoteSubstantiatesStance: true,
    hasMaterialOmission: false,
    framingCategory: 'ACCURATELY_FRAMED',
    divergenceNotes: 'Direct statement in the source.',
  };
}

const CLAIM = 'The Eiffel Tower is located in Paris, France.';
const WIKI: Page = {
  url: 'https://en.wikipedia.org/wiki/Eiffel_Tower',
  body: 'Eiffel Tower\nThe Eiffel Tower is located in Paris, France, on the Champ de Mars.',
  quote: 'The Eiffel Tower is located in Paris, France',
  stance: 'SUPPORTS',
};
const BRITANNICA: Page = {
  url: 'https://www.britannica.com/topic/Eiffel-Tower-Paris-landmark',
  body: 'Encyclopedia entry\nBuilt for the 1889 fair, the Eiffel Tower is located in Paris, France today.',
  quote: 'the Eiffel Tower is located in Paris, France',
  stance: 'SUPPORTS',
};

function build(params: {
  claims?: string[];
  pages: Page[];
  search: (query: string) => ISearchProviderResult[];
  failFetch?: string[];
  maxCandidatesPerClaim?: number;
  coordinator?: ProviderBudgetCoordinator;
}) {
  const claims = params.claims ?? [CLAIM];
  const llm = new MockLLMProvider({
    structuredHandler: (prompt: string) => {
      if (prompt.includes('extract atomic, verifiable factual claims')) {
        return { claims: claims.map((claimText) => ({ claimText })) };
      }
      // No contextual queries: this suite isolates per-claim retrieval.
      if (prompt.includes('missing contextual dimensions')) return { queries: [] };
      if (prompt.includes('targeted, neutral web search queries')) return { queries: ['q'] };
      if (prompt.includes('forensic evidence comparison agent')) {
        const page = params.pages.find((p) => prompt.includes(p.url));
        return page ? comparison(page) : { stance: 'INSUFFICIENT', relevance: 'IRRELEVANT' };
      }
      return {};
    },
  });
  const search = new MockSearchProvider({ searchHandler: (q) => params.search(q) });
  const urlMap: Record<string, { body: string } | Error> = {};
  for (const p of params.pages) urlMap[p.url] = { body: p.body };
  for (const u of params.failFetch ?? []) urlMap[u] = new Error('connection reset');
  const fetch = new MockContentFetchProvider({ urlMap });
  const pipeline = new InvestigationPipeline({
    llmProvider: llm,
    searchProvider: search,
    fetchProvider: fetch,
    maxCandidatesPerClaim: params.maxCandidatesPerClaim,
    budgetCoordinator: params.coordinator,
  });
  return { pipeline, llm, search, fetch };
}

const asResults = (pages: Page[]): ISearchProviderResult[] =>
  pages.map((p) => ({ title: p.url, url: p.url, snippet: 's' }));
const reasonCodes = (r: InvestigationExecutionResult, i = 0) =>
  (r.report.claims[i]?.uncertaintyReasons ?? []).map((x) => x.code);

describe('Phase 5B: bounded corroboration-seeking retrieval', () => {
  it('finds a second verified secondary source and the claim is then supported', async () => {
    const { pipeline, search } = build({
      pages: [WIKI, BRITANNICA],
      search: (q) => asResults(q.includes('-site:') ? [BRITANNICA] : [WIKI]),
    });
    const result = await pipeline.runInvestigation(CLAIM);

    const corroborationQueries = search.recordedQueries.filter((q) => q.query.includes('-site:'));
    expect(corroborationQueries).toHaveLength(1);
    expect(corroborationQueries[0]!.query).toContain('-site:wikipedia.org');
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(result.report.evidenceCoverage?.retrieval?.corroborationSearchesRun).toBe(1);
    expect(result.report.evidenceCoverage?.retrieval?.corroborationSourcesFetched).toBe(1);
  });

  it('Phase 5B.2: for a contradicted claim the corroboration query describes what the source asserts, and a second source decides', async () => {
    const FALSE_CLAIM = 'The Eiffel Tower is located in Berlin, Germany.';
    const wiki: Page = {
      url: 'https://en.wikipedia.org/wiki/Eiffel_Tower',
      body: 'Eiffel Tower\nThe Eiffel Tower (French: Tour Eiffel) is a lattice tower on the Champ de Mars in Paris, France.',
      quote:
        'The Eiffel Tower (French: Tour Eiffel) is a lattice tower on the Champ de Mars in Paris, France.',
      stance: 'CONTRADICTS',
    };
    const brit: Page = {
      url: 'https://www.britannica.com/topic/Eiffel-Tower-Paris-landmark',
      body: 'Encyclopedia entry\nThe Eiffel Tower stands on the Champ de Mars in Paris, France.',
      quote: 'The Eiffel Tower stands on the Champ de Mars in Paris, France.',
      stance: 'CONTRADICTS',
    };
    const { pipeline, search } = build({
      claims: [FALSE_CLAIM],
      pages: [wiki, brit],
      // The second source is only found by a query about the asserted fact, not the claim wording.
      search: (q) =>
        asResults(q.includes('-site:') ? (q.includes('Champ de Mars') ? [brit] : []) : [wiki]),
    });
    const result = await pipeline.runInvestigation(FALSE_CLAIM);
    const q = search.recordedQueries.find((r) => r.query.includes('-site:'))!.query;
    expect(q).toContain('lattice tower on the Champ de Mars in Paris');
    expect(q).not.toContain('Berlin');
    expect(q).not.toContain('(');
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_INACCURATE');
  });

  it('Phase 5B final: corroboration searches ask for the alternate index; first-round searches do not', async () => {
    const { pipeline, search } = build({ pages: [WIKI], search: () => asResults([WIKI]) });
    await pipeline.runInvestigation(CLAIM);
    const followUps = search.recordedQueries.filter((r) => r.options?.preferAlternateIndex);
    const corroboration = search.recordedQueries.filter((r) => r.query.includes('-site:'));
    expect(corroboration.length).toBeGreaterThan(0);
    expect(corroboration.every((r) => r.options?.preferAlternateIndex === true)).toBe(true);
    expect(followUps.length).toBeGreaterThanOrEqual(corroboration.length);
    const firstRound = search.recordedQueries.filter(
      (r) => !r.query.includes('-site:') && !r.query.endsWith('official records'),
    );
    expect(firstRound.every((r) => !r.options?.preferAlternateIndex)).toBe(true);
  });

  it('reports CORROBORATION_NOT_FOUND on the claim when no second source exists, without a verdict', async () => {
    const { pipeline } = build({ pages: [WIKI], search: () => asResults([WIKI]) });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
    expect(reasonCodes(result)).toContain('UNCORROBORATED_SECONDARY_SOURCE');
    expect(reasonCodes(result)).toContain('CORROBORATION_NOT_FOUND');
    expect(result.report.evidenceCoverage?.retrieval?.corroborationNotFound).toBe(1);
  });

  it('does not accept a second result from the same registered domain', async () => {
    const sameDomain: Page = {
      ...BRITANNICA,
      url: 'https://fr.wikipedia.org/wiki/Tour_Eiffel',
    };
    const { pipeline } = build({
      pages: [WIKI, sameDomain],
      search: (q) => asResults(q.includes('-site:') ? [sameDomain] : [WIKI]),
    });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
    expect(reasonCodes(result)).toContain('CORROBORATION_NOT_FOUND');
  });

  it('never counts an unknown or social host as a second source', async () => {
    const blog: Page = { ...BRITANNICA, url: 'https://someblog.example.net/eiffel' };
    const { pipeline, fetch } = build({
      pages: [WIKI, blog],
      search: (q) => asResults(q.includes('-site:') ? [blog] : [WIKI]),
    });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(fetch.recordedFetches.map((f) => f.url)).not.toContain(blog.url);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
  });

  it('is bounded to two corroboration searches per investigation', async () => {
    const claims = [
      'The Eiffel Tower is located in Paris, France.',
      'The Eiffel Tower was built for the 1889 fair.',
      'The Eiffel Tower stands on the Champ de Mars.',
    ];
    const { pipeline, search } = build({
      claims,
      pages: [WIKI],
      search: () => asResults([WIKI]),
    });
    const result = await pipeline.runInvestigation(claims.join(' '));
    const n = search.recordedQueries.filter((q) => q.query.includes('-site:')).length;
    expect(n).toBeLessThanOrEqual(2);
    expect(result.report.evidenceCoverage?.retrieval?.corroborationSearchesRun).toBeLessThanOrEqual(
      2,
    );
  });

  it('is skipped, and said so on the claim, when the request budget is protected for framing', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 9,
      protectedComparisonBudget: 0,
      reservedForFraming: 8,
      minIntervalMs: 0,
      maxRetries: 0,
    });
    const { pipeline, search } = build({
      pages: [WIKI, BRITANNICA],
      search: (q) => asResults(q.includes('-site:') ? [BRITANNICA] : [WIKI]),
      coordinator,
    });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(search.recordedQueries.some((q) => q.query.includes('-site:'))).toBe(false);
    expect(result.report.claims[0]!.factualStatus).not.toBe('FACTUALLY_ACCURATE');
  });

  it('does not search again for a claim an established source already decides', async () => {
    const gov: Page = {
      url: 'https://www.paris.fr/x'.replace('paris.fr', 'toureiffel.paris'),
      body: 'Official page\nThe Eiffel Tower is located in Paris, France, on the Champ de Mars.',
      quote: 'The Eiffel Tower is located in Paris, France',
      stance: 'SUPPORTS',
    };
    const { pipeline, search } = build({ pages: [gov], search: () => asResults([gov]) });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(search.recordedQueries.some((q) => q.query.includes('-site:'))).toBe(false);
  });
});

describe('Phase 5B: recovery when a promising authoritative fetch fails', () => {
  const FAILING = 'https://www.nasa.gov/mission-a';
  const BACKUP: Page = {
    url: 'https://www.nasa.gov/mission-b',
    body: 'Mission\nThe probe launched in 2021 and reached orbit in 2022.',
    quote: 'The probe launched in 2021 and reached orbit in 2022.',
    stance: 'SUPPORTS',
  };
  const PROBE = 'The probe launched in 2021 and reached orbit in 2022.';

  it('fetches a reserve authoritative candidate instead and records it in coverage', async () => {
    const { pipeline, fetch } = build({
      claims: [PROBE],
      pages: [BACKUP],
      failFetch: [FAILING],
      maxCandidatesPerClaim: 1,
      search: () => [
        { title: 'a', url: FAILING, snippet: '' },
        { title: 'b', url: BACKUP.url, snippet: '' },
      ],
    });
    const result = await pipeline.runInvestigation(PROBE);
    const fetched = fetch.recordedFetches.map((f) => f.url);
    expect(fetched).toContain(FAILING);
    expect(fetched).toContain(BACKUP.url);
    const retrieval = result.report.evidenceCoverage?.retrieval;
    expect(retrieval?.recoveryFetchesAttempted).toBe(1);
    expect(retrieval?.recoveryFetchesSucceeded).toBe(1);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    // The original failure is still reported, so coverage is not presented as complete.
    expect(result.report.evidenceCoverage?.isComplete).toBe(false);
  });

  it('does not recover when nothing failed', async () => {
    const { pipeline } = build({
      claims: [PROBE],
      pages: [BACKUP],
      maxCandidatesPerClaim: 1,
      search: () => [{ title: 'b', url: BACKUP.url, snippet: '' }],
    });
    const result = await pipeline.runInvestigation(PROBE);
    expect(result.report.evidenceCoverage?.retrieval?.recoveryFetchesAttempted).toBe(0);
  });
});
