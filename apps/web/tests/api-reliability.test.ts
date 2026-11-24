import { beforeEach, describe, expect, it } from 'vitest';
import { InvestigationPipeline } from '@ghostwriter/pipeline';
import {
  GeminiLLMProvider,
  GeminiProviderError,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import {
  InvestigationResponseSchema,
  type InvestigationErrorResponse,
  type InvestigationResponse,
} from '../src/lib/api-types';
import {
  executeInvestigationRequest,
  resetConcurrencyForTesting,
} from '../src/lib/investigation-service';

describe('Step 6A.1: Investigation API Reliability & Fault Isolation Suite', () => {
  beforeEach(() => {
    resetConcurrencyForTesting();
    delete process.env['INVESTIGATION_DEADLINE_MS'];
  });

  const validStatement = 'The James Webb Space Telescope launched on December 25, 2021.';
  const source1Url = 'https://science.nasa.gov/mission/webb/';
  const source1Snapshot = `NASA Spacecraft Details\nWebb launched on Dec. 25th 2021.\nIt is an international program led by NASA.`;

  const source2Url = 'https://science.nasa.gov/mission/webb/launch/';
  const source2Snapshot = `NASA Launch Coverage\nThe James Webb Space Telescope was launched on December 25, 2021.`;

  function createBaseLLM(
    overrides: {
      comparisonHandler?: (sourceUrl: string) => Record<string, unknown>;
    } = {},
  ) {
    return new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: validStatement, quoteInInput: validStatement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['James Webb launch date'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          if (overrides.comparisonHandler) {
            const urlMatch = prompt.match(/Source: [^(\n]+ \((https:\/\/[^)]+)\)/);
            const sourceUrl = urlMatch ? urlMatch[1]! : '';
            return overrides.comparisonHandler(sourceUrl);
          }
          return {
            proposedQuote: 'The James Webb Space Telescope was launched on December 25, 2021.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'The source explicitly confirms the launch date.',
          };
        }
        return {};
      },
    });
  }

  // 1. Source contains exact matching quotation -> COMPLETED, 1+ verified citation
  it('1. Source contains exact matching quotation -> returns HTTP 200 COMPLETED with 1+ verified citation', async () => {
    const pipeline = new InvestigationPipeline({
      llmProvider: createBaseLLM(),
      searchProvider: new MockSearchProvider({
        searchHandler: async () => [{ title: 'Launch', url: source2Url, snippet: 'Launched' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [source2Url]: { body: source2Snapshot } },
      }),
    });

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: validStatement }),
      'application/json',
      'test-rel-1',
      { pipeline },
    );

    expect(res.status).toBe(200);
    const body = res.body as InvestigationResponse;
    expect(body.status).toBe('COMPLETED');
    expect(body.hasSufficientEvidence).toBe(true);
    expect(body.citations.length).toBeGreaterThanOrEqual(1);
    expect(body.citations[0]?.verificationStatus).toBe('EXACT_MATCH_VERIFIED');
    expect(body.citations[0]?.quotation).toBe(
      'The James Webb Space Telescope was launched on December 25, 2021.',
    );
  });

  // 2. Source does not contain proposed quotation -> rejected from citations
  it('2. Model hallucinates quote not in source -> rejected from citations, returns INSUFFICIENT_EVIDENCE', async () => {
    const pipeline = new InvestigationPipeline({
      llmProvider: createBaseLLM({
        comparisonHandler: () => ({
          proposedQuote: 'This hallucinated text does not exist anywhere in the snapshot at all.',
          stance: 'SUPPORTS',
          relevance: 'DIRECTLY_RELEVANT',
          quoteSupportsVerdict: true,
          divergenceNotes: 'Model proposed non-existent quotation.',
        }),
      }),
      searchProvider: new MockSearchProvider({
        searchHandler: async () => [{ title: 'Launch', url: source1Url, snippet: 'Launched' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [source1Url]: { body: source1Snapshot } },
      }),
    });

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: validStatement }),
      'application/json',
      'test-rel-2',
      { pipeline },
    );

    expect(res.status).toBe(200);
    const body = res.body as InvestigationResponse;
    expect(body.status).toBe('INSUFFICIENT_EVIDENCE');
    expect(body.citations).toHaveLength(0);
    expect(body.hasSufficientEvidence).toBe(false);
  });

  // 3. Gemini comparison returns HTTP 503 -> handled gracefully with retry
  it('3. Gemini comparison returns HTTP 503 on first try -> retries and recovers successfully', async () => {
    let callCount = 0;
    const fakeFetch: typeof fetch = async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            error: {
              code: 503,
              message:
                'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.',
              status: 'UNAVAILABLE',
            },
          }),
          { status: 503, statusText: 'Service Unavailable' },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ claims: [{ claimText: 'ok' }] }) }],
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const gemini = new GeminiLLMProvider({
      apiKey: 'test-key',
      fetchFn: fakeFetch,
      defaultTimeoutMs: 5000,
    });

    const result = await gemini.generateStructured<{ claims: unknown[] }>(
      'Test prompt',
      '{ claims: [] }',
    );
    expect(result.claims).toBeDefined();
    expect(callCount).toBe(2); // First failed 503, second succeeded on retry
  });

  // 4. Gemini comparison timeout -> recorded as technical comparison failure
  it('4. Gemini comparison timeout -> recorded as technical comparison failure in stage metrics', async () => {
    const timingOutLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('forensic evidence comparison agent')) {
          const timeoutErr = new Error('Gemini request timed out after 25000ms');
          timeoutErr.name = 'TimeoutError';
          throw timeoutErr;
        }
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: validStatement, quoteInInput: validStatement }] };
        }
        return { queries: ['query'] };
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: timingOutLLM,
      searchProvider: new MockSearchProvider({
        searchHandler: async () => [{ title: 'Webb', url: source1Url, snippet: 'Snippet' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [source1Url]: { body: source1Snapshot } },
      }),
    });

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: validStatement }),
      'application/json',
      'test-rel-4',
      { pipeline },
    );

    // All comparisons timed out -> HTTP 503 UPSTREAM_PROVIDER_UNAVAILABLE, NOT 200 INSUFFICIENT_EVIDENCE
    expect(res.status).toBe(503);
    const body = res.body as InvestigationErrorResponse;
    expect(body.error).toBe('UPSTREAM_PROVIDER_UNAVAILABLE');
    expect(body.message).toMatch(/unavailable|high demand|timeout/i);
  });

  // 5. Retrieval failure -> recorded without crashing whole pipeline
  it('5. One source retrieval fails -> remaining sources are evaluated successfully', async () => {
    const pipeline = new InvestigationPipeline({
      llmProvider: createBaseLLM(),
      searchProvider: new MockSearchProvider({
        searchHandler: async () => [
          { title: 'Broken URL', url: 'https://bad-host.invalid/not-found', snippet: 'Broken' },
          { title: 'Valid Launch', url: source2Url, snippet: 'Valid' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: {
          [source2Url]: { body: source2Snapshot },
          'https://bad-host.invalid/not-found': new Error('HTTP 404 Not Found'),
        },
      }),
    });

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: validStatement }),
      'application/json',
      'test-rel-5',
      { pipeline },
    );

    expect(res.status).toBe(200);
    const body = res.body as InvestigationResponse;
    expect(body.status).toBe('COMPLETED');
    expect(body.sources.length).toBe(1); // Only the successfully retrieved source
    expect(body.citations.length).toBeGreaterThanOrEqual(1);
  });

  // 6. All comparisons fail technically -> returns FAILED / HTTP 503/502 (NOT INSUFFICIENT_EVIDENCE)
  it('6. All comparisons fail technically -> returns HTTP 503 UPSTREAM_PROVIDER_UNAVAILABLE (NOT INSUFFICIENT_EVIDENCE)', async () => {
    const failingLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('forensic evidence comparison agent')) {
          throw new GeminiProviderError(
            'Gemini API returned error HTTP 503: Model is currently experiencing high demand.',
            503,
            true,
          );
        }
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: validStatement, quoteInInput: validStatement }] };
        }
        return { queries: ['query'] };
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: failingLLM,
      searchProvider: new MockSearchProvider({
        searchHandler: async () => [{ title: 'Webb', url: source1Url, snippet: 'Snippet' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [source1Url]: { body: source1Snapshot } },
      }),
    });

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: validStatement }),
      'application/json',
      'test-rel-6',
      { pipeline },
    );

    // Must NEVER return 200 INSUFFICIENT_EVIDENCE when 100% of comparisons failed technically
    expect(res.status).toBe(503);
    const body = res.body as InvestigationErrorResponse;
    expect(body.error).toBe('UPSTREAM_PROVIDER_UNAVAILABLE');
    expect(body.message).toMatch(/high demand|503|unavailable/i);
  });

  // 7. Genuine insufficient evidence -> returns INSUFFICIENT_EVIDENCE
  it('7. Genuine lack of corroborating evidence -> returns HTTP 200 INSUFFICIENT_EVIDENCE', async () => {
    const pipeline = new InvestigationPipeline({
      llmProvider: createBaseLLM({
        comparisonHandler: () => ({
          proposedQuote: undefined,
          stance: 'INSUFFICIENT',
          relevance: 'IRRELEVANT',
          quoteSupportsVerdict: false,
          divergenceNotes: 'The source discusses Mars missions and does not mention Webb.',
        }),
      }),
      searchProvider: new MockSearchProvider({
        searchHandler: async () => [{ title: 'Mars', url: source1Url, snippet: 'Mars rover' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [source1Url]: { body: source1Snapshot } },
      }),
    });

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: validStatement }),
      'application/json',
      'test-rel-7',
      { pipeline },
    );

    expect(res.status).toBe(200);
    const body = res.body as InvestigationResponse;
    expect(body.status).toBe('INSUFFICIENT_EVIDENCE');
    expect(body.hasSufficientEvidence).toBe(false);
    expect(body.citations).toHaveLength(0);
    expect(body.claims[0]?.factualStatus).toBe('UNVERIFIABLE');
  });

  // 8. Partial technical failure with other verified evidence -> preserves verified citations
  it('8. Partial technical failure with other verified evidence -> returns PARTIAL_FAILURE with citations preserved', async () => {
    const partialLLM = createBaseLLM({
      comparisonHandler: (sourceUrl: string) => {
        if (sourceUrl === source1Url) {
          throw new GeminiProviderError('503 Service Unavailable', 503, true);
        }
        return {
          proposedQuote: 'The James Webb Space Telescope was launched on December 25, 2021.',
          stance: 'SUPPORTS',
          relevance: 'DIRECTLY_RELEVANT',
          entityAlignment: 'EXACT_MATCH',
          predicateRelation: 'EQUIVALENT',
          temporalAlignment: 'EXACT_OR_CONTAINED',
          modality: 'FACTUAL_HISTORICAL',
          evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
          contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
          quoteSupportsVerdict: true,
          divergenceNotes: 'Source 2 successfully verifies launch date.',
        };
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: partialLLM,
      searchProvider: new MockSearchProvider({
        searchHandler: async () => [
          { title: 'Source 1 (Will Fail)', url: source1Url, snippet: 'S1' },
          { title: 'Source 2 (Will Succeed)', url: source2Url, snippet: 'S2' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: {
          [source1Url]: { body: source1Snapshot },
          [source2Url]: { body: source2Snapshot },
        },
      }),
    });

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: validStatement }),
      'application/json',
      'test-rel-8',
      { pipeline },
    );

    expect(res.status).toBe(200);
    const body = res.body as InvestigationResponse;
    expect(body.status).toBe('PARTIAL_FAILURE');
    expect(body.citations.length).toBeGreaterThanOrEqual(1);
    expect(body.citations[0]?.sourceUrl).toBe(source2Url);
    expect(body.uncertaintyNotes).toMatch(/Technical notice/i);
  });

  // 9. API response schema compatibility verified with Zod
  it('9. Response schema compatibility verified with Zod for all valid outcomes', () => {
    const mockModelProv = {
      requestedModel: 'gemini-2.5-flash',
      actualModel: 'gemini-3.1-flash-lite',
    };

    const completedPayload: InvestigationResponse = {
      schemaVersion: '2.0.0',
      requestId: 'req-schema-1',
      investigationId: 'a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d',
      status: 'COMPLETED',
      submittedText: validStatement,
      generatedAt: new Date().toISOString(),
      durationMs: 1200,
      modelProvenance: mockModelProv,
      summary: 'Executive summary',
      claims: [
        {
          id: 'b1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d',
          claimText: validStatement,
          factualStatus: 'FACTUALLY_ACCURATE',
          framingStatus: 'ACCURATELY_FRAMED',
        },
      ],
      sources: [
        {
          id: 'c1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d',
          url: source2Url,
          title: 'NASA Launch',
          trustTier: 'PRIMARY_OFFICIAL',
          snapshotHashSha256: 'a'.repeat(64),
          retrievedAt: new Date().toISOString(),
          evaluationStatus: 'EVALUATED',
        },
      ],
      citations: [
        {
          id: 'd1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d',
          claimId: 'b1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d',
          sourceId: 'c1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d',
          sourceUrl: source2Url,
          sourceTitle: 'NASA Launch',
          quotation: 'Launched Dec 25',
          offsets: { startOffset: 0, endOffset: 15 },
          spanHashSha256: 'b'.repeat(64),
          verificationStatus: 'EXACT_MATCH_VERIFIED',
        },
      ],
      hasSufficientEvidence: true,
      persisted: false,
      persistenceStatus: 'TRANSIENT_NON_PERSISTED',
    };

    expect(InvestigationResponseSchema.safeParse(completedPayload).success).toBe(true);

    const partialPayload: InvestigationResponse = {
      ...completedPayload,
      status: 'PARTIAL_FAILURE',
    };
    expect(InvestigationResponseSchema.safeParse(partialPayload).success).toBe(true);

    const insufficientPayload: InvestigationResponse = {
      ...completedPayload,
      status: 'INSUFFICIENT_EVIDENCE',
      citations: [],
      hasSufficientEvidence: false,
    };
    expect(InvestigationResponseSchema.safeParse(insufficientPayload).success).toBe(true);
  });

  // 10. Overall deadline behavior enforced
  it('10. Overall deadline behavior enforced -> returns HTTP 504 DEADLINE_EXCEEDED when pipeline hangs', async () => {
    process.env['INVESTIGATION_DEADLINE_MS'] = '100'; // 100ms deadline

    const hangingLLM = new MockLLMProvider({
      structuredHandler: async () => {
        // Hang for 500ms, exceeding the 100ms deadline
        await new Promise((r) => setTimeout(r, 500));
        return { claims: [{ claimText: validStatement, quoteInInput: validStatement }] };
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: hangingLLM,
      searchProvider: new MockSearchProvider(),
      fetchProvider: new MockContentFetchProvider(),
    });

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: validStatement }),
      'application/json',
      'test-rel-10',
      { pipeline },
    );

    expect(res.status).toBe(504);
    const body = res.body as InvestigationErrorResponse;
    expect(body.error).toBe('DEADLINE_EXCEEDED');
    expect(body.message).toMatch(/deadline|time limit/i);
  });
});
