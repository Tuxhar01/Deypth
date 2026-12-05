import { describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';

describe('Failure Handling and Resilience', () => {
  it('handles LLM rate limits (HTTP 429) during extraction by falling back to raw input claim', async () => {
    const statement = 'The Earth revolves around the Sun.';
    const mockLLM = new MockLLMProvider({
      structuredHandler: () => {
        const error = new Error('429 Too Many Requests: Rate limit exceeded');
        (error as unknown as Record<string, unknown>)['status'] = 429;
        throw error;
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({ defaultResults: [] }),
      fetchProvider: new MockContentFetchProvider(),
    });

    const result = await pipeline.runInvestigation(statement);

    expect(result.pipelineRun.isCompleted).toBe(true);
    expect(result.pipelineRun.hasFailed).toBe(false);
    expect(result.report.claims).toHaveLength(1);
    expect(result.report.claims[0]!.claimText).toBe(statement);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
    expect(result.report.hasSufficientEvidence).toBe(false);
  });

  it('handles search provider rate limit (HTTP 429) without crashing pipeline', async () => {
    const statement = 'Water boils at 100 degrees Celsius at standard atmospheric pressure.';
    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        return { queries: ['water boiling point'] };
      },
    });

    const failingSearch = new MockSearchProvider();
    failingSearch.search = async () => {
      const err = new Error('Search API 429: Rate limit exceeded');
      (err as unknown as Record<string, unknown>)['status'] = 429;
      throw err;
    };

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: failingSearch,
      fetchProvider: new MockContentFetchProvider(),
    });

    const result = await pipeline.runInvestigation(statement);

    expect(result.pipelineRun.isCompleted).toBe(true);
    expect(result.pipelineRun.hasFailed).toBe(false);
    expect(result.report.sources).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);
    expect(result.report.uncertaintyNotes).toContain('No accessible, relevant evidence sources');
  });

  it('handles malformed JSON from model gracefully without crashing', async () => {
    const statement = 'Mount Everest is the highest mountain on Earth.';
    const mockLLM = new MockLLMProvider({
      textHandler: () => 'NOT_VALID_JSON{invalid: true',
      structuredHandler: () => {
        throw new SyntaxError('Unexpected token N in JSON at position 0');
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({ defaultResults: [] }),
      fetchProvider: new MockContentFetchProvider(),
    });

    const result = await pipeline.runInvestigation(statement);

    expect(result.pipelineRun.isCompleted).toBe(true);
    expect(result.report.claims).toHaveLength(1);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
  });

  it('handles blocked pages (HTTP 403/404/500) and proceeds with remaining valid candidates', async () => {
    const statement = 'Photosynthesis converts carbon dioxide into glucose.';
    const blockedUrl = 'https://paywalled-site.com/biology';
    const validUrl = 'https://www.nature.com/articles/photosynthesis';
    const validText = 'Photosynthesis converts carbon dioxide and water into glucose and oxygen.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['photosynthesis glucose carbon dioxide'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              'Photosynthesis converts carbon dioxide and water into glucose and oxygen.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'Wikipedia verifies the chemical conversion.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'Paywalled Site', url: blockedUrl, snippet: 'Blocked' },
          { title: 'Wikipedia Photosynthesis', url: validUrl, snippet: 'Photosynthesis' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: {
          [blockedUrl]: new Error('403 Forbidden: Access denied'),
          [validUrl]: { body: validText, status: 200 },
        },
      }),
    });

    const result = await pipeline.runInvestigation(statement);

    // Blocked URL failed, but valid URL succeeded
    expect(result.pipelineRun.isCompleted).toBe(true);
    expect(result.report.sources).toHaveLength(1);
    expect(result.report.sources[0]!.url).toBe(validUrl);
    expect(result.report.citations).toHaveLength(1);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
  });

  it('handles DNS resolution failures gracefully without crashing remaining candidates', async () => {
    const statement = 'The speed of light in vacuum is approximately 299,792 km/s.';
    const deadDnsUrl = 'https://this-domain-does-not-exist-at-all-xyz987.com/physics';
    const goodUrl = 'https://nature.com/articles/speed-of-light';
    const goodText =
      'The speed of light in vacuum is precisely 299,792,458 metres per second (approx 299,792 km/s).';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['speed of light vacuum'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              'The speed of light in vacuum is precisely 299,792,458 metres per second (approx 299,792 km/s).',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'Nature confirms vacuum speed of light.',
          };
        }
        return {};
      },
    });

    const mockFetch = new MockContentFetchProvider({
      urlMap: {
        [deadDnsUrl]: new Error(
          'getaddrinfo ENOTFOUND this-domain-does-not-exist-at-all-xyz987.com',
        ),
        [goodUrl]: { body: goodText, status: 200 },
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'Dead Domain', url: deadDnsUrl, snippet: 'Dead' },
          { title: 'Nature Physics', url: goodUrl, snippet: 'Speed of light' },
        ],
      }),
      fetchProvider: mockFetch,
    });

    const result = await pipeline.runInvestigation(statement);

    expect(result.pipelineRun.isCompleted).toBe(true);
    expect(result.report.sources).toHaveLength(1);
    expect(result.report.sources[0]!.url).toBe(goodUrl);
    expect(result.report.citations).toHaveLength(1);
  });

  it('handles zero search results with explicit uncertainty notes', async () => {
    const statement = 'A secret undiscovered element exists on asteroid 9999.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        return { queries: ['secret undiscovered element asteroid 9999'] };
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({ defaultResults: [] }),
      fetchProvider: new MockContentFetchProvider(),
    });

    const result = await pipeline.runInvestigation(statement);

    expect(result.pipelineRun.isCompleted).toBe(true);
    expect(result.report.sources).toHaveLength(0);
    expect(result.report.citations).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);
    expect(result.report.uncertaintyNotes).toContain('No accessible, relevant evidence sources');
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
  });

  it('handles zero verified quotations with honest unverified report', async () => {
    const statement = 'Napoleon Bonaparte was an avid chess grandmaster.';
    const sourceUrl = 'https://reuters.com/history/napoleon';
    const sourceText = 'Napoleon was known to play chess casually, but was not a grandmaster.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Napoleon chess grandmaster'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          // Model hallucinates a quote that is NOT in the text
          return {
            proposedQuote: 'Napoleon won the world chess championship multiple times in Paris.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            quoteSupportsVerdict: true,
            divergenceNotes: 'Hallucinated quotation.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Napoleon', url: sourceUrl, snippet: 'Napoleon chess' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);

    // Citations must be 0 because hallucinated quote was rejected
    expect(result.report.citations).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
    expect(result.report.uncertaintyNotes).toContain(
      'Retrieved sources did not contain exact verifiable quotations',
    );
  });
});
