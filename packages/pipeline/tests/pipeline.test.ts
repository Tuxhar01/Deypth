import { describe, expect, it } from 'vitest';
import type { IDatabaseClient, IDatabaseSession, QueryResult } from '@ghostwriter/db';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';

describe('InvestigationPipeline', () => {
  it('runs end-to-end investigation with verified supporting citation', async () => {
    const statement = 'The Eiffel Tower is located on the Champ de Mars in Paris, France.';
    const sourceUrl = 'https://www.toureiffel.paris/en/the-monument';
    const sourceText = `Architectural Overview
The Eiffel Tower is located on the Champ de Mars in Paris, France.
It was constructed from 1887 to 1889 as the centerpiece of the 1889 World's Fair.
The tower stands 330 metres (1,083 ft) tall.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [
              {
                claimText: 'The Eiffel Tower is located on the Champ de Mars in Paris, France.',
                quoteInInput: 'The Eiffel Tower is located on the Champ de Mars in Paris, France.',
              },
            ],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return {
            queries: ['Eiffel Tower location Champ de Mars Paris'],
          };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'The Eiffel Tower is located on the Champ de Mars in Paris, France.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Source directly confirms the geographic location in Paris.',
          };
        }
        return {};
      },
    });

    const mockSearch = new MockSearchProvider({
      queryMap: {
        eiffel: [
          {
            title: 'Eiffel Tower Overview',
            url: sourceUrl,
            snippet: 'The Eiffel Tower is located on the Champ de Mars in Paris...',
          },
        ],
      },
    });

    const mockFetch = new MockContentFetchProvider({
      urlMap: {
        [sourceUrl]: {
          body: sourceText,
          status: 200,
        },
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: mockSearch,
      fetchProvider: mockFetch,
    });

    const result = await pipeline.runInvestigation(statement);

    // 1. Verify general lifecycle
    expect(result.statement).toBe(statement);
    expect(result.persisted).toBe(false);
    expect(result.persistenceStatus).toBe('TRANSIENT_NON_PERSISTED');
    expect(result.pipelineRun.isCompleted).toBe(true);
    expect(result.pipelineRun.hasFailed).toBe(false);

    // 2. Verify claims
    expect(result.report.claims).toHaveLength(1);
    const claim = result.report.claims[0]!;
    expect(claim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(claim.framingStatus).toBe('ACCURATELY_FRAMED');

    // 3. Verify sources and snapshots
    expect(result.report.sources).toHaveLength(1);
    const source = result.report.sources[0]!;
    expect(source.url).toBe(sourceUrl);
    expect(source.snapshotHashSha256).toMatch(/^[a-f0-9]{64}$/);

    // 4. Verify deterministic verification
    expect(result.report.evidenceSpans).toHaveLength(1);
    const span = result.report.evidenceSpans[0]!;
    expect(span.exactText).toBe(
      'The Eiffel Tower is located on the Champ de Mars in Paris, France.',
    );
    expect(span.startOffset).toBe(23);
    expect(span.endOffset).toBe(89);

    expect(result.report.verifications).toHaveLength(1);
    const verif = result.report.verifications[0]!;
    expect(verif.status).toBe('EXACT_MATCH_VERIFIED');
    expect(verif.matchType).toBe('EXACT');

    // 5. Verify citations
    expect(result.report.citations).toHaveLength(1);
    const citation = result.report.citations[0]!;
    expect(citation.claimId).toBe(claim.id);
    expect(citation.sourceId).toBe(source.id);
    expect(citation.evidenceSpanId).toBe(span.id);
    expect(citation.verificationStatus).toBe('EXACT_MATCH_VERIFIED');

    // 6. Verify report summary
    expect(result.report.hasSufficientEvidence).toBe(true);
    expect(result.report.executiveSummary).toContain('1 confirmed accurate');
  });

  it('rejects hallucinated model quote and refuses to produce a verified citation', async () => {
    const statement = 'The Eiffel Tower was moved to Tokyo in 1985.';
    const sourceUrl = 'https://www.example-history.org/eiffel-tower';
    const sourceText = `Historical Records
The Eiffel Tower has remained permanently in Paris, France since its construction in 1889.
It has never been moved to any other country or city.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Eiffel Tower moved Tokyo'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          // LLM hallucinates a quote that does NOT exist anywhere in sourceText
          return {
            proposedQuote: 'In 1985 the entire Eiffel Tower was transported to Tokyo.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'The source claims it was moved.',
          };
        }
        return {};
      },
    });

    const mockSearch = new MockSearchProvider({
      defaultResults: [
        {
          title: 'Eiffel Tower History',
          url: sourceUrl,
          snippet: 'Permanent structure in Paris...',
        },
      ],
    });

    const mockFetch = new MockContentFetchProvider({
      urlMap: {
        [sourceUrl]: { body: sourceText, status: 200 },
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: mockSearch,
      fetchProvider: mockFetch,
    });

    const result = await pipeline.runInvestigation(statement);

    // Hallucinated quote was rejected at the comparison/matching barrier:
    expect(result.report.evidenceSpans).toHaveLength(0);
    expect(result.report.citations).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);

    // Claim must NOT be certified as accurate based on hallucination
    const claim = result.report.claims[0]!;
    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(result.report.uncertaintyNotes).toBeDefined();
  });

  it('correctly reports contradiction and marks claim FACTUALLY_INACCURATE', async () => {
    const statement = 'The Eiffel Tower was moved to Tokyo in 1985.';
    const sourceUrl = 'https://www.toureiffel.paris/en/the-monument';
    const sourceText = `Historical Records
The Eiffel Tower has remained permanently in Paris, France since its construction in 1889.
It has never been moved to Tokyo or any other city.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Eiffel Tower location history'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'It has never been moved to Tokyo or any other city.',
            stance: 'CONTRADICTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'MUTUALLY_EXCLUSIVE',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            divergenceNotes:
              'The source contradicts the claim, confirming it was never moved to Tokyo.',
          };
        }
        return {};
      },
    });

    const mockSearch = new MockSearchProvider({
      defaultResults: [{ title: 'History', url: sourceUrl, snippet: 'Never moved' }],
    });

    const mockFetch = new MockContentFetchProvider({
      urlMap: {
        [sourceUrl]: { body: sourceText, status: 200 },
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: mockSearch,
      fetchProvider: mockFetch,
    });

    const result = await pipeline.runInvestigation(statement);

    expect(result.report.citations).toHaveLength(1);
    const claim = result.report.claims[0]!;
    expect(claim.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(result.report.executiveSummary).toContain('1 confirmed inaccurate');
  });

  it('handles empty search results with explicit uncertainty notes', async () => {
    const statement = 'Extremely obscure unverifiable statement XYZ-123456789.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        return { queries: ['XYZ-123456789'] };
      },
    });

    const mockSearch = new MockSearchProvider({
      defaultResults: [], // No results returned
    });

    const mockFetch = new MockContentFetchProvider();

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: mockSearch,
      fetchProvider: mockFetch,
    });

    const result = await pipeline.runInvestigation(statement);

    expect(result.report.sources).toHaveLength(0);
    expect(result.report.citations).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);
    expect(result.report.uncertaintyNotes).toContain(
      'No accessible, relevant evidence sources could be discovered',
    );
    expect(result.report.claims[0]?.factualStatus).toBe('UNVERIFIABLE');
  });

  it('persists investigation to mock database client when provided', async () => {
    const statement = 'The Earth orbits the Sun.';
    const sourceUrl = 'https://science.nasa.gov/solar-system';
    const sourceText = 'The Earth orbits the Sun once every 365.25 days.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Earth orbits Sun astronomy'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'The Earth orbits the Sun once every 365.25 days.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Confirms astronomical orbit.',
          };
        }
        return {};
      },
    });

    const mockSearch = new MockSearchProvider({
      defaultResults: [{ title: 'Astronomy', url: sourceUrl, snippet: 'Sun' }],
    });

    const mockFetch = new MockContentFetchProvider({
      urlMap: { [sourceUrl]: { body: sourceText } },
    });

    const executedSql: string[] = [];
    const statefulRecords = new Map<
      string,
      { id: unknown; span_id: unknown; source_id: unknown; status: unknown }
    >();

    const mockDbSession: IDatabaseSession = {
      query: async <R = Record<string, unknown>>(
        sql: string,
        params: unknown[] = [],
      ): Promise<QueryResult<R>> => {
        executedSql.push(sql);

        // Track saved verification records so citation verification query succeeds
        if (sql.includes('INSERT INTO deterministic_verification_records')) {
          const id = params[0];
          const spanId = params[1];
          const sourceId = params[2];
          const status = params[4];
          statefulRecords.set(`verif:${id}`, { id, span_id: spanId, source_id: sourceId, status });
          return { rows: [] as R[], rowCount: 1 };
        }

        if (
          sql.includes(
            'SELECT span_id, source_id, status FROM deterministic_verification_records WHERE id = $1',
          )
        ) {
          const rec = statefulRecords.get(`verif:${params[0]}`);
          return { rows: (rec ? [rec] : []) as R[], rowCount: rec ? 1 : 0 };
        }

        return { rows: [] as R[], rowCount: 1 };
      },
    };

    const mockDbClient: IDatabaseClient = {
      ...mockDbSession,
      transaction: async <T>(fn: (session: IDatabaseSession) => Promise<T>): Promise<T> =>
        fn(mockDbSession),
      close: async () => {},
      isConnected: async () => true,
    };

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: mockSearch,
      fetchProvider: mockFetch,
      dbClient: mockDbClient,
    });

    const result = await pipeline.runInvestigation(statement);

    expect(result.persisted).toBe(true);
    expect(result.persistenceStatus).toBe('PERSISTED');
    expect(executedSql.length).toBeGreaterThan(0);
  });
});
