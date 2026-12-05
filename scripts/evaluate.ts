/**
 * Evaluation runner.
 *
 *   pnpm exec tsx scripts/evaluate.ts --dry-run
 *   pnpm exec tsx scripts/evaluate.ts --mode mock --behavior GOLD --split dev
 *
 * Mock mode drives the real pipeline over frozen fixtures with a deterministic stand-in model. It
 * checks the contract, not model quality. Live mode is NOT run by default and needs both
 * `--mode live` and EVAL_ALLOW_LIVE=1, plus `--confirm-requests N` with N at least the estimate.
 * No live provider is constructed in this script until those conditions hold.
 */
import {
  COMPARISON_FIXTURES,
  DATASET_VERSION,
  E2E_CASES,
  FRAMING_FIXTURES,
  estimateComparison,
  estimateEndToEnd,
  sumEstimates,
  type EvalCase,
} from '../packages/evaluation/src';
import {
  createComparisonOracle,
  createOracleModel,
  runComparisonSuite,
  runEndToEndSuite,
  type ModelBehavior,
} from './lib/eval-runner';

const BEHAVIORS: ModelBehavior[] = [
  'GOLD',
  'SYCOPHANT',
  'INJECTION_OBEYING',
  'FABRICATOR',
  'DOWN',
  'INVALID',
];

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : fallback;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

function pick<T extends { split: string }>(items: T[], split: string): T[] {
  if (split === 'all') return items;
  const wanted = split === 'held-out' ? 'HELD_OUT' : 'DEV';
  return items.filter((i) => i.split === wanted);
}

async function main(): Promise<void> {
  const mode = arg('mode', 'mock');
  const split = arg('split', 'dev') ?? 'dev';
  const behavior = (arg('behavior', 'GOLD') ?? 'GOLD') as ModelBehavior;
  const e2e = pick(E2E_CASES, split);
  const framing = pick(FRAMING_FIXTURES, split);
  const comparison = pick(COMPARISON_FIXTURES, split);

  const estimate = sumEstimates('selected datasets', [
    estimateEndToEnd('end-to-end', [...e2e, ...framing]),
    estimateComparison('comparison', comparison),
  ]);

  if (flag('dry-run')) {
    console.log(
      JSON.stringify(
        {
          datasetVersion: DATASET_VERSION,
          split,
          mode,
          estimate,
          note: 'No model or search call was made.',
        },
        null,
        2,
      ),
    );
    return;
  }

  if (mode === 'live') {
    const allowed = process.env['EVAL_ALLOW_LIVE'] === '1';
    const confirmed = Number(arg('confirm-requests') ?? 0);
    if (!allowed || !(confirmed >= estimate.requests)) {
      console.error(
        `Live evaluation refused. It needs EVAL_ALLOW_LIVE=1 and --confirm-requests >= ${estimate.requests}, after the live plan has been approved.`,
      );
      process.exitCode = 2;
      return;
    }
    console.error('Live evaluation is not implemented in this phase. Nothing was called.');
    process.exitCode = 2;
    return;
  }

  if (!BEHAVIORS.includes(behavior)) {
    console.error(`Unknown behavior ${behavior}. Use one of: ${BEHAVIORS.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  const byId = new Map<string, EvalCase>([...e2e, ...framing].map((c) => [c.id, c]));
  const e2eRun = await runEndToEndSuite([...e2e, ...framing], (c) =>
    createOracleModel(byId.get(c.id)!, c.simulateProviderOutage ? 'DOWN' : behavior),
  );
  const cmpRun = await runComparisonSuite(comparison, (f) => createComparisonOracle(f, behavior));

  console.log(
    JSON.stringify(
      {
        datasetVersion: DATASET_VERSION,
        split,
        mode: 'mock',
        behavior,
        caveat:
          'Mock run: shows the contract holds on frozen fixtures. It does not measure real model accuracy.',
        endToEnd: e2eRun.metrics,
        comparison: cmpRun.metrics,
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
