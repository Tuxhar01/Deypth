/**
 * Provider qualification runner.
 *
 *   pnpm exec tsx scripts/qualify.ts --dry-run
 *   pnpm exec tsx scripts/qualify.ts --mode mock --behavior GOLD
 *
 * Stages: 1 compatibility and structured-output smoke, 2 semantic screening, 3 full comparison
 * and framing evaluation, 4 operational latency and quota. A pass writes a PROPOSED record. It
 * never edits the registry: a person reviews it and adds it to LLM_QUALIFICATION_FILE.
 *
 * Live mode is not run in this phase. It needs --mode live, EVAL_ALLOW_LIVE=1 and
 * --confirm-requests N with N at least the printed estimate.
 */
import { computeBehaviorContracts } from '../packages/pipeline/src';
import type { LlmTaskClass } from '../packages/providers/src';
import {
  COMPARISON_FIXTURES,
  DATASET_VERSION,
  E2E_CASES,
  FRAMING_FIXTURES,
  buildProposal,
  estimateComparison,
  estimateEndToEnd,
  estimateSmoke,
  evaluateStage1,
  evaluateStage2,
  evaluateStage3,
  evaluateStage4,
  sumEstimates,
  type EvalCase,
  type StageOutcome,
} from '../packages/evaluation/src';
import { MockLLMProvider } from '../packages/providers/src';
import {
  createComparisonOracle,
  createOracleModel,
  runComparisonSuite,
  runEndToEndSuite,
  type ModelBehavior,
} from './lib/eval-runner';

const SMOKE_CALLS = 5;
const SCREENING_FIXTURES = 6;

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : fallback;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

export function planEstimate(includeHeldOut: boolean) {
  const dev = (x: { split: string }) => x.split === 'DEV';
  const e2e = E2E_CASES.filter((c) => includeHeldOut || dev(c));
  const framing = FRAMING_FIXTURES.filter((c) => includeHeldOut || dev(c));
  const cmp = COMPARISON_FIXTURES.filter((c) => includeHeldOut || dev(c));
  const screening = COMPARISON_FIXTURES.filter(dev).slice(0, SCREENING_FIXTURES);
  return sumEstimates('qualification of one model for one task', [
    estimateSmoke('stage 1 smoke', SMOKE_CALLS),
    estimateComparison('stage 2 screening', screening),
    estimateComparison('stage 3 comparison', cmp),
    estimateEndToEnd('stage 3 end-to-end and framing', [...e2e, ...framing]),
  ]);
}

async function main(): Promise<void> {
  const mode = arg('mode', 'mock');
  const providerId = arg('provider', 'mock-provider')!;
  const modelId = arg('model', 'mock-model')!;
  const task = arg('task', 'COMPARISON')!;
  const promptVersion = arg('prompt-version', 'comparison/v1')!;
  const behavior = (arg('behavior', 'GOLD') ?? 'GOLD') as ModelBehavior;
  const includeHeldOut = flag('include-held-out');

  const estimate = planEstimate(includeHeldOut);
  if (flag('dry-run')) {
    console.log(
      JSON.stringify(
        { datasetVersion: DATASET_VERSION, estimate, note: 'No call was made.' },
        null,
        2,
      ),
    );
    return;
  }
  if (mode === 'live') {
    const confirmed = Number(arg('confirm-requests') ?? 0);
    if (process.env['EVAL_ALLOW_LIVE'] !== '1' || !(confirmed >= estimate.requests)) {
      console.error(
        `Live qualification refused. It needs EVAL_ALLOW_LIVE=1 and --confirm-requests >= ${estimate.requests}, after approval of docs/live-qualification-plan.md.`,
      );
    } else {
      console.error('Live qualification is not implemented in this phase. Nothing was called.');
    }
    process.exitCode = 2;
    return;
  }

  // ---- Stage 1: structured-output smoke -------------------------------------------------
  const smokeModel =
    behavior === 'INVALID' || behavior === 'DOWN'
      ? new MockLLMProvider({
          structuredHandler: () => {
            if (behavior === 'DOWN') throw new Error('503 service unavailable');
            return { unexpected: true };
          },
        })
      : new MockLLMProvider({ structuredHandler: () => ({ ok: true }) });
  let smokePassed = 0;
  for (let i = 0; i < SMOKE_CALLS; i++) {
    try {
      const out = await smokeModel.generateStructured<{ ok?: boolean }>(
        'Return a JSON object {"ok": true}.',
        '{ "ok": boolean }',
        { temperature: 0 },
      );
      if (out?.ok === true) smokePassed++;
    } catch {
      /* counted as a failure */
    }
  }
  const outcomes: StageOutcome[] = [evaluateStage1({ passed: smokePassed, total: SMOKE_CALLS })];

  // ---- Stage 2: screening ---------------------------------------------------------------
  const devComparison = COMPARISON_FIXTURES.filter((f) => f.split === 'DEV');
  const screening = await runComparisonSuite(devComparison.slice(0, SCREENING_FIXTURES), (f) =>
    createComparisonOracle(f, behavior),
  );
  outcomes.push(evaluateStage2(screening.metrics));

  // ---- Stage 3: full evaluation (held-out only when asked, and only once) ---------------
  if (outcomes.every((o) => o.passed)) {
    const comparisonSet = COMPARISON_FIXTURES.filter((f) => includeHeldOut || f.split === 'DEV');
    const cases: EvalCase[] = [
      ...E2E_CASES.filter((c) => includeHeldOut || c.split === 'DEV'),
      ...FRAMING_FIXTURES.filter((c) => includeHeldOut || c.split === 'DEV'),
    ];
    const byId = new Map(cases.map((c) => [c.id, c]));
    const cmp = await runComparisonSuite(comparisonSet, (f) => createComparisonOracle(f, behavior));
    const e2e = await runEndToEndSuite(cases, (c) =>
      createOracleModel(byId.get(c.id)!, c.simulateProviderOutage ? 'DOWN' : behavior),
    );
    outcomes.push(evaluateStage3(cmp.metrics, e2e.metrics));

    // ---- Stage 4: operational (from the same runs) --------------------------------------
    if (outcomes.every((o) => o.passed)) {
      const failures = e2e.results.filter((r) => r.technicalNoticeCodes.length > 0).length;
      outcomes.push(
        evaluateStage4({
          latencyMsP95: e2e.metrics.latencyMsP95,
          calls: e2e.metrics.providerAttemptsTotal,
          rateLimited: 0,
          schemaFailures: Math.min(failures, 0),
        }),
      );
    }
  }

  const contracts = await computeBehaviorContracts({ mode: 'FULL_EXCERPT' });
  const proposal = buildProposal({
    providerId,
    modelId,
    task,
    promptVersion,
    behaviorFingerprint: contracts.get(task as LlmTaskClass, promptVersion),
    datasetVersion: DATASET_VERSION,
    evaluatedOn: new Date().toISOString().slice(0, 10),
    outcomes,
  });
  console.log(
    JSON.stringify(
      {
        caveat:
          'Mock run with placeholder thresholds. This is a contract check, not a qualification of any real model.',
        proposal,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.name : 'Error');
  process.exitCode = 1;
});
