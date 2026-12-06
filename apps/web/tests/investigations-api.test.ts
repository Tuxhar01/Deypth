import { beforeEach, describe, expect, it } from 'vitest';
import { InvestigationPipeline } from '@ghostwriter/pipeline';
import {
  GeminiAuthError,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  SearchAuthError,
} from '@ghostwriter/providers';
import {
  FrontendStatementFramingSchema,
  InvestigationResponseSchema,
  MAX_INPUT_TEXT_LENGTH,
  MAX_RAW_BODY_BYTES,
  type InvestigationErrorResponse,
  type InvestigationResponse,
} from '../src/lib/api-types';
import {
  executeInvestigationRequest,
  formatFrontendResponse,
  resetConcurrencyForTesting,
  tryAcquireConcurrencySlot,
} from '../src/lib/investigation-service';
import { formatInvestigationSummaryText } from '../src/components/InvestigationSummary';
import { CITATION_ROLE_META, citationStanceLabel } from '../src/lib/citation-roles';

function createMockPipeline(
  options: {
    shouldSupport?: boolean;
    emptyResults?: boolean;
    llmThrows?: Error;
    searchThrows?: Error;
  } = {},
): InvestigationPipeline {
  const sourceUrl = 'https://science.nasa.gov/mission/webb/';
  const snapshotText = `NASA Spacecraft Details
Webb launched on Dec. 25th 2021.
It is an international program led by NASA with its partners.`;

  const mockLLM = new MockLLMProvider({
    structuredHandler: (prompt: string) => {
      if (options.llmThrows) {
        throw options.llmThrows;
      }
      if (prompt.includes('extract atomic, verifiable factual claims')) {
        return {
          claims: [
            {
              claimText: 'The James Webb Space Telescope launched on December 25, 2021.',
              quoteInInput: 'The James Webb Space Telescope launched on December 25, 2021.',
            },
          ],
        };
      }
      if (prompt.includes('targeted, neutral web search queries')) {
        return {
          queries: ['James Webb Space Telescope launch date Dec 25 2021'],
        };
      }
      if (prompt.includes('forensic evidence comparison agent')) {
        if (options.shouldSupport === false) {
          return {
            proposedQuote: undefined,
            stance: 'INSUFFICIENT',
            divergenceNotes: 'Source does not provide conclusive verification.',
          };
        }
        return {
          proposedQuote: 'Webb launched on Dec. 25th 2021.',
          stance: 'SUPPORTS',
          relevance: 'DIRECTLY_RELEVANT',
          entityAlignment: 'EXACT_MATCH',
          predicateRelation: 'EQUIVALENT',
          temporalAlignment: 'EXACT_OR_CONTAINED',
          modality: 'FACTUAL_HISTORICAL',
          evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
          contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
          quoteSupportsVerdict: true,
          divergenceNotes: 'The source explicitly confirms the launch date as Dec. 25th 2021.',
        };
      }
      return {};
    },
  });

  const mockSearch = new MockSearchProvider({
    searchHandler: async () => {
      if (options.searchThrows) {
        throw options.searchThrows;
      }
      if (options.emptyResults) {
        return [];
      }
      return [
        {
          title: 'James Webb Space Telescope - NASA Science',
          url: sourceUrl,
          snippet: 'Webb launched on Dec. 25th 2021.',
        },
      ];
    },
  });

  const mockFetch = new MockContentFetchProvider({
    urlMap: {
      [sourceUrl]: { body: snapshotText },
    },
  });

  return new InvestigationPipeline({
    llmProvider: mockLLM,
    searchProvider: mockSearch,
    fetchProvider: mockFetch,
    maxCandidatesPerClaim: 3,
    fetchTimeoutMs: 5000,
  });
}

describe('POST /api/investigations Endpoint Suite', () => {
  beforeEach(() => {
    resetConcurrencyForTesting();
  });

  it('1. Valid text request produces schema-validated, frontend-safe response', async () => {
    const pipeline = createMockPipeline({ shouldSupport: true });
    const payload = JSON.stringify({
      text: 'The James Webb Space Telescope launched on December 25, 2021.',
    });

    const res = await executeInvestigationRequest(payload, 'application/json', 'req-test-1', {
      pipeline,
      geminiModel: 'gemini-3.1-flash-lite',
    });

    expect(res.status).toBe(200);

    // Validate that response complies with InvestigationResponseSchema
    const validated = InvestigationResponseSchema.safeParse(res.body);
    expect(validated.success).toBe(true);

    if (validated.success) {
      const data = validated.data;
      expect(data.schemaVersion).toBe('2.0.0');
      expect(data.requestId).toBe('req-test-1');
      expect(data.status).toBe('COMPLETED');
      expect(data.submittedText).toBe(
        'The James Webb Space Telescope launched on December 25, 2021.',
      );
      expect(data.claims.length).toBe(1);
      expect(data.claims[0]?.factualStatus).toBe('FACTUALLY_ACCURATE');
      expect(data.claims[0]?.framingStatus).toBe('ACCURATELY_FRAMED');
      expect(data.sources.length).toBe(1);
      expect(data.sources[0]?.url).toBe('https://science.nasa.gov/mission/webb/');
      expect(data.sources[0]?.trustTier).toBe('PRIMARY_OFFICIAL');
      expect(data.citations.length).toBe(1);
      expect(data.citations[0]?.quotation).toBe('Webb launched on Dec. 25th 2021.');
      expect(data.citations[0]?.verificationStatus).toBe('EXACT_MATCH_VERIFIED');
      expect(data.modelProvenance.requestedModel).toBe('gemini-3.1-flash-lite');
      expect(data.modelProvenance.actualModel).toBe('gemini-3.1-flash-lite');
    }
  });

  it('2. Empty or whitespace-only input returns 400 VALIDATION_ERROR', async () => {
    const emptyPayload = JSON.stringify({ text: '' });
    const res1 = await executeInvestigationRequest(emptyPayload, 'application/json', 'req-test-2a');
    expect(res1.status).toBe(400);
    const err1 = res1.body as InvestigationErrorResponse;
    expect(err1.error).toBe('VALIDATION_ERROR');

    const whitespacePayload = JSON.stringify({ text: '    \n\t  ' });
    const res2 = await executeInvestigationRequest(
      whitespacePayload,
      'application/json',
      'req-test-2b',
    );
    expect(res2.status).toBe(400);
    const err2 = res2.body as InvestigationErrorResponse;
    expect(err2.error).toBe('VALIDATION_ERROR');
  });

  it('3. Oversized text input (>5,000 characters) returns 400 VALIDATION_ERROR', async () => {
    const hugeText = 'A'.repeat(MAX_INPUT_TEXT_LENGTH + 1);
    const payload = JSON.stringify({ text: hugeText });
    const res = await executeInvestigationRequest(payload, 'application/json', 'req-test-3');
    expect(res.status).toBe(400);
    const err = res.body as InvestigationErrorResponse;
    expect(err.error).toBe('VALIDATION_ERROR');
    expect(err.message).toContain('exceeds maximum allowed length');
  });

  it('4. Oversized raw body (>32 KB) returns 413 PAYLOAD_TOO_LARGE', async () => {
    const largePadding = 'x'.repeat(MAX_RAW_BODY_BYTES + 50);
    const payload = JSON.stringify({ text: 'valid short claim', padding: largePadding });
    const res = await executeInvestigationRequest(payload, 'application/json', 'req-test-4');
    expect(res.status).toBe(413);
    const err = res.body as InvestigationErrorResponse;
    expect(err.error).toBe('PAYLOAD_TOO_LARGE');
  });

  it('5. Malformed JSON returns 400 MALFORMED_JSON', async () => {
    const brokenJson = '{"text": "The Moon landing", broken...';
    const res = await executeInvestigationRequest(brokenJson, 'application/json', 'req-test-5');
    expect(res.status).toBe(400);
    const err = res.body as InvestigationErrorResponse;
    expect(err.error).toBe('MALFORMED_JSON');
  });

  it('6. Unsupported content type returns 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    const payload = JSON.stringify({ text: 'Valid text' });
    const res1 = await executeInvestigationRequest(payload, 'text/plain', 'req-test-6a');
    expect(res1.status).toBe(415);
    const err1 = res1.body as InvestigationErrorResponse;
    expect(err1.error).toBe('UNSUPPORTED_MEDIA_TYPE');

    const res2 = await executeInvestigationRequest(payload, null, 'req-test-6b');
    expect(res2.status).toBe(415);
    const err2 = res2.body as InvestigationErrorResponse;
    expect(err2.error).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('7. Missing API credentials returns 503 CONFIGURATION_ERROR', async () => {
    const origGemini = process.env['GEMINI_API_KEY'];
    const origTavily = process.env['TAVILY_API_KEY'];
    const origBrave = process.env['BRAVE_SEARCH_API_KEY'];
    const origSerper = process.env['SERPER_API_KEY'];

    try {
      delete process.env['GEMINI_API_KEY'];
      delete process.env['TAVILY_API_KEY'];
      delete process.env['BRAVE_SEARCH_API_KEY'];
      delete process.env['SERPER_API_KEY'];

      const payload = JSON.stringify({ text: 'A claim to check' });
      // Call without injected mock pipeline so it checks server env
      const res = await executeInvestigationRequest(payload, 'application/json', 'req-test-7');
      expect(res.status).toBe(503);
      const err = res.body as InvestigationErrorResponse;
      expect(err.error).toBe('CONFIGURATION_ERROR');
      expect(err.message).toContain('credentials are not configured');
    } finally {
      if (origGemini) process.env['GEMINI_API_KEY'] = origGemini;
      if (origTavily) process.env['TAVILY_API_KEY'] = origTavily;
      if (origBrave) process.env['BRAVE_SEARCH_API_KEY'] = origBrave;
      if (origSerper) process.env['SERPER_API_KEY'] = origSerper;
    }
  });

  it('8. Upstream provider authentication failure returns controlled 503', async () => {
    const pipeline = createMockPipeline({
      llmThrows: new GeminiAuthError('Invalid Gemini API Key (HTTP 401)'),
    });
    const payload = JSON.stringify({ text: 'Any test claim' });

    const res = await executeInvestigationRequest(payload, 'application/json', 'req-test-8', {
      pipeline,
    });
    expect(res.status).toBe(503);
    const err = res.body as InvestigationErrorResponse;
    expect(err.error).toBe('PROVIDER_AUTH_ERROR');
  });

  it('9. Concurrency guard blocks requests exceeding instance limit with 503 and Retry-After', async () => {
    const origLimit = process.env['MAX_CONCURRENT_INVESTIGATIONS'];
    try {
      process.env['MAX_CONCURRENT_INVESTIGATIONS'] = '1';
      resetConcurrencyForTesting();

      // Acquire the 1 allowed slot
      const firstAcquired = tryAcquireConcurrencySlot();
      expect(firstAcquired).toBe(true);

      const pipeline = createMockPipeline();
      const payload = JSON.stringify({ text: 'Concurrent test claim' });

      // Attempt second request while first slot is held
      const res = await executeInvestigationRequest(payload, 'application/json', 'req-test-9', {
        pipeline,
      });

      expect(res.status).toBe(503);
      const err = res.body as InvestigationErrorResponse;
      expect(err.error).toBe('SERVER_BUSY');
      expect(res.headers?.['Retry-After']).toBe('5');
    } finally {
      if (origLimit) process.env['MAX_CONCURRENT_INVESTIGATIONS'] = origLimit;
      else delete process.env['MAX_CONCURRENT_INVESTIGATIONS'];
      resetConcurrencyForTesting();
    }
  });

  it('10. Verified citations serialization accurately binds span offsets and hashes', async () => {
    const pipeline = createMockPipeline({ shouldSupport: true });
    const payload = JSON.stringify({
      text: 'The James Webb Space Telescope launched on December 25, 2021.',
    });

    const res = await executeInvestigationRequest(payload, 'application/json', 'req-test-10', {
      pipeline,
    });
    expect(res.status).toBe(200);

    const body = res.body as InvestigationResponse;
    expect(body.citations.length).toBe(1);
    const cit = body.citations[0]!;
    expect(cit.quotation).toBe('Webb launched on Dec. 25th 2021.');
    expect(cit.offsets.startOffset).toBeGreaterThan(0);
    expect(cit.offsets.endOffset).toBeGreaterThan(cit.offsets.startOffset);
    expect(cit.spanHashSha256).toMatch(/^[a-f0-9]{64}$/i);
    expect(cit.verificationStatus).toBe('EXACT_MATCH_VERIFIED');
  });

  it('10b. Citation stance and verdict role agree between API response and clipboard text', async () => {
    const pipeline = createMockPipeline({ shouldSupport: true });
    const payload = JSON.stringify({
      text: 'The James Webb Space Telescope launched on December 25, 2021.',
    });
    const res = await executeInvestigationRequest(payload, 'application/json', 'req-test-10b', {
      pipeline,
    });
    expect(res.status).toBe(200);
    const body = res.body as InvestigationResponse;
    expect(InvestigationResponseSchema.safeParse(body).success).toBe(true);
    const cit = body.citations[0]!;
    // A single established (primary official) supporting source decides the claim.
    expect(cit.stance).toBe('SUPPORTS');
    expect(cit.evidenceClass).toBe('ESTABLISHED');
    expect(cit.verdictRole).toBe('ESTABLISHED_VERDICT');

    const text = formatInvestigationSummaryText(body);
    expect(text).toContain(
      `Citation #1 (claim #1): ${citationStanceLabel(cit)}; ${CITATION_ROLE_META.ESTABLISHED_VERDICT.label}`,
    );
    expect(text).not.toContain('Role not recorded');
  });

  it('11. Excludes unverified quotations, raw snapshot text, and secrets from response', async () => {
    const pipeline = createMockPipeline({ shouldSupport: false });
    const payload = JSON.stringify({ text: 'Unverifiable assertion without quotes' });

    const res = await executeInvestigationRequest(payload, 'application/json', 'req-test-11', {
      pipeline,
    });
    expect(res.status).toBe(200);

    const body = res.body as InvestigationResponse;
    // When evidence does not verify a quotation, citations list must be empty
    expect(body.citations.length).toBe(0);
    expect(body.status).toBe('INSUFFICIENT_EVIDENCE');

    const jsonString = JSON.stringify(body);
    // Must NOT leak snapshot body content
    expect(jsonString).not.toContain('It is an international program led by NASA');
    // Must NOT leak environment keys
    expect(jsonString).not.toContain('AIzaSy');
    expect(jsonString).not.toContain('tvly-');
  });

  it('12. Distinguishes requested model from remapped active model in modelProvenance', async () => {
    // When user requests deprecated gemini-2.5-flash, provider remaps to gemini-3.1-flash-lite
    const { GeminiLLMProvider } = await import('@ghostwriter/providers');
    const provider = new GeminiLLMProvider({
      apiKey: 'test-key',
      model: 'gemini-2.5-flash',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Response' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    const prov = provider.getModelProvenance();
    expect(prov.requestedModel).toBe('gemini-2.5-flash');
    expect(prov.actualModel).toBe('gemini-3.1-flash-lite');
  });

  it('13. Regression test: Tavily HTTP 401 failure rejects search and does not claim successful search', async () => {
    const pipeline = createMockPipeline({
      searchThrows: new SearchAuthError('tavily', 'Tavily search authentication failed (HTTP 401)'),
    });

    const payload = JSON.stringify({ text: 'Some claim needing search' });
    const res = await executeInvestigationRequest(payload, 'application/json', 'req-test-13', {
      pipeline,
    });

    // When search throws an authentication error, it must fail with 503 rather than claiming success
    expect(res.status).toBe(503);
    const err = res.body as InvestigationErrorResponse;
    expect(err.error).toBe('PROVIDER_AUTH_ERROR');
  });

  it('14. formatFrontendResponse correctly reflects per-claim and aggregate source evaluation status across mixed outcomes', () => {
    const claim1Id = '11111111-1111-4111-8111-111111111111';
    const claim2Id = '22222222-2222-4222-8222-222222222222';
    const srcPartialId = '33333333-3333-4333-8333-333333333333';
    const srcFailedId = '44444444-4444-4444-8444-444444444444';
    const srcSkippedId = '55555555-5555-4555-8555-555555555555';

    const formatted = formatFrontendResponse({
      requestId: 'req-mixed-test',
      submittedText: 'Multi-claim investigation text',
      durationMs: 1500,
      modelProvenance: {
        requestedModel: 'gemini-3.5-flash-lite',
        actualModel: 'gemini-3.5-flash-lite',
      },
      result: {
        investigationId: '66666666-6666-4666-8666-666666666666',
        statement: 'Multi-claim investigation text',
        persisted: false,
        persistenceStatus: 'TRANSIENT_NON_PERSISTED',
        pipelineRun: {
          id: '77777777-7777-4777-8777-777777777777',
          investigationId: '66666666-6666-4666-8666-666666666666',
          isCompleted: true,
          hasFailed: false,
          currentStage: 'REPORT_RECONSTRUCTION',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          stageHistory: [],
        },
        report: {
          id: '88888888-8888-4888-8888-888888888888',
          inputId: '99999999-9999-4999-8999-999999999999',
          generatedAt: new Date().toISOString(),
          executiveSummary: 'Summary',
          hasSufficientEvidence: true,
          claims: [
            {
              id: claim1Id,
              documentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              claimText: 'First claim',
              origin: 'USER_INPUT',
              factualStatus: 'FACTUALLY_ACCURATE',
              framingStatus: 'ACCURATELY_FRAMED',
            },
            {
              id: claim2Id,
              documentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              claimText: 'Second claim',
              origin: 'USER_INPUT',
              factualStatus: 'FACTUALLY_ACCURATE',
              framingStatus: 'ACCURATELY_FRAMED',
            },
          ],
          relationships: [],
          sources: [
            {
              id: srcPartialId,
              url: 'https://example.com/partial',
              title: 'Partial Source',
              retrievedAt: new Date().toISOString(),
              snapshotHashSha256: 'a'.repeat(64),
            },
            {
              id: srcFailedId,
              url: 'https://example.com/failed',
              title: 'Failed Source',
              retrievedAt: new Date().toISOString(),
              snapshotHashSha256: 'b'.repeat(64),
            },
            {
              id: srcSkippedId,
              url: 'https://example.com/skipped',
              title: 'Skipped Source',
              retrievedAt: new Date().toISOString(),
              snapshotHashSha256: 'c'.repeat(64),
            },
          ],
          evidenceSpans: [],
          contextGaps: [],
          verifications: [],
          citations: [],
          timelineEvents: [],
        },
        diagnostics: [
          // Partial source: evaluated for C1, budget-skipped for C2
          {
            claimId: claim1Id,
            sourceId: srcPartialId,
            sourceUrl: 'https://example.com/partial',
            snapshotLength: 500,
            hasRelevantKeywords: true,
            llmCandidateQuotationCount: 1,
            matchResult: 'EXACT_MATCH',
            divergenceNotesSnippet: 'Evaluated',
          },
          {
            claimId: claim2Id,
            sourceId: srcPartialId,
            sourceUrl: 'https://example.com/partial',
            snapshotLength: 500,
            hasRelevantKeywords: true,
            llmCandidateQuotationCount: 0,
            matchResult: 'BUDGET_EXCLUDED',
            divergenceNotesSnippet: 'Budget excluded',
          },
          // Failed source: provider error for C1
          {
            claimId: claim1Id,
            sourceId: srcFailedId,
            sourceUrl: 'https://example.com/failed',
            snapshotLength: 500,
            hasRelevantKeywords: true,
            llmCandidateQuotationCount: 0,
            matchResult: 'PROVIDER_ERROR',
            divergenceNotesSnippet: '503 Service Unavailable',
          },
          // Skipped source: budget-skipped for C1 and C2
          {
            claimId: claim1Id,
            sourceId: srcSkippedId,
            sourceUrl: 'https://example.com/skipped',
            snapshotLength: 500,
            hasRelevantKeywords: true,
            llmCandidateQuotationCount: 0,
            matchResult: 'BUDGET_EXCLUDED',
            divergenceNotesSnippet: 'Budget excluded',
          },
          {
            claimId: claim2Id,
            sourceId: srcSkippedId,
            sourceUrl: 'https://example.com/skipped',
            snapshotLength: 500,
            hasRelevantKeywords: true,
            llmCandidateQuotationCount: 0,
            matchResult: 'BUDGET_EXCLUDED',
            divergenceNotesSnippet: 'Budget excluded',
          },
        ],
      },
    });

    const sPartial = formatted.sources.find((s) => s.id === srcPartialId);
    expect(sPartial).toBeDefined();
    expect(sPartial?.evaluationStatus).toBe('PARTIALLY_EVALUATED');
    expect(sPartial?.perClaimStatus?.[claim1Id]).toBe('EVALUATED');
    expect(sPartial?.perClaimStatus?.[claim2Id]).toBe('BUDGET_SKIPPED');

    const sFailed = formatted.sources.find((s) => s.id === srcFailedId);
    expect(sFailed).toBeDefined();
    expect(sFailed?.evaluationStatus).toBe('FAILED');
    expect(sFailed?.perClaimStatus?.[claim1Id]).toBe('FAILED');

    const sSkipped = formatted.sources.find((s) => s.id === srcSkippedId);
    expect(sSkipped).toBeDefined();
    expect(sSkipped?.evaluationStatus).toBe('BUDGET_SKIPPED');
    expect(sSkipped?.perClaimStatus?.[claim1Id]).toBe('BUDGET_SKIPPED');
    expect(sSkipped?.perClaimStatus?.[claim2Id]).toBe('BUDGET_SKIPPED');
  });

  it('13. POST /api/investigations serializes statementFraming with full schema validation and provenance', async () => {
    const pipeline = createMockPipeline();
    const result = await pipeline.runInvestigation(
      'The James Webb Space Telescope launched on December 25, 2021.',
    );

    const formatted = formatFrontendResponse({
      requestId: 'req-framing-test',
      submittedText: 'The James Webb Space Telescope launched on December 25, 2021.',
      durationMs: 120,
      result,
      modelProvenance: { requestedModel: 'gemini-1.5-pro', actualModel: 'gemini-1.5-pro' },
    });

    const parsed = InvestigationResponseSchema.parse(formatted);
    expect(parsed.statementFraming).toBeDefined();
    expect(parsed.statementFraming?.statement).toContain('James Webb Space Telescope');
    expect(parsed.statementFraming?.framingClassification).toBeDefined();
    expect(parsed.statementFraming?.evidenceOutcome).toBeDefined();
  });

  it('13b. Phase 5B final: evidence-linked narrative segments reach the API and the clipboard identically', async () => {
    const pipeline = createMockPipeline();
    const result = await pipeline.runInvestigation(
      'The James Webb Space Telescope launched on December 25, 2021.',
    );
    // Inject a framing narrative with one unsupported sentence through the core contract fields.
    const framing = {
      ...(result.report.statementFraming ?? result.statementFraming)!,
      narrativeSegments: [
        {
          field: 'explanation' as const,
          kind: 'INTERPRETATION' as const,
          text: 'The statement is concise.',
          spanIds: [],
        },
        {
          field: 'explanation' as const,
          kind: 'UNVERIFIED' as const,
          text: 'It cost 99 billion dollars.',
          spanIds: [],
        },
      ],
      unsupportedAssertionsRemoved: 1,
    };
    result.statementFraming = framing;
    result.report.statementFraming = framing;
    const formatted = formatFrontendResponse({
      requestId: 'req-narrative',
      submittedText: 'The James Webb Space Telescope launched on December 25, 2021.',
      durationMs: 100,
      result,
      modelProvenance: { requestedModel: 'm', actualModel: 'm' },
    });
    const parsed = InvestigationResponseSchema.parse(formatted);
    expect(parsed.statementFraming?.unsupportedAssertionsRemoved).toBe(1);
    expect(parsed.statementFraming?.narrativeSegments?.map((s) => s.kind)).toEqual([
      'INTERPRETATION',
      'UNVERIFIED',
    ]);
    const text = formatInvestigationSummaryText(parsed);
    expect(text).toContain('Framing Narrative [Model interpretation]: The statement is concise.');
    expect(text).toContain('1 unsupported sentence(s) removed');
    expect(text).not.toContain('99 billion');
  });

  it('14. Frontend InvestigationResponseSchema accepts and validates new deferral outcomes', () => {
    const validFraming = {
      id: crypto.randomUUID(),
      statement: 'The Titanic was equipped with 20 lifeboats.',
      proposedFraming: 'UNDETERMINED',
      materialImplication: 'Disputed claim premise',
      missingContext: 'Capacity was 1,178',
      evidenceOutcome: 'PREMISE_DISPUTED' as const,
      supportingSourceIds: [crypto.randomUUID()],
      contextualSourceIds: [],
      verifiedSpans: [],
      framingClassification: 'UNDETERMINED',
      explanation: 'Analysis deferred due to disputed premise.',
      uncertaintyNotes: 'Dispute recorded.',
      isVerified: false,
      semanticSupportVerified: false,
      contextualCoverageStatus: 'NONE',
      contextualConflictDetected: false,
    };

    expect(FrontendStatementFramingSchema.safeParse(validFraming).success).toBe(true);

    const baseResponse: InvestigationResponse = {
      schemaVersion: '2.0.0',
      requestId: 'req-outcome-test',
      investigationId: crypto.randomUUID(),
      status: 'COMPLETED',
      submittedText: 'The Titanic was equipped with 20 lifeboats.',
      generatedAt: new Date().toISOString(),
      durationMs: 150,
      modelProvenance: { requestedModel: 'gemini-1.5-pro', actualModel: 'gemini-1.5-pro' },
      summary: 'Summary text',
      claims: [],
      sources: [],
      citations: [],
      hasSufficientEvidence: true,
      persisted: false,
      persistenceStatus: 'TRANSIENT',
      statementFraming: validFraming,
    };

    const parsedDisputed = InvestigationResponseSchema.safeParse(baseResponse);
    expect(parsedDisputed.success).toBe(true);
    if (parsedDisputed.success) {
      expect(parsedDisputed.data.statementFraming?.evidenceOutcome).toBe('PREMISE_DISPUTED');
    }

    const parsedInaccurate = InvestigationResponseSchema.safeParse({
      ...baseResponse,
      statementFraming: {
        ...validFraming,
        evidenceOutcome: 'PREMISE_INACCURATE',
      },
    });
    expect(parsedInaccurate.success).toBe(true);
    if (parsedInaccurate.success) {
      expect(parsedInaccurate.data.statementFraming?.evidenceOutcome).toBe('PREMISE_INACCURATE');
    }

    const parsedDeferred = InvestigationResponseSchema.safeParse({
      ...baseResponse,
      statementFraming: {
        ...validFraming,
        evidenceOutcome: 'SYNTHESIS_DEFERRED',
      },
    });
    expect(parsedDeferred.success).toBe(true);
    if (parsedDeferred.success) {
      expect(parsedDeferred.data.statementFraming?.evidenceOutcome).toBe('SYNTHESIS_DEFERRED');
    }
  });
});
