import { describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  ProviderBudgetCoordinator,
  type ISearchProviderResult,
} from '@ghostwriter/providers';
import type { DiscoveredSourceCandidate } from '@ghostwriter/core';
import { InvestigationPipeline } from '../src';
import { framingNeedsNoModelCall } from '../src/deterministic-framing';
import { isOfficialGovernmentHost } from '../src/policy/official-sources';
import {
  buildCorroborationQuery,
  corroborationQueryBase,
  scheduleCandidates,
} from '../src/retrieval-scheduling';
import { classifyUrlTrustTier } from '../src/stages/source-quality-analysis';
import { SourceDiscoveryStage } from '../src/stages/source-discovery';
import { normalizeLinkTarget as normalizeLinkTargetForTests } from '../src/policy/evidence-policy';

const tier = (url: string) => classifyUrlTrustTier(url).trustTier;

describe('Phase 5B: official-source recognition', () => {
  it.each([
    'https://api.parliament.uk/historic-hansard/x',
    'https://hansard.parliament.uk/Commons/2020',
    'https://www.ons.gov.uk/census',
    'https://data.gov.in/resource/abc',
    'https://censusindia.gov.in/2011',
    'https://www.nasa.gov/mission',
    'https://www.bundesregierung.europa.eu/x',
    'https://www.abs.gov.au/stats',
    'https://www.who.int/news',
    'https://data.worldbank.org/indicator',
  ])('recognises %s as official', (url) => {
    expect(tier(url)).toBe('PRIMARY_OFFICIAL');
  });

  it.each([
    'https://gov.evil.com/page',
    'https://evil-gov.com/page',
    'https://nasa.gov.attacker.net/page',
    'https://government-services.org/page',
    'https://gov.uk.evil.com/page',
    'https://notgov.uk/page',
    'https://parliament.uk.example.org/x',
    'https://census-data.gov.evil.io/x',
    'https://myministry.com/gov',
  ])('does not treat the lookalike %s as official', (url) => {
    expect(tier(url)).not.toBe('PRIMARY_OFFICIAL');
    expect(isOfficialGovernmentHost(new URL(url).hostname)).toBe(false);
  });

  it('handles trailing dots, case and malformed hosts without granting authority', () => {
    expect(isOfficialGovernmentHost('WWW.NASA.GOV.')).toBe(true);
    expect(isOfficialGovernmentHost('')).toBe(false);
    expect(isOfficialGovernmentHost('..gov')).toBe(false);
    expect(isOfficialGovernmentHost('gov/evil')).toBe(false);
  });
});

describe('Phase 5B: URL identity keeps case-sensitive paths', () => {
  it('normalizes only the host when comparing link targets', () => {
    expect(normalizeLinkTargetForTests('https://Example.com/Wiki/Abc')).not.toBe(
      normalizeLinkTargetForTests('https://example.com/wiki/abc'),
    );
    expect(normalizeLinkTargetForTests('https://EXAMPLE.com/Wiki/Abc')).toBe(
      normalizeLinkTargetForTests('https://example.com/Wiki/Abc'),
    );
  });

  it('discovery keeps two URLs that differ only in path case', async () => {
    const results: ISearchProviderResult[] = [
      { title: 'a', url: 'https://records.example.org/Doc/ABC', snippet: '' },
      { title: 'b', url: 'https://records.example.org/doc/abc', snippet: '' },
    ];
    const stage = new SourceDiscoveryStage(
      new MockLLMProvider({ structuredHandler: () => ({ queries: [] }) }),
      new MockSearchProvider({ defaultResults: results }),
    );
    const claimId = crypto.randomUUID();
    const out = await stage.executeStage({
      claimIds: [claimId],
      claims: [
        { id: claimId, documentId: crypto.randomUUID(), claimText: 'Records exist.' } as never,
      ],
      maxCandidatesPerClaim: 5,
    });
    const urls = out.candidates.map((c) => c.candidateUrl);
    expect(urls).toContain('https://records.example.org/Doc/ABC');
    expect(urls).toContain('https://records.example.org/doc/abc');
  });
});

describe('Phase 5B: authority-aware candidate scheduling', () => {
  const cand = (url: string): DiscoveredSourceCandidate => ({
    id: crypto.randomUUID(),
    claimId: crypto.randomUUID(),
    queryUsed: 'q',
    candidateUrl: url,
    searchEngineRank: 1,
    snippet: '',
    discoveredAt: new Date().toISOString(),
    origin: 'EXTERNAL_UNTRUSTED',
  });

  it('puts established hosts first, social hosts last, and keeps the rest as reserve', () => {
    const pool = [
      cand('https://twitter.com/x/status/1'),
      cand('https://blog.example.net/post'),
      cand('https://en.wikipedia.org/wiki/A'),
      cand('https://www.nasa.gov/a'),
      cand('https://www.nasa.gov/b'),
      cand('https://www.nasa.gov/c'),
    ];
    const { selected, reserve } = scheduleCandidates(pool, 3);
    expect(selected.map((c) => c.candidateUrl)).toEqual([
      'https://www.nasa.gov/a',
      'https://www.nasa.gov/b',
      'https://en.wikipedia.org/wiki/A',
    ]);
    // The third nasa.gov page exceeded the per-domain cap and is a reserve, ahead of unknown hosts.
    expect(reserve[0]!.candidateUrl).toBe('https://www.nasa.gov/c');
    expect(reserve.map((c) => c.candidateUrl)).not.toContain('https://twitter.com/x/status/1');
  });

  it('never leaves schedule slots empty because of the domain cap', () => {
    const pool = ['a', 'b', 'c', 'd'].map((x) => cand(`https://same.example.org/${x}`));
    expect(scheduleCandidates(pool, 4).selected).toHaveLength(4);
  });

  it('builds a corroboration query that excludes known domains and strips quotes', () => {
    const q = buildCorroborationQuery('The "Eiffel" Tower is in Paris', [
      'wikipedia.org',
      'wikipedia.org',
      'bad domain!',
    ]);
    expect(q).toBe('The Eiffel Tower is in Paris -site:wikipedia.org');
  });

  it('Phase 5B.2: corroboration query base follows the fact the deciding source asserts', () => {
    const claim = 'The Eiffel Tower is located in Berlin, Germany.';
    const quote =
      'The Eiffel Tower ( / ˈaɪfəl / ; French : Tour Eiffel [tuʁ ɛfɛl] ) is a lattice tower on the Champ de Mars in Paris.';
    // Supporting source: the claim states the fact.
    expect(corroborationQueryBase(claim, { stance: 'SUPPORTS', quote })).toBe(claim);
    expect(corroborationQueryBase(claim)).toBe(claim);
    // Contradicting source: its quotation, without bracketed asides.
    expect(corroborationQueryBase(claim, { stance: 'CONTRADICTS', quote })).toBe(
      'The Eiffel Tower is a lattice tower on the Champ de Mars in Paris.',
    );
    // Too short to search: fall back to the claim.
    expect(corroborationQueryBase(claim, { stance: 'CONTRADICTS', quote: 'Paris.' })).toBe(claim);
  });
});

describe('Phase 5B: framing reservation release is limited to deterministic analysis', () => {
  it('detects an internal numerical contradiction', () => {
    expect(
      framingNeedsNoModelCall(
        'Company revenue increased from $50 million in 2020 to $30 million in 2022.',
        [],
      ),
    ).toBe(true);
    expect(framingNeedsNoModelCall('The Eiffel Tower is in Paris.', ['It is 330 m tall.'])).toBe(
      false,
    );
  });

  it('releases the coordinator reservation for a contradictory statement and not otherwise', async () => {
    const statement = 'Company revenue increased from $50 million in 2020 to $30 million in 2022.';
    const run = async (text: string) => {
      const coordinator = new ProviderBudgetCoordinator({
        maxTotalBudget: 30,
        reservedForFraming: 3,
        minIntervalMs: 0,
        maxRetries: 0,
      });
      const llm = new MockLLMProvider({
        structuredHandler: (prompt: string) => {
          if (prompt.includes('extract atomic, verifiable factual claims')) {
            return { claims: [{ claimText: text }] };
          }
          if (prompt.includes('targeted, neutral web search queries')) return { queries: ['q'] };
          return {};
        },
      });
      const pipeline = new InvestigationPipeline({
        llmProvider: llm,
        budgetCoordinator: coordinator,
        searchProvider: new MockSearchProvider(),
        fetchProvider: new MockContentFetchProvider(),
      });
      const result = await pipeline.runInvestigation(text);
      return { coordinator, result, llm };
    };

    const contradictory = await run(statement);
    expect(contradictory.coordinator.areFramingReservationsReleased).toBe(true);
    expect(contradictory.result.telemetry?.framing.reservationsReleased).toBe(true);
    expect(
      contradictory.llm.recordedCalls.some((c) =>
        c.prompt.includes('epistemological framing analyst'),
      ),
    ).toBe(false);

    const ordinary = await run('The Eiffel Tower is located in Paris, France.');
    expect(ordinary.coordinator.areFramingReservationsReleased).toBe(false);
  });
});

describe('Phase 5B: search requests are clamped to the stage window', () => {
  it('passes a timeout no larger than the time left in the discovery window', async () => {
    const search = new MockSearchProvider({ defaultResults: [] });
    const stage = new SourceDiscoveryStage(
      new MockLLMProvider({ structuredHandler: () => ({ queries: ['q'] }) }),
      search,
    );
    const claimId = crypto.randomUUID();
    await stage.executeStage(
      {
        claimIds: [claimId],
        claims: [{ id: claimId, documentId: crypto.randomUUID(), claimText: 'A claim.' } as never],
        maxCandidatesPerClaim: 3,
      },
      { deadlineEpochMs: Date.now() + 4000 },
    );
    expect(search.recordedQueries.length).toBeGreaterThan(0);
    for (const q of search.recordedQueries) {
      expect(q.options?.timeoutMs).toBeLessThanOrEqual(4000);
      expect(q.options?.timeoutMs).toBeGreaterThanOrEqual(1000);
    }
  });
});

describe('Phase 5B: deterministically resolved claims', () => {
  it('skips atomic comparisons for a numerically contradictory claim and keeps the verdict', async () => {
    const text = 'Company revenue increased from $50 million in 2020 to $30 million in 2022.';
    const llm = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: text }] };
        }
        if (prompt.includes('missing contextual dimensions')) return { queries: [] };
        if (prompt.includes('targeted, neutral web search queries')) return { queries: ['q'] };
        return {};
      },
    });
    const pipeline = new InvestigationPipeline({
      llmProvider: llm,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 't', url: 'https://www.sec.gov/filing', snippet: 's' }],
      }),
      fetchProvider: new MockContentFetchProvider(),
    });
    const result = await pipeline.runInvestigation(text);
    expect(
      llm.recordedCalls.filter((c) => c.prompt.includes('forensic evidence comparison agent')),
    ).toHaveLength(0);
    expect(result.comparisonMetrics?.deterministicallyResolvedClaims).toBe(1);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_INACCURATE');
  });
});
