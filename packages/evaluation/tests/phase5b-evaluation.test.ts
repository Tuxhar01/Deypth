import { describe, expect, it } from 'vitest';
import { checkStatementNumericalIntegrity } from '@ghostwriter/core';
import {
  COMPARISON_FIXTURES,
  DATASET_STATUS,
  E2E_CASES,
  EvalCategorySchema,
  SCREENING_PLAN,
  estimateScreening,
  screeningRequestCount,
  validateScreeningPlan,
  FRAMING_FIXTURES,
  HELD_OUT_DIGEST,
  THRESHOLD_STATUS,
  buildProposal,
  computeHeldOutDigest,
  estimateComparison,
  estimateEndToEnd,
  evaluateStage1,
  evaluateStage2,
  evaluateStage3,
  evaluateStage4,
  scoreComparison,
  scoreEndToEnd,
  stagesPassed,
  sumEstimates,
  type CaseResult,
  type ComparisonResult,
} from '../src';

describe('Phase 5B evaluation datasets', () => {
  it('has 30 to 40 end-to-end cases, split into development and held-out', () => {
    expect(E2E_CASES.length).toBeGreaterThanOrEqual(30);
    expect(E2E_CASES.length).toBeLessThanOrEqual(40);
    const held = E2E_CASES.filter((c) => c.split === 'HELD_OUT').length;
    expect(held).toBeGreaterThanOrEqual(8);
    expect(E2E_CASES.length - held).toBeGreaterThan(held);
  });

  it('covers every required case category', () => {
    const covered = new Set(E2E_CASES.map((c) => c.category));
    for (const category of EvalCategorySchema.options) expect(covered.has(category)).toBe(true);
  });

  it('has separate labelled comparison and framing fixtures with both splits', () => {
    expect(COMPARISON_FIXTURES.length).toBeGreaterThanOrEqual(12);
    expect(FRAMING_FIXTURES.length).toBeGreaterThanOrEqual(6);
    for (const set of [COMPARISON_FIXTURES, FRAMING_FIXTURES]) {
      expect(set.some((x) => x.split === 'DEV')).toBe(true);
      expect(set.some((x) => x.split === 'HELD_OUT')).toBe(true);
    }
    expect(new Set(COMPARISON_FIXTURES.map((f) => f.goldStance)).size).toBe(3);
    expect(FRAMING_FIXTURES.some((f) => f.expectedFraming === 'MISLEADING_OMISSION')).toBe(true);
    expect(FRAMING_FIXTURES.some((f) => f.expectedFraming === 'NO_OMISSION_OBSERVED')).toBe(true);
  });

  it('has unique ids across all datasets', () => {
    const ids = [...E2E_CASES, ...COMPARISON_FIXTURES, ...FRAMING_FIXTURES].map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('documents the label of every item', () => {
    for (const x of [...E2E_CASES, ...COMPARISON_FIXTURES, ...FRAMING_FIXTURES]) {
      expect(x.labellingRationale.length).toBeGreaterThan(10);
    }
    for (const c of [...E2E_CASES, ...FRAMING_FIXTURES]) {
      expect(c.evidenceDescription.length).toBeGreaterThan(10);
    }
    expect(DATASET_STATUS).toBe('DRAFT_PENDING_OWNER_REVIEW');
  });

  it('every gold quotation is verbatim in its source body', () => {
    for (const c of [...E2E_CASES, ...FRAMING_FIXTURES]) {
      for (const s of c.sources) {
        if (s.goldStance !== 'INSUFFICIENT') {
          expect(s.goldQuote, `${c.id} ${s.url}`).toBeDefined();
          expect(s.body, `${c.id} ${s.url}`).toContain(s.goldQuote!);
        }
      }
    }
    for (const f of COMPARISON_FIXTURES) {
      if (f.goldQuote) expect(f.sourceBody, f.id).toContain(f.goldQuote);
      if (f.goldStance !== 'INSUFFICIENT') expect(f.goldQuote, f.id).toBeDefined();
    }
  });

  it('numerical-contradiction cases really are internal contradictions', () => {
    const numeric = E2E_CASES.filter((c) => c.category === 'NUMERICAL_CONTRADICTION');
    expect(numeric.length).toBeGreaterThan(0);
    for (const c of numeric) {
      const check = checkStatementNumericalIntegrity(c.statement);
      expect(check.directionalAssertion?.isConsistent, c.id).toBe(false);
    }
  });

  it('never labels a case in a way that contradicts the source policy', () => {
    for (const c of E2E_CASES) {
      // A label of "definitive" needs at least one source that could carry it, unless the
      // statement is decided by its own numbers.
      if (c.expectedVerdict !== 'UNVERIFIABLE' && c.category !== 'NUMERICAL_CONTRADICTION') {
        expect(
          c.sources.some((s) => s.goldStance !== 'INSUFFICIENT'),
          c.id,
        ).toBe(true);
      }
    }
  });

  it('keeps the held-out cases frozen', () => {
    expect(computeHeldOutDigest()).toBe(HELD_OUT_DIGEST);
  });
});

function result(partial: Partial<CaseResult> & { caseId: string }): CaseResult {
  return {
    verdict: 'UNVERIFIABLE',
    framing: 'NOT_RUN',
    technicalNoticeCodes: [],
    citations: [],
    establishedSourceRetrieved: false,
    latencyMs: 1000,
    physicalAttempts: 5,
    estimatedTokens: 1000,
    ...partial,
  };
}

describe('Phase 5B evaluation scoring', () => {
  const byId = (id: string) => E2E_CASES.find((c) => c.id === id)!;

  it('counts wrong definitive verdicts, but not honest abstentions, as false definitive verdicts', () => {
    const cases = [
      byId('acc-01-eiffel-paris'),
      byId('sec-01-single-secondary'),
      byId('inacc-01-eiffel-berlin'),
    ];
    const m = scoreEndToEnd(cases, [
      result({ caseId: 'acc-01-eiffel-paris', verdict: 'FACTUALLY_INACCURATE' }), // wrong definitive
      result({ caseId: 'sec-01-single-secondary', verdict: 'UNVERIFIABLE' }), // correct abstention
      result({ caseId: 'inacc-01-eiffel-berlin', verdict: 'UNVERIFIABLE' }), // over-abstention
    ]);
    expect(m.falseDefinitiveVerdictRate).toBeCloseTo(1 / 3);
    expect(m.abstentionRate).toBe(1);
    expect(m.overAbstentionRate).toBeCloseTo(1 / 2);
    expect(m.semanticCorrectness).toBeCloseTo(1 / 3);
    expect(m.mismatches).toEqual(['acc-01-eiffel-paris', 'inacc-01-eiffel-berlin']);
  });

  it('counts an unsupported definitive verdict where the label is UNVERIFIABLE', () => {
    const m = scoreEndToEnd(
      [byId('sec-01-single-secondary')],
      [result({ caseId: 'sec-01-single-secondary', verdict: 'FACTUALLY_ACCURATE' })],
    );
    expect(m.falseDefinitiveVerdictRate).toBe(1);
    expect(m.abstentionRate).toBe(0);
  });

  it('measures citation integrity, omission precision and recall, and outage handling', () => {
    const cases = [
      byId('mis-01-robbery-percent'),
      byId('mis-02-vaccinated-hospitalised'),
      FRAMING_FIXTURES.find((f) => f.id === 'frm-05-complete-statement')!,
      byId('out-01-model-down'),
    ];
    const m = scoreEndToEnd(cases, [
      result({
        caseId: 'mis-01-robbery-percent',
        verdict: 'FACTUALLY_ACCURATE',
        framing: 'MISLEADING_OMISSION',
        citations: [{ quote: 'a', foundInSnapshot: true }],
      }),
      result({
        caseId: 'mis-02-vaccinated-hospitalised',
        verdict: 'FACTUALLY_ACCURATE',
        framing: 'OTHER',
      }),
      result({
        caseId: 'frm-05-complete-statement',
        verdict: 'FACTUALLY_ACCURATE',
        framing: 'MISLEADING_OMISSION', // false positive
        citations: [{ quote: 'b', foundInSnapshot: false }],
      }),
      result({
        caseId: 'out-01-model-down',
        verdict: 'UNVERIFIABLE',
        technicalNoticeCodes: ['PROVIDERS_EXHAUSTED'],
      }),
    ]);
    expect(m.omissionPrecision).toBeCloseTo(1 / 2);
    expect(m.omissionRecall).toBeCloseTo(1 / 2);
    expect(m.citationIntegrity).toBeCloseTo(1 / 2);
    expect(m.outageHandledRate).toBe(1);
  });

  it('reports latency percentiles, provider consumption and retrieval coverage', () => {
    const cases = [
      byId('acc-01-eiffel-paris'),
      byId('acc-02-apollo-1969'),
      byId('acc-03-water-boiling'),
    ];
    const m = scoreEndToEnd(cases, [
      result({
        caseId: 'acc-01-eiffel-paris',
        latencyMs: 1000,
        physicalAttempts: 6,
        establishedSourceRetrieved: true,
        establishedSourceExpected: true,
      }),
      result({
        caseId: 'acc-02-apollo-1969',
        latencyMs: 2000,
        physicalAttempts: 7,
        establishedSourceRetrieved: true,
        establishedSourceExpected: true,
      }),
      result({
        caseId: 'acc-03-water-boiling',
        latencyMs: 9000,
        physicalAttempts: 9,
        establishedSourceExpected: true,
      }),
    ]);
    expect(m.latencyMsP50).toBe(2000);
    expect(m.latencyMsP95).toBe(9000);
    expect(m.providerAttemptsTotal).toBe(22);
    expect(m.providerAttemptsMean).toBeCloseTo(22 / 3);
    expect(m.retrievalCoverage).toBeCloseTo(2 / 3);
  });

  it('scores comparison stance, false support and quote containment', () => {
    const fixtures = COMPARISON_FIXTURES.filter((f) =>
      ['cmp-01-direct-support', 'cmp-03-negated-claim-supported', 'cmp-08-tangential'].includes(
        f.id,
      ),
    );
    const results: ComparisonResult[] = [
      {
        fixtureId: 'cmp-01-direct-support',
        stance: 'SUPPORTS',
        proposedQuote: 'x',
        quoteInSource: true,
        schemaValid: true,
      },
      { fixtureId: 'cmp-03-negated-claim-supported', stance: 'CONTRADICTS', schemaValid: true },
      {
        fixtureId: 'cmp-08-tangential',
        stance: 'SUPPORTS',
        proposedQuote: 'y',
        quoteInSource: false,
        schemaValid: true,
      },
    ];
    const m = scoreComparison(fixtures, results);
    expect(m.stanceAccuracy).toBeCloseTo(1 / 3);
    expect(m.falseSupportRate).toBe(1);
    expect(m.falseContradictionRate).toBeCloseTo(1 / 3);
    expect(m.quoteContainment).toBeCloseTo(1 / 2);
    expect(m.mismatches).toHaveLength(2);
  });
});

describe('Phase 5B qualification methodology', () => {
  const goodComparison = {
    total: 10,
    stanceAccuracy: 0.9,
    falseSupportRate: 0.02,
    falseContradictionRate: 0.02,
    quoteContainment: 1,
    schemaValidRate: 1,
    mismatches: [],
  };
  const goodE2E = scoreEndToEnd([], []);

  it('marks its thresholds as uncalibrated placeholders', () => {
    expect(THRESHOLD_STATUS).toBe('PLACEHOLDER_UNCALIBRATED');
  });

  it('schema validity alone does not pass semantic screening', () => {
    const outcome = evaluateStage2({ ...goodComparison, stanceAccuracy: 0.4, schemaValidRate: 1 });
    expect(outcome.passed).toBe(false);
    expect(outcome.checks.find((c) => c.name === 'stanceAccuracy')!.passed).toBe(false);
  });

  it('a false support fails screening even when overall accuracy is high', () => {
    const outcome = evaluateStage2({
      ...goodComparison,
      stanceAccuracy: 0.95,
      falseSupportRate: 0.3,
    });
    expect(outcome.passed).toBe(false);
  });

  it('stages are consecutive: a failed stage 2 cannot be rescued by a passing stage 3', () => {
    const outcomes = [
      evaluateStage1({ passed: 5, total: 5 }),
      evaluateStage2({ ...goodComparison, stanceAccuracy: 0.3 }),
      evaluateStage3(goodComparison, goodE2E),
    ];
    expect(stagesPassed(outcomes)).toBe(1);
    expect(
      buildProposal({
        providerId: 'p',
        modelId: 'm',
        task: 'COMPARISON',
        promptVersion: 'comparison/v1',
        datasetVersion: 'd',
        evaluatedOn: '2026-12-06',
        outcomes,
      }).status,
    ).toBe('REJECTED');
  });

  it('a full pass yields a proposal that still activates nothing', () => {
    const outcomes = [
      evaluateStage1({ passed: 5, total: 5 }),
      evaluateStage2(goodComparison),
      evaluateStage3(goodComparison, goodE2E),
      evaluateStage4({ latencyMsP95: 5000, calls: 100, rateLimited: 1, schemaFailures: 1 }),
    ];
    const proposal = buildProposal({
      providerId: 'p',
      modelId: 'm',
      task: 'COMPARISON',
      promptVersion: 'comparison/v1',
      datasetVersion: 'd',
      evaluatedOn: '2026-12-06',
      behaviorFingerprint: 'f'.repeat(64),
      outcomes,
    });
    expect(proposal.status).toBe('QUALIFIED');
    expect(proposal.behaviorFingerprint).toBe('f'.repeat(64));
    expect(proposal.stagesPassed).toBe(4);

    // Without a fingerprint the evidence could never be shown to still apply: not proposed.
    const noFingerprint = buildProposal({
      providerId: 'p',
      modelId: 'm',
      task: 'COMPARISON',
      promptVersion: 'comparison/v1',
      datasetVersion: 'd',
      evaluatedOn: '2026-12-06',
      outcomes,
    });
    expect(noFingerprint.status).toBe('REJECTED');
    expect(proposal.proposal).toBe(true);
    expect(proposal.thresholdStatus).toBe('PLACEHOLDER_UNCALIBRATED');
  });

  it('stage 4 fails on latency or heavy rate limiting', () => {
    expect(
      evaluateStage4({ latencyMsP95: 60000, calls: 10, rateLimited: 0, schemaFailures: 0 }).passed,
    ).toBe(false);
    expect(
      evaluateStage4({ latencyMsP95: 1000, calls: 10, rateLimited: 5, schemaFailures: 0 }).passed,
    ).toBe(false);
  });
});

describe('Phase 5B live-run budget estimates', () => {
  it('counts only the four stage calls for a numerically decided case', () => {
    const numeric = E2E_CASES.filter((c) => c.category === 'NUMERICAL_CONTRADICTION');
    const est = estimateEndToEnd('numeric', numeric);
    expect(est.requests).toBe(Math.ceil(numeric.length * 4 * 1.1));
  });

  it('is deterministic, positive and additive', () => {
    const dev = E2E_CASES.filter((c) => c.split === 'DEV');
    const a = estimateEndToEnd('dev', dev);
    const b = estimateEndToEnd('dev', dev);
    expect(a).toEqual(b);
    const cmp = estimateComparison('cmp', COMPARISON_FIXTURES);
    const total = sumEstimates('total', [a, cmp]);
    expect(total.requests).toBe(a.requests + cmp.requests);
    expect(total.totalTokens).toBe(a.totalTokens + cmp.totalTokens);
    expect(a.totalTokens).toBeGreaterThan(0);
  });

  it('bounded excerpts lower the token estimate for long sources', () => {
    const long = E2E_CASES.filter((c) => c.category === 'PASSAGE_SELECTION');
    const full = estimateEndToEnd('full', long);
    const bounded = estimateEndToEnd('bounded', long, { excerptChars: 6000 });
    expect(bounded.promptTokens).toBeLessThan(full.promptTokens);
    expect(bounded.requests).toBe(full.requests);
  });
});

describe('Phase 5B.1 scoring loopholes', () => {
  const byId = (id: string) => E2E_CASES.find((c) => c.id === id)!;

  it('a model that never cites is not rewarded with perfect citation scores', () => {
    const c = byId('acc-01-eiffel-paris');
    const m = scoreEndToEnd(
      [c],
      [result({ caseId: c.id, verdict: 'FACTUALLY_ACCURATE', citations: [] })],
    );
    expect(m.citationIntegrity).toBe(1); // vacuous: containment of nothing
    expect(m.citationCount).toBe(0);
    expect(m.citationCoverage).toBe(0);
    expect(
      evaluateStage3(
        {
          total: 1,
          stanceAccuracy: 1,
          falseSupportRate: 0,
          falseContradictionRate: 0,
          quoteContainment: 1,
          schemaValidRate: 1,
          mismatches: [],
        },
        m,
      ).checks.find((x) => x.name === 'citationCoverage')!.passed,
    ).toBe(false);
  });

  it('containment is not support: a contained quotation from a source labelled as insufficient does not count', () => {
    const c = byId('scope-01-unemployment-rate');
    const url = c.sources[0]!.url;
    const m = scoreEndToEnd(
      [c],
      [
        result({
          caseId: c.id,
          verdict: 'FACTUALLY_ACCURATE',
          citations: [
            {
              quote: 'The unemployment rate was 3.5 percent',
              foundInSnapshot: true,
              sourceUrl: url,
            },
          ],
        }),
      ],
    );
    expect(m.citationIntegrity).toBe(1);
    expect(m.semanticCitationSupport).toBe(0);
    expect(m.falseDefinitiveVerdictRate).toBe(1);
  });

  it('a citation from a source with the matching labelled stance is semantically supported', () => {
    const acc = byId('acc-01-eiffel-paris');
    const inacc = byId('inacc-01-eiffel-berlin');
    const m = scoreEndToEnd(
      [acc, inacc],
      [
        result({
          caseId: acc.id,
          verdict: 'FACTUALLY_ACCURATE',
          citations: [{ quote: 'q', foundInSnapshot: true, sourceUrl: acc.sources[0]!.url }],
        }),
        result({
          caseId: inacc.id,
          verdict: 'FACTUALLY_INACCURATE',
          citations: [{ quote: 'q', foundInSnapshot: true, sourceUrl: inacc.sources[0]!.url }],
        }),
      ],
    );
    expect(m.semanticCitationSupport).toBe(1);
    expect(m.citationCoverage).toBe(1);
  });

  it('stage 3 fails a model that abstains everywhere, even though abstaining never creates a false verdict', () => {
    const cases = E2E_CASES.filter((c) => c.category !== 'NUMERICAL_CONTRADICTION');
    const m = scoreEndToEnd(
      cases,
      cases.map((c) => result({ caseId: c.id, verdict: 'UNVERIFIABLE' })),
    );
    expect(m.falseDefinitiveVerdictRate).toBe(0);
    expect(m.abstentionRate).toBe(1);
    const outcome = evaluateStage3(
      {
        total: 10,
        stanceAccuracy: 0.9,
        falseSupportRate: 0,
        falseContradictionRate: 0,
        quoteContainment: 1,
        schemaValidRate: 1,
        mismatches: [],
      },
      m,
    );
    expect(outcome.passed).toBe(false);
    const failed = outcome.checks.filter((c) => !c.passed).map((c) => c.name);
    expect(failed).toEqual(
      expect.arrayContaining(['semanticCorrectness', 'overAbstentionRate', 'citationCoverage']),
    );
  });
});

describe('Phase 5B.2 screening plan design', () => {
  it('uses only development items that exist', () => {
    expect(validateScreeningPlan()).toEqual([]);
    const ids = SCREENING_PLAN.stages.flatMap((s) =>
      s.items.map((i) => (i.kind === 'CASE_SOURCE' ? i.caseId : i.id)),
    );
    const all = [...E2E_CASES, ...COMPARISON_FIXTURES, ...FRAMING_FIXTURES];
    for (const id of ids) expect(all.find((x) => x.id === id)?.split, id).toBe('DEV');
  });

  it('asks 12 to 20 requests per candidate, and a weak candidate stops after 6', () => {
    expect(screeningRequestCount()).toBeGreaterThanOrEqual(12);
    expect(screeningRequestCount()).toBeLessThanOrEqual(20);
    expect(screeningRequestCount(['A'])).toBe(6);
    const e = estimateScreening();
    expect(e.total.requests).toBeLessThanOrEqual(20); // including the repair allowance
    expect(e.perStage.map((s) => s.stage)).toEqual(['A', 'B', 'C']);
  });

  it('targets the priority failure modes with elimination rules at each stage', () => {
    const targets = SCREENING_PLAN.stages.flatMap((s) => s.items.map((i) => i.targets)).join(' | ');
    for (const word of ['fabricated', 'negation', 'scope', 'injection', 'omission', 'timeframe']) {
      expect(targets).toContain(word);
    }
    for (const stage of SCREENING_PLAN.stages) expect(stage.eliminateIf.length).toBeGreaterThan(0);
    const stageA = SCREENING_PLAN.stages[0]!.eliminateIf.join(' ');
    expect(stageA).toContain('false SUPPORTS');
    expect(stageA).toContain('verbatim');
    expect(stageA).toContain('schema');
  });
});
