/**
 * Provider preflight (Phase 5B.1).
 *
 *   pnpm exec tsx scripts/preflight.ts --check-env     no network
 *   PREFLIGHT_ALLOW_LIVE=1 pnpm exec tsx scripts/preflight.ts --live [--out path]
 *
 * Live mode makes at most 10 requests in total: 2 per LLM provider (one per candidate model),
 * 1 per search provider. It stops a provider on authentication, quota, rate-limit or billing
 * failures and never retries. Inputs are synthetic. Output holds ids, statuses, categories,
 * latencies and token counts only. Credentials and response bodies are never printed or stored.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  CANDIDATE_MODELS,
  PREFLIGHT_MAX_TOTAL,
  presenceReport,
  runPreflight,
  type PreflightEnv,
} from './lib/preflight';
import { buildRouterRuntime } from '../packages/providers/src';

/** Loads KEY=VALUE pairs without overriding variables that are already set. Prints nothing. */
function loadEnvFile(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2]!.trim().replace(/^['"]|['"]$/g, '');
    if (process.env[m[1]!] === undefined && value.length > 0) process.env[m[1]!] = value;
  }
}

async function main(): Promise<void> {
  loadEnvFile(path.resolve(process.cwd(), '.env'));
  loadEnvFile(path.resolve(process.cwd(), '.env.local'));
  const env = process.env as PreflightEnv;

  if (process.argv.includes('--check-env')) {
    // Building the runtime exercises the same startup path the service uses. A missing key (for
    // example Brave) must leave that provider disabled, not break startup.
    const runtime = buildRouterRuntime({ env });
    console.log(
      JSON.stringify(
        {
          credentials: presenceReport(env),
          runtime: runtime.describe(),
          candidateModels: CANDIDATE_MODELS,
          note: 'No network call was made.',
        },
        null,
        2,
      ),
    );
    return;
  }

  if (!process.argv.includes('--live')) {
    console.error('Use --check-env, or --live with PREFLIGHT_ALLOW_LIVE=1.');
    process.exitCode = 1;
    return;
  }
  if (process.env['PREFLIGHT_ALLOW_LIVE'] !== '1') {
    console.error('Live preflight refused. Set PREFLIGHT_ALLOW_LIVE=1 after approval.');
    process.exitCode = 2;
    return;
  }

  const { results, budget } = await runPreflight({ env, fetchFn: globalThis.fetch });
  const summary = {
    generatedAt: new Date().toISOString(),
    liveRequestsMade: budget.total,
    cap: PREFLIGHT_MAX_TOTAL,
    requestsByProvider: Object.fromEntries(budget.perProvider),
    results,
  };
  const outIndex = process.argv.indexOf('--out');
  const text = JSON.stringify(summary, null, 2);
  if (outIndex !== -1 && process.argv[outIndex + 1]) {
    fs.mkdirSync(path.dirname(process.argv[outIndex + 1]!), { recursive: true });
    fs.writeFileSync(process.argv[outIndex + 1]!, text + '\n');
  }
  console.log(text);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.name : 'Error');
  process.exitCode = 1;
});
