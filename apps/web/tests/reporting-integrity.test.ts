import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InvestigationPipeline } from '@ghostwriter/pipeline';
import {
  InvestigationTimeoutError,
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
  resetClientThrottleForTesting,
  resetProcessAllowanceForTesting,
} from '../src/lib/investigation-service';
import { formatInvestigationSummaryText } from '../src/components/InvestigationSummary';
import { GET as getHealth } from '../src/app/api/health/route';

const OFFICIAL_URL = 'https://science.nasa.gov/mission/webb/';
const OFFICIAL_BODY =
  'NASA\nThe James Webb Space Telescope was launched on December 25, 2021 from French Guiana.';
const BLOG_URL = 'https://paint-blog.example.net/webb';
const BLOG_BODY = 'Blog\nThe telescope was gold plated in 2001 according to this blog post.';

const CLAIM_A = 'The James Webb Space Telescope launched on December 25, 2021.';
const CLAIM_B = 'The telescope was gold plated in 2001.';

const supports = (quote: string) => ({
  proposedQuote: quote,
  stance: 'SUPPORTS',
  relevance: 'DIRECTLY_RELEVANT',
  entityAlignment: 'EXACT_MATCH',
  predicateRelation: 'EQUIVALENT',
  temporalAlignment: 'EXACT_OR_CONTAINED',
  modality: 'FACTUAL_HISTORICAL',
  evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
  contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
  quoteSubstantiatesStance: true,
  divergenceNotes: 'Direct statement.',
});

function buildPipeline(options: {
  framingHandler?: (prompt: string) => unknown;
  comparisonHandler?: (prompt: string) => unknown;
}) {
  const llm = new MockLLMProvider({
    structuredHandler: (prompt: string) => {
      if (prompt.includes('extract atomic, verifiable factual claims')) {
        return { claims: [{ claimText: CLAIM_A }, { claimText: CLAIM_B }] };
      }
      if (prompt.includes('forensic evidence comparison agent')) {
        if (options.comparisonHandler) return options.comparisonHandler(prompt);
        const claimText = /Claim: "([^"]*)"/.exec(prompt)?.[1] ?? '';
        if (claimText.includes('launched') && prompt.includes(OFFICIAL_URL)) {
          return supports('The James Webb Space Telescope was launched on December 25, 2021');
        }
        if (claimText.includes('gold') && prompt.includes(BLOG_URL)) {
          return supports('The telescope was gold plated in 2001');
        }
        return { stance: 'INSUFFICIENT', quoteSubstantiatesStance: false };
      }
      if (prompt.includes('epistemological framing analyst')) {
        return options.framingHandler ? options.framingHandler(prompt) : {};
      }
      return {};
    },
  });
  return new InvestigationPipeline({
    llmProvider: llm,
    searchProvider: new MockSearchProvider({
      defaultResults: [
        { title: 'Official', url: OFFICIAL_URL, snippet: 's' },
        { title: 'Blog', url: BLOG_URL, snippet: 's' },
      ],
    }),
    fetchProvider: new MockContentFetchProvider({
      urlMap: {
        [OFFICIAL_URL]: { body: OFFICIAL_BODY },
        [BLOG_URL]: { body: BLOG_BODY },
      },
    }),
  });
}

async function run(pipeline: InvestigationPipeline, requestId: string) {
  return executeInvestigationRequest(
    JSON.stringify({ text: `${CLAIM_A} ${CLAIM_B}` }),
    'application/json',
    requestId,
    { pipeline },
  );
}

describe('Phase 5A: API, UI and clipboard reports agree and are honest about completeness', () => {
  beforeEach(() => {
    resetConcurrencyForTesting();
    resetClientThrottleForTesting();
    resetProcessAllowanceForTesting();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('moves claim-specific uncertainty onto the claim and keeps it out of the investigation notes', async () => {
    const res = await run(buildPipeline({}), 'p5a-claim-notes');
    expect(res.status).toBe(200);
    const body = res.body as InvestigationResponse;
    expect(InvestigationResponseSchema.safeParse(body).success).toBe(true);

    const accurate = body.claims.find((c) => c.claimText === CLAIM_A)!;
    const unverifiable = body.claims.find((c) => c.claimText === CLAIM_B)!;
    expect(accurate.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(unverifiable.factualStatus).toBe('UNVERIFIABLE');
    expect(unverifiable.uncertaintyReasons?.map((r) => r.code)).toContain(
      'INELIGIBLE_SOURCES_ONLY',
    );
    // The accurate claim does not inherit the other claim's reason (it may have its own, such as undated sources)
    expect(accurate.uncertaintyReasons?.map((r) => r.code) ?? []).not.toContain(
      'INELIGIBLE_SOURCES_ONLY',
    );

    // The old defect: a note about ONE claim appeared as an investigation-wide statement
    expect(body.uncertaintyNotes ?? '').not.toContain('solely from unverified');
  });

  it('an optional framing timeout yields a valid partial report, not a clean completion', async () => {
    const res = await run(
      buildPipeline({
        framingHandler: () => {
          throw new InvestigationTimeoutError('deadline');
        },
      }),
      'p5a-framing-timeout',
    );
    expect(res.status).toBe(200);
    const body = res.body as InvestigationResponse;

    expect(body.status).toBe('PARTIAL_FAILURE');
    expect(body.statementFraming?.evidenceOutcome).toBe('INVESTIGATION_TIMEOUT');
    expect(body.technicalNotices?.map((n) => n.code)).toContain('DEADLINE_EXHAUSTED');
    // Atomic verdicts and verified citations survive
    expect(body.claims.find((c) => c.claimText === CLAIM_A)?.factualStatus).toBe(
      'FACTUALLY_ACCURATE',
    );
    expect(body.citations.length).toBeGreaterThan(0);
    expect(InvestigationResponseSchema.safeParse(body).success).toBe(true);
  });

  it('distinguishes provider unavailability from timeout in the API response', async () => {
    const providerDown = (await run(
      buildPipeline({
        framingHandler: () => {
          throw new Error('503 Service Unavailable');
        },
      }),
      'p5a-provider-down',
    )) as { body: InvestigationResponse };
    expect(providerDown.body.statementFraming?.evidenceOutcome).toBe('PROVIDER_UNAVAILABLE');
    expect(providerDown.body.technicalNotices?.map((n) => n.code)).toContain(
      'PROVIDER_UNAVAILABLE',
    );
    expect(providerDown.body.technicalNotices?.map((n) => n.code)).not.toContain(
      'DEADLINE_EXHAUSTED',
    );
  });

  it('the clipboard report carries the same status, notices and per-claim reasons as the API', async () => {
    const res = await run(
      buildPipeline({
        framingHandler: () => {
          throw new InvestigationTimeoutError('deadline');
        },
      }),
      'p5a-clipboard',
    );
    const body = res.body as InvestigationResponse;
    const text = formatInvestigationSummaryText(body);

    expect(text).toContain(`Status: ${body.status}`);
    for (const notice of body.technicalNotices ?? []) {
      expect(text).toContain(`Technical Notice (${notice.code}): ${notice.message}`);
    }
    // Claim numbering in the clipboard matches the 1-based numbering the UI renders
    const unverifiableIndex = body.claims.findIndex((c) => c.claimText === CLAIM_B);
    expect(unverifiableIndex).toBeGreaterThanOrEqual(0);
    expect(text).toContain(`Claim #${unverifiableIndex + 1} Uncertainty (INELIGIBLE_SOURCES_ONLY)`);
    // An incomplete investigation is never described as exhaustive
    expect(text).toContain('Investigation Completeness: Incomplete');
  });

  it('reports coverage, deadline skips and completeness consistently', async () => {
    const res = await run(buildPipeline({}), 'p5a-coverage');
    const body = res.body as InvestigationResponse;
    const coverage = body.evidenceCoverage!;
    expect(typeof coverage.isComplete).toBe('boolean');
    expect(coverage.deadlineSkippedComparisons ?? 0).toBeGreaterThanOrEqual(0);
    expect(coverage.skippedComparisons).toBeGreaterThanOrEqual(
      (coverage.deadlineSkippedComparisons ?? 0) + (coverage.budgetSkippedComparisons ?? 0),
    );
  });

  it('never logs or returns provider error text when every comparison fails', async () => {
    const SECRET = 'sk-LIVE-SECRET-ABCDEF123456';
    const logged: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }
    const res = await run(
      buildPipeline({
        comparisonHandler: () => {
          throw new Error(`503 upstream outage key=${SECRET}`);
        },
      }),
      'p5a-no-leak',
    );
    expect(res.status).toBe(503);
    const body = res.body as InvestigationErrorResponse;
    expect(JSON.stringify(body)).not.toContain(SECRET);
    expect(logged.join('\n')).not.toContain(SECRET);
  });
});

describe('Phase 5A.1: API error responses never carry provider output or submitted text', () => {
  beforeEach(() => {
    resetConcurrencyForTesting();
    resetClientThrottleForTesting();
    resetProcessAllowanceForTesting();
  });

  const SECRET = 'sk-LIVE-SECRET-ZZZ987654';
  const USER_TEXT = 'Patient Jane Q. Roe, SSN 123-45-6789';

  /** A pipeline that reports a failed run whose stage message echoes secrets and user text. */
  function failedRunPipeline(message: string): InvestigationPipeline {
    return {
      runInvestigation: async () => ({
        investigationId: '00000000-0000-4000-8000-000000000001',
        statement: USER_TEXT,
        pipelineRun: {
          id: '00000000-0000-4000-8000-000000000002',
          investigationId: '00000000-0000-4000-8000-000000000001',
          stageHistory: [],
          isCompleted: false,
          hasFailed: true,
          fatalError: {
            stage: 'CLAIM_SOURCE_COMPARISON',
            errorCode: 'STAGE_EXECUTION_FAILED',
            errorMessage: message,
            isRetryable: false,
            occurredAt: new Date().toISOString(),
          },
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      }),
    } as unknown as InvestigationPipeline;
  }

  for (const [label, message, expectedStatus] of [
    [
      'upstream-style failure',
      `503 upstream outage key=${SECRET} while processing ${USER_TEXT}`,
      503,
    ],
    ['internal failure', `TypeError: cannot read ${USER_TEXT} using ${SECRET}`, 500],
  ] as const) {
    it(`a failed run (${label}) returns static text`, async () => {
      const logged: string[] = [];
      for (const m of ['log', 'warn', 'error'] as const) {
        vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
          logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
        });
      }
      const res = await executeInvestigationRequest(
        JSON.stringify({ text: 'The probe reached orbit in 2022.' }),
        'application/json',
        'p5a1-static-error',
        { pipeline: failedRunPipeline(message) },
      );
      expect(res.status).toBe(expectedStatus);
      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain(SECRET);
      expect(serialized).not.toContain('Jane Q. Roe');
      expect(serialized).not.toContain('123-45-6789');
      expect(logged.join('\n')).not.toContain(SECRET);
      expect(logged.join('\n')).not.toContain('Jane Q. Roe');
    });
  }

  it('exception paths return static text and never echo thrown messages', async () => {
    const throwing = {
      runInvestigation: async () => {
        throw new Error(`boom key=${SECRET} text=${USER_TEXT}`);
      },
    } as unknown as InvestigationPipeline;
    const res = await executeInvestigationRequest(
      JSON.stringify({ text: 'The probe reached orbit in 2022.' }),
      'application/json',
      'p5a1-thrown',
      { pipeline: throwing },
    );
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    expect(JSON.stringify(res.body)).not.toContain('Jane Q. Roe');
  });
});
describe('Phase 5A: health endpoint exposes deployment identity safely', () => {
  const original = { ...process.env };
  afterEach(() => {
    for (const key of ['RENDER_GIT_COMMIT', 'GIT_COMMIT', 'SOURCE_VERSION']) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });

  it('reports the deployed commit when the platform provides a valid hash', async () => {
    process.env['RENDER_GIT_COMMIT'] = '7f56918abaa91f538471133170cbe4716f1c9560';
    const data = await (await getHealth()).json();
    expect(data.commit).toBe('7f56918abaa91f538471133170cbe4716f1c9560');
  });

  it('reports null when the commit is unavailable or not a hash', async () => {
    delete process.env['RENDER_GIT_COMMIT'];
    delete process.env['GIT_COMMIT'];
    delete process.env['SOURCE_VERSION'];
    expect((await (await getHealth()).json()).commit).toBeNull();

    process.env['RENDER_GIT_COMMIT'] = 'sk-live-secret-value';
    const data = await (await getHealth()).json();
    expect(data.commit).toBeNull();
    expect(JSON.stringify(data)).not.toContain('sk-live');
  });
});
