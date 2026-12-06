import { describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';

interface Page {
  url: string;
  body: string;
  quote: string;
  stance: 'SUPPORTS' | 'CONTRADICTS';
}

function comparison(p: Page) {
  const supports = p.stance === 'SUPPORTS';
  return {
    proposedQuote: p.quote,
    stance: p.stance,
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
    divergenceNotes: 'Direct.',
  };
}

async function run(statement: string, pages: Page[]) {
  const llm = new MockLLMProvider({
    structuredHandler: (prompt: string) => {
      if (prompt.includes('extract atomic, verifiable factual claims'))
        return { claims: [{ claimText: statement }] };
      if (prompt.includes('missing contextual dimensions')) return { queries: [] };
      if (prompt.includes('targeted, neutral web search queries')) return { queries: ['q'] };
      if (prompt.includes('forensic evidence comparison agent')) {
        const p = pages.find((x) => prompt.includes(x.url));
        return p ? comparison(p) : { stance: 'INSUFFICIENT', relevance: 'IRRELEVANT' };
      }
      return {};
    },
  });
  const urlMap = Object.fromEntries(pages.map((p) => [p.url, { body: p.body }]));
  const pipeline = new InvestigationPipeline({
    llmProvider: llm,
    searchProvider: new MockSearchProvider({
      defaultResults: pages.map((p) => ({ title: p.url, url: p.url, snippet: '' })),
    }),
    fetchProvider: new MockContentFetchProvider({ urlMap }),
  });
  const result = await pipeline.runInvestigation(statement);
  const roleOf = (urlPart: string) => {
    const source = result.report.sources.find((s) => s.url.includes(urlPart));
    return result.report.citations
      .filter((c) => c.sourceId === source?.id)
      .map((c) => `${c.stance}:${c.verdictRole}`);
  };
  return { result, roleOf };
}

const BERLIN = 'The Eiffel Tower is located in Berlin, Germany.';

describe('Phase 5B.2 citation roles distinguish what established a verdict from what was excluded', () => {
  it('an established contradiction establishes the verdict; an ineligible blog that agrees with the claim is kept and labelled excluded', async () => {
    const { result, roleOf } = await run(BERLIN, [
      {
        url: 'https://www.toureiffel.paris/en/visit',
        body: 'Visit\nThe Eiffel Tower is located in Paris, France, not in Germany.',
        quote: 'The Eiffel Tower is located in Paris, France, not in Germany.',
        stance: 'CONTRADICTS',
      },
      {
        url: 'https://someblog.example.net/eiffel',
        body: 'Notes\nThe Eiffel Tower is located in Berlin, Germany.',
        quote: 'The Eiffel Tower is located in Berlin, Germany.',
        stance: 'SUPPORTS',
      },
    ]);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(roleOf('toureiffel.paris')).toEqual(['CONTRADICTS:ESTABLISHED_VERDICT']);
    expect(roleOf('someblog')).toEqual(['SUPPORTS:OPPOSED_TO_VERDICT_INELIGIBLE']);
    const blog = result.report.citations.find(
      (c) => c.verdictRole === 'OPPOSED_TO_VERDICT_INELIGIBLE',
    );
    expect(blog?.evidenceClass).toBe('UNVERIFIED');
  });

  it('conflicting eligible evidence is preserved on both sides and neither side is shown as decisive', async () => {
    const statement = 'The bridge was completed in 1932.';
    const { result, roleOf } = await run(statement, [
      {
        url: 'https://www.archives.gov/bridge',
        body: 'Records\nThe bridge was completed in 1932.',
        quote: 'The bridge was completed in 1932.',
        stance: 'SUPPORTS',
      },
      {
        url: 'https://www.usgs.gov/bridge',
        body: 'Survey\nThe bridge was completed in 1934.',
        quote: 'The bridge was completed in 1934.',
        stance: 'CONTRADICTS',
      },
    ]);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
    expect(roleOf('archives.gov')).toEqual(['SUPPORTS:CONFLICTING']);
    expect(roleOf('usgs.gov')).toEqual(['CONTRADICTS:CONFLICTING']);
  });

  it('a single secondary source is eligible but not decisive', async () => {
    const statement = 'The Eiffel Tower is located in Paris, France.';
    const { roleOf } = await run(statement, [
      {
        url: 'https://en.wikipedia.org/wiki/Eiffel_Tower',
        body: 'Eiffel Tower\nThe Eiffel Tower is located in Paris, France, on the Champ de Mars.',
        quote: 'The Eiffel Tower is located in Paris, France',
        stance: 'SUPPORTS',
      },
    ]);
    expect(roleOf('wikipedia.org')).toEqual(['SUPPORTS:ELIGIBLE_NOT_DECISIVE']);
  });

  it('a claim decided by internal numerical reasoning has no source-based verdict role', async () => {
    const statement = 'Company revenue increased from $50 million in 2020 to $30 million in 2022.';
    const { result } = await run(statement, [
      {
        url: 'https://www.sec.gov/filing',
        body: 'Filing\nCompany revenue increased from $50 million in 2020 to $30 million in 2022.',
        quote: 'Company revenue increased from $50 million in 2020 to $30 million in 2022.',
        stance: 'SUPPORTS',
      },
    ]);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(result.report.citations.every((c) => c.verdictRole === 'VERDICT_NOT_FROM_SOURCES')).toBe(
      true,
    );
  });
});
