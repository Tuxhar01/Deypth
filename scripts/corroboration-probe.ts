/**
 * One-search diagnostic for a corroboration miss (Phase 5B.2). Charged to the ledger (search).
 *   E2E_ALLOW_LIVE=1 pnpm exec tsx scripts/corroboration-probe.ts "<query>"
 * Prints only registered domains and scheduling priority of the results: no paths, no snippets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { TavilySearchProvider } from '../packages/providers/src';
import { getRegisteredDomain } from '../packages/pipeline/src/policy/registered-domain';
import { priorityOfUrl } from '../packages/pipeline/src/retrieval-scheduling';
import { RequestLedger } from './lib/live-harness';

async function main() {
  if (process.env['E2E_ALLOW_LIVE'] !== '1') throw new Error('refused');
  for (const line of fs
    .readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8')
    .split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && process.env[m[1]!] === undefined && m[2]!.trim())
      process.env[m[1]!] = m[2]!.trim().replace(/^['"]|['"]$/g, '');
  }
  const query = process.argv[2]!;
  const ledger = new RequestLedger(path.resolve(process.cwd(), 'docs/qualification/ledger.json'));
  ledger.charge('e2e', 'tavily', 'search', 'search');
  const results = await new TavilySearchProvider().search(query, 10);
  console.log(
    JSON.stringify(
      results.map((r, i) => ({
        rank: i + 1,
        domain: getRegisteredDomain(r.url),
        priority: priorityOfUrl(r.url),
      })),
    ),
  );
}
main().catch((e) => {
  console.error(e instanceof Error ? e.name : 'Error');
  process.exitCode = 1;
});
