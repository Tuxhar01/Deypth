import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BudgetExhaustedError,
  GeminiRateLimitError,
  InvestigationTimeoutError,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  ProviderBudgetCoordinator,
  SafeContentFetchProvider,
  type IFetchedContent,
} from '@ghostwriter/providers';
import {
  InvestigationPipeline,
  deriveInvestigationStatus,
  type InvestigationExecutionResult,
} from '../src';

type Stance = 'SUPPORTS' | 'CONTRADICTS' | 'INSUFFICIENT';

interface Fixture {
  url: string;
  body: string;
  /** Verbatim quote the model "finds" in this source. */
  quote: string;
  stance: Stance;
  /** Restrict this fixture to one claim (matched by substring). Default: every claim. */
  forClaim?: string;
  omission?: { omittedContext: string; explanation: string };
}

function comparisonResponse(fixture: Fixture): Record<string, unknown> {
  if (fixture.stance === 'INSUFFICIENT') {
    return {
      stance: 'INSUFFICIENT',
      relevance: 'IRRELEVANT',
      quoteSubstantiatesStance: false,
      divergenceNotes: 'No relevant evidence in this excerpt.',
    };
  }
  const supports = fixture.stance === 'SUPPORTS';
  return {
    proposedQuote: fixture.quote,
    stance: fixture.stance,
    relevance: 'DIRECTLY_RELEVANT',
    entityAlignment: 'EXACT_MATCH',
    predicateRelation: supports ? 'EQUIVALENT' : 'MUTUALLY_EXCLUSIVE',
    temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
    modality: 'FACTUAL_HISTORICAL',
    evidenceEntailmentRelation: supports ? 'AFFIRMS_PROPOSITION' : 'REFUTES_PROPOSITION',
    contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
    quantityScope: 'NOT_APPLICABLE',
    quoteSubstantiatesStance: true,
    hasMaterialOmission: Boolean(fixture.omission),
    omittedContext: fixture.omission?.omittedContext,
    materialOmissionExplanation: fixture.omission?.explanation,
    framingCategory: fixture.omission ? 'MISLEADING_OMISSION' : 'ACCURATELY_FRAMED',
    divergenceNotes: 'Direct statement in the source.',
  };
}

interface Harness {
  pipeline: InvestigationPipeline;
  llm: MockLLMProvider;
  search: MockSearchProvider;
  fetch: MockContentFetchProvider;
}

function harness(params: {
  claims: string[];
  fixtures: Fixture[];
  comparisonHandler?: (fixture: Fixture, claimText: string, prompt: string) => unknown;
  framingHandler?: (prompt: string) => unknown;
  pipelineOptions?: Partial<ConstructorParameters<typeof InvestigationPipeline>[0]>;
  fetchProvider?: MockContentFetchProvider;
}): Harness {
  const llm = new MockLLMProvider({
    structuredHandler: async (prompt: string) => {
      if (prompt.includes('extract atomic, verifiable factual claims')) {
        return { claims: params.claims.map((claimText) => ({ claimText })) };
      }
      if (prompt.includes('targeted, neutral web search queries')) {
        return { queries: ['evidence query'] };
      }
      if (prompt.includes('forensic evidence comparison agent')) {
        const claimText = /Claim: "([^"]*)"/.exec(prompt)?.[1] ?? '';
        const fixture = params.fixtures.find(
          (f) =>
            prompt.includes(f.url) && (f.forClaim === undefined || claimText.includes(f.forClaim)),
        );
        if (!fixture) return comparisonResponse({ ...params.fixtures[0]!, stance: 'INSUFFICIENT' });
        if (params.comparisonHandler) return params.comparisonHandler(fixture, claimText, prompt);
        return comparisonResponse(fixture);
      }
      if (prompt.includes('epistemological framing analyst')) {
        return params.framingHandler ? params.framingHandler(prompt) : {};
      }
      return {};
    },
  });

  const search = new MockSearchProvider({
    defaultResults: params.fixtures.map((f) => ({ title: f.url, url: f.url, snippet: 'result' })),
  });
  const fetch =
    params.fetchProvider ??
    new MockContentFetchProvider({
      urlMap: Object.fromEntries(
        params.fixtures.map((f) => [f.url, { body: f.body, status: 200 }]),
      ),
    });

  const pipeline = new InvestigationPipeline({
    llmProvider: llm,
    searchProvider: search,
    fetchProvider: fetch,
    ...params.pipelineOptions,
  });
  return { pipeline, llm, search, fetch };
}

const claimCodes = (result: InvestigationExecutionResult, index = 0) =>
  (result.report.claims[index]?.uncertaintyReasons ?? []).map((r) => r.code);

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Centralized evidence policy, end to end
// ---------------------------------------------------------------------------
describe('Phase 5A: centralized evidence policy through the pipeline', () => {
  const CLAIM = 'The Eiffel Tower is located in Paris, France.';
  const WIKI = {
    url: 'https://en.wikipedia.org/wiki/Eiffel_Tower',
    body: 'Eiffel Tower\nThe Eiffel Tower is located in Paris, France, on the Champ de Mars.',
    quote: 'The Eiffel Tower is located in Paris, France',
  };
  const BRITANNICA = {
    url: 'https://www.britannica.com/topic/Eiffel-Tower-Paris-landmark',
    body: 'Encyclopedia entry\nBuilt for the 1889 fair, the Eiffel Tower is located in Paris, France today.',
    quote: 'the Eiffel Tower is located in Paris, France',
  };

  it('a single verified secondary source cannot produce a definitive verdict', async () => {
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: [{ ...WIKI, stance: 'SUPPORTS' }],
    });
    const result = await pipeline.runInvestigation(CLAIM);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claimCodes(result)).toContain('UNCORROBORATED_SECONDARY_SOURCE');
    expect(claim.contextNotes).toContain('corroboration');
    // The quotation is still verified provenance. Containment is not a verdict.
    expect(result.report.citations.length).toBeGreaterThan(0);
  });

  it('two verified secondary sources on different domains can support a verdict', async () => {
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: [
        { ...WIKI, stance: 'SUPPORTS' },
        { ...BRITANNICA, stance: 'SUPPORTS' },
      ],
    });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
  });

  it('applies the same corroboration threshold to contradiction', async () => {
    const statement = 'The Eiffel Tower is located in Berlin, Germany.';
    const single = harness({
      claims: [statement],
      fixtures: [{ ...WIKI, stance: 'CONTRADICTS' }],
    });
    const singleResult = await single.pipeline.runInvestigation(statement);
    expect(singleResult.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
    expect(claimCodes(singleResult)).toContain('UNCORROBORATED_SECONDARY_SOURCE');

    const corroborated = harness({
      claims: [statement],
      fixtures: [
        { ...WIKI, stance: 'CONTRADICTS' },
        { ...BRITANNICA, stance: 'CONTRADICTS' },
      ],
    });
    const corroboratedResult = await corroborated.pipeline.runInvestigation(statement);
    expect(corroboratedResult.report.claims[0]!.factualStatus).toBe('FACTUALLY_INACCURATE');
  });

  it('two pages from the same publisher are not treated as independent corroboration', async () => {
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: [
        { ...WIKI, stance: 'SUPPORTS' },
        {
          url: 'https://simple.wikipedia.org/wiki/Eiffel_Tower',
          body: 'Simple English\nThe Eiffel Tower is located in Paris, France and is very tall.',
          quote: 'The Eiffel Tower is located in Paris, France',
          stance: 'SUPPORTS',
        },
      ],
    });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
    expect(claimCodes(result)).toContain('UNCORROBORATED_SECONDARY_SOURCE');
  });

  it('an established source alone establishes the verdict and unknown sources cannot change it', async () => {
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: [
        {
          url: 'https://www.toureiffel.paris/en/the-monument',
          body: 'The monument\nThe Eiffel Tower is located in Paris, France.',
          quote: 'The Eiffel Tower is located in Paris, France.',
          stance: 'SUPPORTS',
        },
        {
          url: 'https://www.instagram.com/p/abc123',
          body: 'Post\nThe Eiffel Tower is actually in Berlin, Germany.',
          quote: 'The Eiffel Tower is actually in Berlin, Germany.',
          stance: 'CONTRADICTS',
        },
      ],
    });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
  });

  it('unknown and social sources can never establish a definitive conclusion', async () => {
    for (const stance of ['SUPPORTS', 'CONTRADICTS'] as const) {
      // Each stance uses a quotation that coherently carries it, so that what is tested is the
      // source policy. (Phase 5B final: a contradiction whose quotation restates the claim is now
      // withheld earlier by the polarity check.)
      const text =
        stance === 'SUPPORTS'
          ? 'The Eiffel Tower is located in Paris, France.'
          : 'The Eiffel Tower is located in Rome, Italy.';
      const { pipeline } = harness({
        claims: [CLAIM],
        fixtures: [
          {
            url: 'https://www.instagram.com/p/abc123',
            body: `Post\n${text}`,
            quote: text,
            stance,
          },
          {
            url: 'https://wonders-of-the-world.example.net/eiffel',
            body: `Wonders\n${text}`,
            quote: text,
            stance,
          },
        ],
      });
      const result = await pipeline.runInvestigation(CLAIM);
      expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
      expect(claimCodes(result)).toContain('INELIGIBLE_SOURCES_ONLY');
    }
  });

  it('conflicting eligible evidence prevents a definitive conclusion and is reported on the claim', async () => {
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: [
        {
          url: 'https://www.toureiffel.paris/en/the-monument',
          body: 'The monument\nThe Eiffel Tower is located in Paris, France.',
          quote: 'The Eiffel Tower is located in Paris, France.',
          stance: 'SUPPORTS',
        },
        {
          url: 'https://www.nature.com/articles/eiffel-relocation',
          body: 'Article\nThe Eiffel Tower is in fact located in Lyon, France.',
          quote: 'The Eiffel Tower is in fact located in Lyon, France.',
          stance: 'CONTRADICTS',
        },
      ],
    });
    const result = await pipeline.runInvestigation(CLAIM);
    const claim = result.report.claims[0]!;
    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claimCodes(result)).toContain('CONFLICTING_EVIDENCE');
    expect(result.report.uncertaintyNotes ?? '').not.toContain('Conflicting credible evidence');
  });

  it('claim-specific uncertainty is not promoted to the investigation level', async () => {
    const claimA = 'The Eiffel Tower is located in Paris, France.';
    const claimB = 'The Eiffel Tower was painted gold in 2001.';
    const { pipeline } = harness({
      claims: [claimA, claimB],
      fixtures: [
        {
          url: 'https://www.toureiffel.paris/en/the-monument',
          body: 'The monument\nThe Eiffel Tower is located in Paris, France.',
          quote: 'The Eiffel Tower is located in Paris, France.',
          stance: 'SUPPORTS',
          forClaim: 'Paris',
        },
        {
          url: 'https://paint-blog.example.net/tower',
          body: 'Blog\nThe Eiffel Tower was painted gold in 2001 according to this blog.',
          quote: 'The Eiffel Tower was painted gold in 2001',
          stance: 'SUPPORTS',
          forClaim: 'gold',
        },
      ],
    });
    const result = await pipeline.runInvestigation(`${claimA} ${claimB}`);

    const accurate = result.report.claims.find((c) => c.claimText === claimA)!;
    const unverifiable = result.report.claims.find((c) => c.claimText === claimB)!;
    expect(accurate.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(accurate.uncertaintyReasons?.map((r) => r.code) ?? []).not.toContain(
      'INELIGIBLE_SOURCES_ONLY',
    );
    expect(unverifiable.factualStatus).toBe('UNVERIFIABLE');
    expect(unverifiable.uncertaintyReasons?.map((r) => r.code)).toContain(
      'INELIGIBLE_SOURCES_ONLY',
    );
    // The investigation-level note must not claim that ALL evidence is unverified
    expect(result.report.uncertaintyNotes ?? '').not.toContain('solely from unverified');
  });

  it('deterministic internal numerical contradictions need no external evidence', async () => {
    const statement =
      'The population of India decreased from approximately 1.21 billion in 2011 to 1.4 billion in 2023.';
    const { pipeline } = harness({
      claims: [statement],
      fixtures: [
        {
          url: 'https://example.invalid/none',
          body: 'unused',
          quote: 'unused',
          stance: 'INSUFFICIENT',
        },
      ],
      fetchProvider: new MockContentFetchProvider({
        fetchHandler: () => {
          throw new Error('offline');
        },
      }),
    });
    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;
    expect(claim.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(claim.contextNotes).toContain('Internal numerical contradiction');
    expect(result.report.citations).toHaveLength(0);
  });

  it('a corroborated secondary source cannot substantiate a material omission on a claim', async () => {
    const omission = {
      omittedContext: 'only a fraction of the visitors could be accommodated',
      explanation: 'Omits that capacity was limited.',
    };
    const secondaryPair = harness({
      claims: [CLAIM],
      fixtures: [
        {
          ...WIKI,
          body: `${WIKI.body} Notably, only a fraction of the visitors could be accommodated.`,
          stance: 'SUPPORTS',
          omission,
        },
        {
          ...BRITANNICA,
          body: `${BRITANNICA.body} Notably, only a fraction of the visitors could be accommodated.`,
          stance: 'SUPPORTS',
          omission,
        },
      ],
    });
    const secondaryResult = await secondaryPair.pipeline.runInvestigation(CLAIM);
    expect(secondaryResult.report.claims[0]!.framingStatus).not.toBe('MISLEADING_OMISSION');

    const official = harness({
      claims: [CLAIM],
      fixtures: [
        {
          url: 'https://www.toureiffel.paris/en/the-monument',
          body: 'The monument\nThe Eiffel Tower is located in Paris, France. Notably, only a fraction of the visitors could be accommodated.',
          quote: 'The Eiffel Tower is located in Paris, France.',
          stance: 'SUPPORTS',
          omission,
        },
      ],
    });
    const officialResult = await official.pipeline.runInvestigation(CLAIM);
    expect(officialResult.report.claims[0]!.framingStatus).toBe('MISLEADING_OMISSION');
  });
});

// ---------------------------------------------------------------------------
// Framing wall-clock protection and partial results
// ---------------------------------------------------------------------------
describe('Phase 5A: framing keeps its wall-clock window and reports are never lost', () => {
  const officialFixtures = (count: number): Fixture[] =>
    Array.from({ length: count }, (_, i) => ({
      url: `https://www.nasa.gov/mission-${i}`,
      body: `Mission ${i}\nThe probe launched in 2021 and reached orbit in 2022. Entry ${i}.`,
      quote: 'The probe launched in 2021 and reached orbit in 2022.',
      stance: 'SUPPORTS' as const,
    }));
  const CLAIM = 'The probe launched in 2021 and reached orbit in 2022.';

  it('slow comparisons are stopped at the framing reserve and framing still runs', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() + 6000,
      framingReserveMs: 4000, // comparisons may not dispatch after ~2s
      maxConcurrency: 1,
      maxRetries: 0,
      minIntervalMs: 0,
      maxTotalBudget: 19,
      protectedComparisonBudget: 8,
      reservedForFraming: 3,
    });
    const { pipeline, llm } = harness({
      claims: [CLAIM],
      fixtures: officialFixtures(4),
      comparisonHandler: async (fixture) => {
        await new Promise((r) => setTimeout(r, 700));
        return comparisonResponse(fixture);
      },
      pipelineOptions: { budgetCoordinator: coordinator },
    });

    const result = await pipeline.runInvestigation(CLAIM);

    // Some comparisons were skipped for time, none failed, and none were reported as provider errors
    expect(result.comparisonMetrics?.deadlineSkippedCount ?? 0).toBeGreaterThan(0);
    expect(result.comparisonMetrics?.failedComparisons).toBe(0);
    expect(result.comparisonMetrics?.successfulComparisons).toBeGreaterThan(0);
    // Reservation-driven skips are TIME_RESERVED. They are not an exhausted deadline.
    expect(result.technicalNotices?.map((n) => n.code)).toContain('TIME_RESERVED');
    expect(result.technicalNotices?.map((n) => n.code)).not.toContain('DEADLINE_EXHAUSTED');
    expect(result.technicalNotices?.map((n) => n.code)).not.toContain('PROVIDER_UNAVAILABLE');

    // Framing still received a model call with time left, and its outcome is not a timeout
    const framingCalls = llm.recordedCalls.filter((c) =>
      c.prompt.includes('epistemological framing analyst'),
    );
    expect(framingCalls).toHaveLength(1);
    expect(result.statementFraming?.evidenceOutcome).not.toBe('INVESTIGATION_TIMEOUT');
    expect(result.telemetry?.framing.started).toBe(true);
    expect(result.telemetry?.framing.remainingTimeMsAtStart).toBeGreaterThan(0);
    expect(result.telemetry?.comparisons.deadlineSkipped).toBeGreaterThan(0);
    expect(result.report.evidenceCoverage?.isComplete).toBe(false);
    expect(result.report.evidenceCoverage?.deadlineSkippedComparisons).toBeGreaterThan(0);
  }, 20000);

  it('does not start framing when too little wall-clock time remains, and still returns the report', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() + 2500, // under the minimum time needed to start framing
      framingReserveMs: 0,
      maxConcurrency: 1,
      maxRetries: 0,
      minIntervalMs: 0,
    });
    const { pipeline, llm } = harness({
      claims: [CLAIM],
      fixtures: officialFixtures(1),
      pipelineOptions: { budgetCoordinator: coordinator },
    });
    const result = await pipeline.runInvestigation(CLAIM);

    expect(
      llm.recordedCalls.some((c) => c.prompt.includes('epistemological framing analyst')),
    ).toBe(false);
    expect(result.statementFraming?.evidenceOutcome).toBe('INVESTIGATION_TIMEOUT');
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(result.pipelineRun.hasFailed).toBe(false);
    expect(result.telemetry?.framing.started).toBe(false);
  });

  const framingFailures: Array<{
    name: string;
    error: () => Error;
    outcome: string;
    notice: string;
  }> = [
    {
      name: 'deadline exhaustion',
      error: () => new InvestigationTimeoutError('deadline'),
      outcome: 'INVESTIGATION_TIMEOUT',
      notice: 'DEADLINE_EXHAUSTED',
    },
    {
      name: 'provider rate limit',
      error: () => new GeminiRateLimitError('429 rate limit', undefined),
      outcome: 'PROVIDER_QUOTA_EXCEEDED',
      notice: 'PROVIDER_RATE_LIMITED',
    },
    {
      name: 'provider unavailability',
      error: () => new Error('503 service unavailable'),
      outcome: 'PROVIDER_UNAVAILABLE',
      notice: 'PROVIDER_UNAVAILABLE',
    },
    {
      name: 'request budget exhaustion',
      error: () => new BudgetExhaustedError('budget'),
      outcome: 'BUDGET_EXHAUSTED',
      notice: 'BUDGET_EXHAUSTED',
    },
  ];

  for (const failure of framingFailures) {
    it(`reports ${failure.name} as its own outcome while preserving factual verdicts`, async () => {
      const { pipeline } = harness({
        claims: [CLAIM],
        fixtures: officialFixtures(1),
        framingHandler: () => {
          throw failure.error();
        },
      });
      const result = await pipeline.runInvestigation(CLAIM);

      expect(result.statementFraming?.evidenceOutcome).toBe(failure.outcome);
      expect(result.technicalNotices?.map((n) => n.code)).toContain(failure.notice);
      expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
      // An optional stage failing does not fail the run
      expect(result.pipelineRun.hasFailed).toBe(false);
      expect(result.pipelineRun.fatalError).toBeUndefined();
      expect(result.pipelineRun.isCompleted).toBe(true);
      // The overall status is not presented as a clean completion
      expect(
        deriveInvestigationStatus({
          pipelineHasFailed: false,
          failedComparisons: result.comparisonMetrics?.failedComparisons ?? 0,
          successfulComparisons: result.comparisonMetrics?.successfulComparisons ?? 0,
          completedComparisons: result.comparisonMetrics?.successfulComparisons ?? 0,
          sourceCount: result.report.sources.length,
          hasSufficientEvidence: result.report.hasSufficientEvidence,
          verifiedCitationCount: result.report.citations.length,
          technicalNotices: result.technicalNotices ?? [],
        }),
      ).toBe('PARTIAL_FAILURE');
      // No provider error text is copied into the report
      const narrative = [
        result.statementFraming?.explanation,
        result.statementFraming?.materialImplication,
        result.statementFraming?.uncertaintyNotes,
      ].join(' ');
      expect(narrative).not.toMatch(/\b(503|429)\b/);
    });
  }

  it('attributes comparison failures to their real cause', async () => {
    const fixtures = officialFixtures(3);
    let call = 0;
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures,
      comparisonHandler: (fixture) => {
        call++;
        if (call === 1) throw new Error('503 service unavailable');
        if (call === 2) throw new InvestigationTimeoutError('deadline');
        return comparisonResponse(fixture);
      },
    });
    const result = await pipeline.runInvestigation(CLAIM);

    expect(result.comparisonMetrics?.failedComparisons).toBe(1); // only the provider error
    expect(result.comparisonMetrics?.deadlineSkippedCount).toBe(1); // the deadline is a skip
    const codes = result.technicalNotices?.map((n) => n.code) ?? [];
    expect(codes).toContain('PROVIDER_UNAVAILABLE');
    expect(codes).toContain('DEADLINE_EXHAUSTED');
    const providerNotice = result.technicalNotices?.find((n) => n.code === 'PROVIDER_UNAVAILABLE');
    expect(providerNotice?.count).toBe(1);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
  });

  it('budget exhaustion during comparison is a skip and never a provider failure', async () => {
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: officialFixtures(2),
      comparisonHandler: () => {
        throw new BudgetExhaustedError('no budget left');
      },
    });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.comparisonMetrics?.failedComparisons).toBe(0);
    expect(result.comparisonMetrics?.budgetSkippedCount).toBeGreaterThan(0);
    expect(result.pipelineRun.hasFailed).toBe(false);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
    expect(claimCodes(result)).toContain('EVIDENCE_NOT_EVALUATED_BUDGET');
  });

  it('when every comparison fails because of the provider, the claim says so', async () => {
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: officialFixtures(2),
      comparisonHandler: () => {
        throw new Error('503 service unavailable');
      },
    });
    await expect(pipeline.runInvestigation(CLAIM)).rejects.toThrow(/upstream AI provider errors/);
  });

  it('cancellation stops the investigation instead of producing a misleading report', async () => {
    const controller = new AbortController();
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: officialFixtures(2),
      comparisonHandler: async (fixture) => {
        controller.abort(new Error('client disconnected'));
        return comparisonResponse(fixture);
      },
    });
    await expect(
      pipeline.runInvestigation(CLAIM, { signal: controller.signal, deadlineMs: 60_000 }),
    ).rejects.toBeDefined();
  });
});

describe('Phase 5A.1: framing failure attribution', () => {
  it('an alleged omission with no citations is reported as insufficient evidence, not a rejected quotation', async () => {
    const CLAIM = 'The probe launched in 2021 and reached orbit in 2022.';
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: [
        {
          url: 'https://www.nasa.gov/mission',
          body: 'Mission\nThe probe launched in 2021 and reached orbit in 2022.',
          quote: 'The probe launched in 2021 and reached orbit in 2022.',
          stance: 'SUPPORTS',
        },
      ],
      // The model asserts a material omission but cites nothing
      framingHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies completeness.',
        hasMaterialOmission: true,
        missingContext: 'Some missing baseline.',
        explanation: 'There is an omission.',
        citations: [],
      }),
    });
    const result = await pipeline.runInvestigation(CLAIM);
    const framing = result.statementFraming!;
    expect(framing.framingClassification).toBe('UNDETERMINED'); // still fails closed
    expect(framing.isVerified).toBe(false);
    expect(framing.evidenceOutcome).toBe('INSUFFICIENT_EVIDENCE');
    expect(framing.evidenceOutcome).not.toBe('QUOTE_NOT_IN_SNAPSHOT');
    expect(framing.explanation).toContain('zero citations');
  });

  it('a quotation that really is missing from the snapshot keeps the quotation-rejected outcome', async () => {
    const CLAIM = 'The probe launched in 2021 and reached orbit in 2022.';
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: [
        {
          url: 'https://www.nasa.gov/mission',
          body: 'Mission\nThe probe launched in 2021 and reached orbit in 2022.',
          quote: 'The probe launched in 2021 and reached orbit in 2022.',
          stance: 'SUPPORTS',
        },
      ],
      framingHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies completeness.',
        hasMaterialOmission: true,
        missingContext: 'Some missing baseline.',
        explanation: 'There is an omission.',
        citations: [{ sourceId: '00000000-0000-4000-8000-00000000dead', candidateId: 'C9_9' }],
      }),
    });
    const result = await pipeline.runInvestigation(CLAIM);
    expect(result.statementFraming?.evidenceOutcome).toBe('QUOTE_NOT_IN_SNAPSHOT');
    expect(result.statementFraming?.framingClassification).toBe('UNDETERMINED');
  });
});
// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------
describe('Phase 5A: investigation telemetry', () => {
  const CLAIM = 'The probe launched in 2021 and reached orbit in 2022.';

  it('records stage durations, provider counts, discovery, fetch and comparison outcomes', async () => {
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: [
        {
          url: 'https://www.nasa.gov/mission',
          body: 'Mission\nThe probe launched in 2021 and reached orbit in 2022.',
          quote: 'The probe launched in 2021 and reached orbit in 2022.',
          stance: 'SUPPORTS',
        },
      ],
    });
    const result = await pipeline.runInvestigation(CLAIM);
    const telemetry = result.telemetry!;

    expect(telemetry.schemaVersion).toBe(1);
    expect(Object.keys(telemetry.stageDurationsMs)).toEqual(
      expect.arrayContaining([
        'CLAIM_EXTRACTION',
        'SOURCE_DISCOVERY',
        'EVIDENCE_COLLECTION',
        'CLAIM_SOURCE_COMPARISON',
        'DETERMINISTIC_VERIFICATION',
        'STATEMENT_FRAMING_SYNTHESIS',
        'REPORT_RECONSTRUCTION',
      ]),
    );
    expect(telemetry.provider.physicalAttempts).toBeGreaterThan(0);
    expect(telemetry.provider.logicalOperations).toBeGreaterThanOrEqual(
      telemetry.provider.physicalAttempts,
    );
    expect(telemetry.provider.attemptOutcomes['SUCCESS']).toBeGreaterThan(0);
    expect(telemetry.discovery?.searchesSucceeded).toBeGreaterThan(0);
    expect(telemetry.evidenceCollection?.fetchesSucceeded).toBe(1);
    expect(telemetry.comparisons.successful).toBe(1);
    expect(telemetry.framing.started).toBe(true);
    expect(telemetry.finalStatus).toBe('COMPLETED');
  });

  it('reports the remaining request budget when framing starts', async () => {
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: [
        {
          url: 'https://www.nasa.gov/mission',
          body: 'Mission\nThe probe launched in 2021 and reached orbit in 2022.',
          quote: 'The probe launched in 2021 and reached orbit in 2022.',
          stance: 'SUPPORTS',
        },
      ],
      pipelineOptions: { maxTotalBudget: 19, protectedComparisonBudget: 8, reservedForFraming: 3 },
    });
    const result = await pipeline.runInvestigation(CLAIM);
    const remaining = result.telemetry?.framing.remainingRequestBudgetAtStart;
    expect(remaining).toBeGreaterThanOrEqual(3); // the framing reserve is intact
    expect(remaining).toBeLessThanOrEqual(19);
  });

  it('emits one structured log line and never logs user text, prompts, snapshots or secrets', async () => {
    const SECRET = 'sk-LIVE-SECRET-1234567890';
    const USER_TEXT = 'Patient Jane Q. Roe, SSN 123-45-6789, visited Atlantis in 2031.';
    const SNAPSHOT_PHRASE = 'confidential-snapshot-phrase-zebra';
    const captured: string[] = [];
    for (const method of ['log', 'warn', 'error', 'info'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        captured.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }

    const { pipeline } = harness({
      claims: [USER_TEXT],
      fixtures: [
        {
          url: 'https://www.nasa.gov/atlantis',
          body: `Atlantis\n${SNAPSHOT_PHRASE}. Patient Jane Q. Roe visited Atlantis.`,
          quote: SNAPSHOT_PHRASE,
          stance: 'SUPPORTS',
        },
        {
          url: 'https://www.cdc.gov/atlantis',
          body: `Atlantis\nSecond page ${SNAPSHOT_PHRASE}.`,
          quote: SNAPSHOT_PHRASE,
          stance: 'SUPPORTS',
        },
      ],
      comparisonHandler: (fixture) => {
        if (fixture.url.includes('cdc.gov')) {
          // Provider errors can echo prompts and keys. None of it may reach logs or telemetry.
          throw new Error(`503 upstream failure key=${SECRET} echoed prompt: ${USER_TEXT}`);
        }
        return comparisonResponse(fixture);
      },
      framingHandler: () => {
        throw new Error(`503 framing upstream key=${SECRET} ${USER_TEXT}`);
      },
    });

    const result = await pipeline.runInvestigation(USER_TEXT);

    const telemetryLines = captured.filter((line) => line.includes('INVESTIGATION_TELEMETRY'));
    expect(telemetryLines).toHaveLength(1);

    const everything = [...captured, JSON.stringify(result.telemetry)].join('\n');
    for (const forbidden of [
      SECRET,
      'Jane Q. Roe',
      '123-45-6789',
      SNAPSHOT_PHRASE,
      'echoed prompt',
    ]) {
      expect(everything).not.toContain(forbidden);
    }
    // Telemetry still tells an operator what happened
    expect(result.telemetry?.comparisons.failuresByCategory['PROVIDER_UNAVAILABLE']).toBe(1);
    expect(result.telemetry?.framing.outcome).toBe('PROVIDER_UNAVAILABLE');
  });

  it('emits failure telemetry (category only) when an investigation throws', async () => {
    const captured: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      captured.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { pipeline } = harness({
      claims: [CLAIM],
      fixtures: [
        {
          url: 'https://www.nasa.gov/mission',
          body: 'Mission\nThe probe launched in 2021 and reached orbit in 2022.',
          quote: 'The probe launched in 2021 and reached orbit in 2022.',
          stance: 'SUPPORTS',
        },
      ],
      comparisonHandler: () => {
        throw new Error('503 outage key=sk-LIVE-SECRET-1234567890');
      },
    });
    await expect(pipeline.runInvestigation(CLAIM)).rejects.toBeDefined();
    const line = captured.find((l) => l.includes('INVESTIGATION_TELEMETRY'));
    expect(line).toBeDefined();
    expect(line).toContain('"finalStatus":"FAILED"');
    expect(line).toContain('failureCategory');
    expect(line).not.toContain('sk-LIVE-SECRET');
  });
});

// ---------------------------------------------------------------------------
// Fetch pass-through
// ---------------------------------------------------------------------------
describe('Phase 5A: pipeline passes cancellation and deadlines to search and fetch', () => {
  it('gives every search and fetch the investigation signal', async () => {
    const controller = new AbortController();
    const { pipeline, search, fetch } = harness({
      claims: ['The probe launched in 2021 and reached orbit in 2022.'],
      fixtures: [
        {
          url: 'https://www.nasa.gov/mission',
          body: 'Mission\nThe probe launched in 2021 and reached orbit in 2022.',
          quote: 'The probe launched in 2021 and reached orbit in 2022.',
          stance: 'SUPPORTS',
        },
      ],
    });
    await pipeline.runInvestigation('The probe launched in 2021 and reached orbit in 2022.', {
      signal: controller.signal,
      deadlineMs: 60_000,
    });
    expect(search.recordedQueries.length).toBeGreaterThan(0);
    for (const q of search.recordedQueries) {
      expect(q.options?.signal).toBe(controller.signal);
    }
    expect(fetch.recordedFetches.length).toBeGreaterThan(0);
    for (const f of fetch.recordedFetches) {
      expect(f.options?.signal).toBe(controller.signal);
    }
  });

  it('fetch outcomes are categorized without recording URLs', async () => {
    const urls = [
      'https://www.nasa.gov/ok',
      'https://www.cdc.gov/blocked',
      'https://www.nih.gov/gone',
    ];
    const fetchProvider = new MockContentFetchProvider({
      fetchHandler: (url) => {
        if (url.includes('blocked')) throw new Error('HTTP 403');
        if (url.includes('gone')) {
          const e = new Error('Request timed out after 10000ms');
          e.name = 'FetchTimeoutError';
          throw e;
        }
        return {
          url,
          status: 200,
          contentType: 'text/plain',
          body: 'Mission\nThe probe launched in 2021 and reached orbit in 2022.',
          sha256: 'b'.repeat(64),
          retrievedAt: new Date().toISOString(),
        } satisfies IFetchedContent;
      },
    });
    const { pipeline } = harness({
      claims: ['The probe launched in 2021 and reached orbit in 2022.'],
      fixtures: urls.map((url) => ({
        url,
        body: 'x',
        quote: 'The probe launched in 2021 and reached orbit in 2022.',
        stance: 'SUPPORTS' as const,
      })),
      fetchProvider,
    });
    const result = await pipeline.runInvestigation(
      'The probe launched in 2021 and reached orbit in 2022.',
    );
    const metrics = result.evidenceMetrics!;
    expect(metrics.fetchesAttempted).toBe(3);
    expect(metrics.fetchesSucceeded).toBe(1);
    expect(metrics.fetchesFailed + metrics.fetchesTimedOut).toBe(2);
    expect(result.technicalNotices?.map((n) => n.code)).toContain('FETCH_INCOMPLETE');
    expect(JSON.stringify(result.telemetry)).not.toContain('nasa.gov');
  });

  // Documents that the production fetch provider is the one enforcing SSRF rules for pipeline fetches
  it('uses a fetch provider that blocks private targets by default', async () => {
    const provider = new SafeContentFetchProvider({
      dnsLookupFn: async () => [{ address: '10.1.2.3', family: 4 }],
      fetchFn: (async () => new Response('x')) as typeof fetch,
    });
    await expect(provider.fetchUrl('https://internal.example.org/')).rejects.toThrow(/prohibited/i);
  });
});
