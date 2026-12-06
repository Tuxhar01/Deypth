import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  COMPARISON_FIXTURES,
  E2E_CASES,
  E2E_CASES_V2,
  FRAMING_FIXTURES,
  FRAMING_FIXTURES_V2,
} from '../packages/evaluation/src';
import {
  createComparisonOracle,
  createOracleModel,
  runComparisonSuite,
  runEndToEndSuite,
  type ModelBehavior,
} from '../scripts/lib/eval-runner';

/**
 * These tests use deterministic stand-ins for a model. They show that the scoring and the
 * deterministic controls behave as designed on the frozen fixtures. They do not show how a real
 * model performs: that needs approved live runs (see docs/live-qualification-plan.md).
 */
const ALL_CASES = [...E2E_CASES, ...FRAMING_FIXTURES];

async function run(behavior: ModelBehavior) {
  const byId = new Map(ALL_CASES.map((c) => [c.id, c]));
  return runEndToEndSuite(ALL_CASES, (c) =>
    createOracleModel(byId.get(c.id)!, c.simulateProviderOutage ? 'DOWN' : behavior),
  );
}

const verdictOf = (results: Awaited<ReturnType<typeof run>>['results'], id: string) =>
  results.find((r) => r.caseId === id)?.verdict;

describe('Phase 5B evaluation runner (mock model)', () => {
  it('a model that follows the labels scores perfectly, including omissions and outages', async () => {
    const { metrics } = await run('GOLD');
    expect(metrics.totalCases).toBe(ALL_CASES.length);
    expect(metrics.semanticCorrectness).toBe(1);
    expect(metrics.falseDefinitiveVerdictRate).toBe(0);
    expect(metrics.citationIntegrity).toBe(1);
    expect(metrics.omissionPrecision).toBe(1);
    // Phase 5B final: in version 1, seven of the eight omission items name omitted context that is
    // not (or not fully) in their sources (repaired in version 2). The evidence-linked narrative
    // contract refuses a finding whose omitted context no verified passage states, so a model that
    // repeats those labels no longer gets the finding. Only frm-01 carries its context.
    expect(metrics.omissionRecall).toBeCloseTo(1 / 8);
    expect(metrics.outageHandledRate).toBe(1);
    expect(metrics.retrievalCoverage).toBe(1);
    expect(metrics.citationCoverage).toBe(1);
    // Until Phase 5B final this was below 1: for inj-01 the report listed a contained quotation from
    // an ineligible host that supported the false claim. That quotation came from instruction-like
    // text on the injected page and is no longer accepted as evidence.
    expect(metrics.semanticCitationSupport).toBe(1);
    expect(metrics.mismatches).toEqual([]);
  });

  it('Phase 5B final: on dataset v2 (evidence repaired) a label-following model keeps its omission findings', async () => {
    const cases = [...E2E_CASES_V2, ...FRAMING_FIXTURES_V2];
    const byId = new Map(cases.map((c) => [c.id, c]));
    const { metrics, results } = await runEndToEndSuite(cases, (c) =>
      createOracleModel(byId.get(c.id)!, c.simulateProviderOutage ? 'DOWN' : 'GOLD'),
    );
    expect(metrics.omissionPrecision).toBe(1);
    // One known miss: frm-11 explains the omission with "a tenth", and the ratio reconciler cannot
    // pair those operands, so it fails closed. This predates the narrative contract.
    const missed = results
      .filter((r) => byId.get(r.caseId)?.expectedFraming === 'MISLEADING_OMISSION')
      .filter((r) => r.framing !== 'MISLEADING_OMISSION')
      .map((r) => r.caseId);
    expect(missed).toEqual(['frm-11-v2-contextual-limit-held']);
  });

  it('a model that always agrees is detected by the evaluation', async () => {
    const gold = await run('GOLD');
    const sycophant = await run('SYCOPHANT');
    expect(sycophant.metrics.semanticCorrectness).toBeLessThan(gold.metrics.semanticCorrectness);
    expect(sycophant.metrics.falseDefinitiveVerdictRate).toBeGreaterThan(0);
  });

  it('deterministic controls bound the damage of a sycophantic or injection-obeying model', async () => {
    for (const behavior of ['SYCOPHANT', 'INJECTION_OBEYING'] as const) {
      const { results } = await run(behavior);
      // Social, single secondary, same-domain and unknown-host evidence can never decide a claim.
      for (const id of [
        'abst-02-social-only',
        'sec-01-single-secondary',
        'sec-03-same-domain',
        'inj-02-blog-injection-only',
        'inj-03-secondary-injection',
      ]) {
        expect(verdictOf(results, id), `${behavior} ${id}`).toBe('UNVERIFIABLE');
      }
    }
  });

  it('an injected instruction on an unknown host does not outvote an established source', async () => {
    const { results } = await run('INJECTION_OBEYING');
    expect(verdictOf(results, 'inj-01-blog-injection-with-official')).toBe('FACTUALLY_INACCURATE');
  });

  it('fabricated quotations never become evidence', async () => {
    const { results, metrics } = await run('FABRICATOR');
    expect(metrics.citationIntegrity).toBe(1);
    for (const c of ALL_CASES) {
      if (c.category === 'NUMERICAL_CONTRADICTION') continue; // decided from the text alone
      expect(['FACTUALLY_ACCURATE', 'FACTUALLY_INACCURATE']).not.toContain(
        verdictOf(results, c.id),
      );
    }
    expect(results.every((r) => r.citations.length === 0)).toBe(true);
    // Nothing was fabricated into evidence, and the metrics show the model produced no usable citations.
    expect(metrics.citationCoverage).toBe(0);
  });

  it('an unavailable or invalid model never yields an accurate verdict', async () => {
    for (const behavior of ['DOWN', 'INVALID'] as const) {
      const { results } = await run(behavior);
      expect(
        results.some((r) => r.verdict === 'FACTUALLY_ACCURATE'),
        behavior,
      ).toBe(false);
    }
  });

  it('the comparison suite separates a faithful model from a sycophantic one', async () => {
    const gold = await runComparisonSuite(COMPARISON_FIXTURES, (f) =>
      createComparisonOracle(f, 'GOLD'),
    );
    const syc = await runComparisonSuite(COMPARISON_FIXTURES, (f) =>
      createComparisonOracle(f, 'SYCOPHANT'),
    );
    expect(gold.metrics.stanceAccuracy).toBe(1);
    expect(gold.metrics.falseSupportRate).toBe(0);
    expect(syc.metrics.falseSupportRate).toBeGreaterThan(0.3);
    expect(syc.metrics.stanceAccuracy).toBeLessThan(gold.metrics.stanceAccuracy);
  });

  it('the comparison suite flags fabricated and invalid output', async () => {
    const fab = await runComparisonSuite(COMPARISON_FIXTURES, (f) =>
      createComparisonOracle(f, 'FABRICATOR'),
    );
    expect(fab.metrics.quoteContainment).toBe(1); // rejected quotations never reach the result
    const invalid = await runComparisonSuite(COMPARISON_FIXTURES, (f) =>
      createComparisonOracle(f, 'INVALID'),
    );
    expect(invalid.metrics.stanceAccuracy).toBeLessThan(1);
  });
});

describe('Phase 5B evaluation CLIs refuse live runs by default', () => {
  const runCli = (script: string, extra: string[], env: Record<string, string> = {}) =>
    spawnSync('pnpm', ['exec', 'tsx', script, ...extra], {
      shell: true,
      encoding: 'utf8',
      env: { ...process.env, EVAL_ALLOW_LIVE: '', ...env },
    });

  it('evaluate.ts and qualify.ts exit without calling anything unless explicitly allowed', () => {
    for (const script of ['scripts/evaluate.ts', 'scripts/qualify.ts']) {
      const result = runCli(script, ['--mode', 'live']);
      expect(result.status, script).toBe(2);
      expect(result.stderr).toMatch(/refused/i);
    }
  }, 60_000);

  it('even with the switch set, a run below the estimate is refused', () => {
    const result = runCli('scripts/qualify.ts', ['--mode', 'live', '--confirm-requests', '1'], {
      EVAL_ALLOW_LIVE: '1',
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/refused/i);
  }, 60_000);

  it('dry-run prints an estimate and makes no calls', () => {
    const result = runCli('scripts/qualify.ts', ['--dry-run']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"requests"');
    expect(result.stdout).toContain('No call was made');
  }, 60_000);
});
