import { describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  ProviderBudgetCoordinator,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';
import { countUnevaluatedClaims, deriveInvestigationStatus } from '../src/status';
import { buildTechnicalNotices, isFramingTechnicalFailure } from '../src/technical-notices';

const CLEAN = {
  pipelineHasFailed: false,
  failedComparisons: 0,
  successfulComparisons: 2,
  completedComparisons: 2,
  sourceCount: 1,
  hasSufficientEvidence: true,
  verifiedCitationCount: 2,
  technicalNotices: [],
};

describe('Phase 5B.1 status derivation', () => {
  it('a clean run is COMPLETED', () => {
    expect(deriveInvestigationStatus(CLEAN)).toBe('COMPLETED');
    expect(deriveInvestigationStatus({ ...CLEAN, unevaluatedClaimCount: 0 })).toBe('COMPLETED');
  });

  it('a run in which a claim was never evaluated is not COMPLETED, even with only informational notices', () => {
    const notices = [{ code: 'TIME_RESERVED' as const, message: 'm', count: 1 }];
    expect(deriveInvestigationStatus({ ...CLEAN, technicalNotices: notices })).toBe('COMPLETED');
    expect(
      deriveInvestigationStatus({ ...CLEAN, technicalNotices: notices, unevaluatedClaimCount: 1 }),
    ).toBe('EVALUATION_INCOMPLETE');
  });

  it('keeps the existing precedence for failures and insufficient evidence', () => {
    expect(
      deriveInvestigationStatus({ ...CLEAN, pipelineHasFailed: true, unevaluatedClaimCount: 1 }),
    ).toBe('FAILED');
    expect(
      deriveInvestigationStatus({ ...CLEAN, failedComparisons: 1, unevaluatedClaimCount: 1 }),
    ).toBe('PARTIAL_FAILURE');
    expect(
      deriveInvestigationStatus({
        ...CLEAN,
        hasSufficientEvidence: false,
        unevaluatedClaimCount: 1,
      }),
    ).toBe('INSUFFICIENT_EVIDENCE');
    expect(
      deriveInvestigationStatus({
        ...CLEAN,
        technicalNotices: [{ code: 'DEADLINE_EXHAUSTED', message: 'm' }],
        unevaluatedClaimCount: 1,
      }),
    ).toBe('PARTIAL_FAILURE');
  });

  it('counts only evidence that was never evaluated, not evidence that was found insufficient', () => {
    expect(
      countUnevaluatedClaims([
        { uncertaintyReasons: [{ code: 'EVIDENCE_NOT_EVALUATED_BUDGET' }] },
        { uncertaintyReasons: [{ code: 'EVIDENCE_NOT_EVALUATED_DEADLINE' }] },
        { uncertaintyReasons: [{ code: 'EVIDENCE_NOT_EVALUATED_PROVIDER' }] },
        { uncertaintyReasons: [{ code: 'INSUFFICIENT_EVIDENCE' }] },
        { uncertaintyReasons: [{ code: 'CONFLICTING_EVIDENCE' }] },
        { uncertaintyReasons: [{ code: 'UNCORROBORATED_SECONDARY_SOURCE' }] },
        {},
      ]),
    ).toBe(3);
  });

  it('identifies a technically failed optional framing stage', () => {
    for (const o of [
      'INVESTIGATION_TIMEOUT',
      'PROVIDER_QUOTA_EXCEEDED',
      'PROVIDER_UNAVAILABLE',
      'BUDGET_EXHAUSTED',
    ] as const) {
      expect(isFramingTechnicalFailure(o)).toBe(true);
    }
    for (const o of ['INSUFFICIENT_EVIDENCE', 'PREMISE_INACCURATE', 'UNVERIFIED'] as const) {
      expect(isFramingTechnicalFailure(o)).toBe(false);
    }
    expect(isFramingTechnicalFailure(undefined)).toBe(false);
  });
});

const PAGE = 'https://www.nasa.gov/mission';
const CLAIM_A = 'The Alpha probe launched in 2021.';
const CLAIM_B = 'The Beta probe reached orbit in 2022.';
const BODY = `Mission\n${CLAIM_A} ${CLAIM_B}`;

function comparison(quote: string) {
  return {
    proposedQuote: quote,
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
    divergenceNotes: 'Direct.',
  };
}

function build(coordinator?: ProviderBudgetCoordinator) {
  const llm = new MockLLMProvider({
    structuredHandler: (prompt: string) => {
      if (prompt.includes('extract atomic, verifiable factual claims')) {
        return { claims: [{ claimText: CLAIM_A }, { claimText: CLAIM_B }] };
      }
      if (prompt.includes('missing contextual dimensions')) return { queries: [] };
      if (prompt.includes('forensic evidence comparison agent')) {
        return comparison(prompt.includes(`Claim: "${CLAIM_A}"`) ? CLAIM_A : CLAIM_B);
      }
      if (prompt.includes('epistemological framing analyst')) {
        return {
          proposedFraming: 'ACCURATELY_FRAMED',
          materialImplication: 'None.',
          hasMaterialOmission: false,
          explanation: 'None.',
        };
      }
      return {};
    },
  });
  return new InvestigationPipeline({
    llmProvider: llm,
    searchProvider: new MockSearchProvider({
      defaultResults: [{ title: 't', url: PAGE, snippet: '' }],
    }),
    fetchProvider: new MockContentFetchProvider({ urlMap: { [PAGE]: { body: BODY } } }),
    budgetCoordinator: coordinator,
  });
}

describe('Phase 5B.1 status, coverage and claim uncertainty stay distinct', () => {
  it('a run with every claim evaluated is COMPLETED and coverage is complete', async () => {
    const result = await build().runInvestigation(`${CLAIM_A} ${CLAIM_B}`);
    expect(result.report.claims.every((c) => c.factualStatus === 'FACTUALLY_ACCURATE')).toBe(true);
    expect(result.report.evidenceCoverage?.unevaluatedClaims).toBe(0);
    expect(result.report.evidenceCoverage?.framingEvaluated).toBe(true);
    expect(result.report.evidenceCoverage?.isComplete).toBe(true);
    expect(result.telemetry?.finalStatus).toBe('COMPLETED');
  });

  it('a claim skipped by a request reservation makes the run incomplete, not completed', async () => {
    // Enough budget for the preliminary calls, one comparison and framing, but not for both comparisons.
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 6,
      protectedComparisonBudget: 0,
      reservedForFraming: 1,
      minIntervalMs: 0,
      maxRetries: 0,
    });
    const result = await build(coordinator).runInvestigation(`${CLAIM_A} ${CLAIM_B}`);

    const reasons = result.report.claims.map((c) =>
      (c.uncertaintyReasons ?? []).map((r) => r.code),
    );
    const unevaluated = reasons.filter((r) => r.includes('EVIDENCE_NOT_EVALUATED_BUDGET'));
    expect(unevaluated).toHaveLength(1);

    // Execution status, coverage and claim-level uncertainty each say so, and they agree.
    expect(result.telemetry?.finalStatus).toBe('EVALUATION_INCOMPLETE');
    expect(result.report.evidenceCoverage?.unevaluatedClaims).toBe(1);
    expect(result.report.evidenceCoverage?.isComplete).toBe(false);
    expect(result.technicalNotices?.map((n) => n.code)).toContain('BUDGET_RESERVED');
    // The evaluated claim keeps its verdict. The skipped one is not turned into a verdict.
    const statuses = result.report.claims.map((c) => c.factualStatus).sort();
    expect(statuses).toEqual(['FACTUALLY_ACCURATE', 'UNVERIFIABLE']);
    // The run itself did not fail.
    expect(result.pipelineRun.hasFailed).toBe(false);
  });

  it('a failed optional framing stage is reported as such without failing the run', async () => {
    const notices = buildTechnicalNotices({ framingOutcome: 'PROVIDER_UNAVAILABLE' });
    expect(notices.map((n) => n.code)).toContain('PROVIDER_UNAVAILABLE');
    expect(isFramingTechnicalFailure('PROVIDER_UNAVAILABLE')).toBe(true);
  });
});
