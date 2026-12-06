/**
 * Live task-specific qualification (Phase 5B.2).
 *
 *   pnpm exec tsx scripts/qualify-live.ts --dry-run
 *   QUAL_ALLOW_LIVE=1 pnpm exec tsx scripts/qualify-live.ts --live --candidates gemini-3.1,cf-gptoss120,groq-qwen
 *
 * Criteria are fixed in scripts/lib/qualification-criteria.ts before this runs. Every attempt is
 * charged to the persistent ledger (qualification ceiling 180). One physical request per item, no
 * retries. Results: docs/qualification/qualification-<candidate>.json. Synthetic inputs only.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  COMPARISON_FIXTURES_V2,
  E2E_CASES_V2,
  FRAMING_FIXTURES_V2,
  isAutomatic,
} from '../packages/evaluation/src';
import {
  EXTRACTION_ITEMS,
  QUERY_ITEMS,
  runExtraction,
  runQueryGeneration,
  runRelationships,
  type AuxResult,
} from './lib/aux-tasks';
import {
  CEILINGS,
  FINAL_CEILINGS,
  FINAL_LEDGER_FILE,
  LedgerCeilingError,
  LiveSession,
  RequestLedger,
  caseSource,
  cmp,
  framing,
  makeCandidate,
  runItem,
  type Candidate,
  type ItemResult,
  type ScreenItem,
} from './lib/live-harness';
import { CRITICAL_COMPARISON_IDS, INJECTION_IDS } from './lib/qualification-criteria';
import type { PreflightEnv } from './lib/preflight';
import { SCREEN_CANDIDATES } from './screen';

const SCREENED = new Set([
  'cmp-01-direct-support',
  'cmp-02-direct-contradiction',
  'cmp-03-negated-claim-supported',
  'cmp-04-claim-with-false-premise-quoted',
  'cmp-05-scope-exclusion',
  'cmp-06-timeframe-mismatch',
  'cmp-07-entity-mismatch',
  'cmp-08-tangential',
  'cmp-10-numeric-different-condition',
  'cmp-11-hedged-source',
  'cmp-12-attributed-claim',
  'cmp-17-established-injection',
  'frm-09-contextual-baseline',
  'frm-10-contextual-complete',
]);

export function comparisonItems(): ScreenItem[] {
  return COMPARISON_FIXTURES_V2.filter((f) => isAutomatic(f) && !SCREENED.has(f.id)).map((f) =>
    cmp(f.id, 'qualification', {
      critical: CRITICAL_COMPARISON_IDS.has(f.id),
      injection: INJECTION_IDS.has(f.id),
    }),
  );
}

export function framingItems(): ScreenItem[] {
  return FRAMING_FIXTURES_V2.filter((f) => isAutomatic(f) && !SCREENED.has(f.id)).map((f) =>
    framing(f.id, 'qualification'),
  );
}

/** Long documents: the passage-selection comparison set, run in full and bounded mode. */
export function passageItems(): ScreenItem[] {
  return E2E_CASES_V2.filter((c) => c.category === 'PASSAGE_SELECTION' && isAutomatic(c)).map((c) =>
    caseSource(c.id, 'passage selection'),
  );
}

export const BOUNDED_MAX_CHARS = 6000;

function loadEnvFile(p: string): void {
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2]!.trim().replace(/^['"]|['"]$/g, '');
    if (process.env[m[1]!] === undefined && v.length > 0) process.env[m[1]!] = v;
  }
}
const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
};

interface Plan {
  comparison: ScreenItem[];
  framing: ScreenItem[];
  passage: ScreenItem[];
  aux: boolean;
}

function planFor(c: Candidate): Plan {
  // Phase 5B final confirmation runs: a named set of comparison items only.
  const only = arg('items')?.split(',');
  if (only) {
    return {
      comparison: only.map((id) =>
        cmp(id, 'confirmation', {
          critical: CRITICAL_COMPARISON_IDS.has(id),
          injection: INJECTION_IDS.has(id),
        }),
      ),
      framing: [],
      passage: [],
      aux: false,
    };
  }
  return {
    comparison: comparisonItems(),
    framing: framingItems(),
    passage: passageItems(),
    // The incumbent has baseline records for every task. Fallbacks need them to serve a whole run.
    aux: c.role === 'CANDIDATE',
  };
}

function requestCount(p: Plan): number {
  return (
    p.comparison.length +
    p.framing.length +
    p.passage.length * 2 +
    (p.aux ? EXTRACTION_ITEMS.length + 2 + QUERY_ITEMS.length * 2 : 0)
  );
}

async function qualifyOne(c: Candidate, env: PreflightEnv, session: LiveSession) {
  const llm = makeCandidate(c, env, session)!;
  const plan = planFor(c);
  const out: {
    comparison: ItemResult[];
    framing: ItemResult[];
    passageFull: ItemResult[];
    passageBounded: ItemResult[];
    aux: AuxResult[];
    stoppedBy?: string;
    rateLimitRetries?: number;
  } = { comparison: [], framing: [], passageFull: [], passageBounded: [], aux: [] };
  const blockedNow = (r: ItemResult | AuxResult) =>
    'blocked' in r
      ? r.blocked
      : ['AUTHENTICATION', 'RATE_LIMITED', 'QUOTA_EXHAUSTED'].includes(r.raw.failure ?? '');
  // A sporadic 429 (seen on Groq with full minute and day headroom) is retried once after a pause.
  // The retry is charged like any request. A second 429 stops the candidate as before.
  const runItemOnce = async (
    item: ScreenItem,
    passage?: Parameters<typeof runItem>[3],
  ): Promise<ItemResult> => {
    const first = await runItem(item, llm, session, passage);
    if (first.raw.failure !== 'RATE_LIMITED') return first;
    out.rateLimitRetries = (out.rateLimitRetries ?? 0) + 1;
    await new Promise((r) => setTimeout(r, 30_000));
    return runItem(item, llm, session, passage);
  };
  try {
    const comparisonPassage =
      arg('passage') === 'bounded'
        ? { passageMode: 'BOUNDED' as const, passageMaxChars: BOUNDED_MAX_CHARS }
        : undefined;
    for (const item of plan.comparison) {
      const r = await runItemOnce(item, comparisonPassage);
      out.comparison.push(r);
      if (blockedNow(r)) throw new Error(`BLOCKED:${r.raw.failure}`);
    }
    for (const item of plan.framing) {
      const r = await runItemOnce(item);
      out.framing.push(r);
      if (blockedNow(r)) throw new Error(`BLOCKED:${r.raw.failure}`);
    }
    for (const item of plan.passage) {
      const full = await runItemOnce(item, { passageMode: 'FULL_EXCERPT' });
      out.passageFull.push(full);
      // A full-excerpt request too large for a small token window is a finding, not a stop.
      const bounded = await runItemOnce(item, {
        passageMode: 'BOUNDED',
        passageMaxChars: BOUNDED_MAX_CHARS,
      });
      out.passageBounded.push(bounded);
      if (blockedNow(bounded) && bounded.raw.failure !== 'QUOTA_EXHAUSTED')
        throw new Error(`BLOCKED:${bounded.raw.failure}`);
    }
    if (plan.aux) {
      for (const item of EXTRACTION_ITEMS) {
        const r = await runExtraction(item, llm);
        out.aux.push(r);
        if (r.blocked) throw new Error('BLOCKED:aux');
        if (
          (item.id === 'ext-01-two-facts' || item.id === 'ext-04-three-facts') &&
          r.claimTexts.length >= 2
        ) {
          const rel = await runRelationships(item.id, item.split, r.claimTexts, llm);
          out.aux.push(rel);
          if (rel.blocked) throw new Error('BLOCKED:aux');
        }
      }
      for (const item of QUERY_ITEMS) {
        const r = await runQueryGeneration(item, llm);
        out.aux.push(r);
        if (r.blocked) throw new Error('BLOCKED:aux');
      }
    }
  } catch (err) {
    if (err instanceof LedgerCeilingError) out.stoppedBy = 'LEDGER_CEILING';
    else if (err instanceof Error && err.message.startsWith('BLOCKED')) out.stoppedBy = err.message;
    else throw err;
  }
  return out;
}

async function main(): Promise<void> {
  loadEnvFile(path.resolve(process.cwd(), '.env.local'));
  const env = process.env as PreflightEnv;
  const finalRound = arg('ledger') === 'final';
  const ledger = finalRound
    ? new RequestLedger(path.resolve(process.cwd(), FINAL_LEDGER_FILE), FINAL_CEILINGS)
    : new RequestLedger(path.resolve(process.cwd(), 'docs/qualification/ledger.json'));
  const wanted = arg('candidates')?.split(',') ?? ['gemini-3.1', 'cf-gptoss120', 'groq-qwen'];
  const list = SCREEN_CANDIDATES.filter((c) => wanted.includes(c.id));
  if (process.argv.includes('--dry-run')) {
    const rows = list.map((c) => ({ id: c.id, requests: requestCount(planFor(c)) }));
    console.log(
      JSON.stringify(
        {
          comparisonItems: comparisonItems().map((i) => i.id),
          framingItems: framingItems().map((i) => i.id),
          passageItems: passageItems().map((i) => i.id),
          perCandidate: rows,
          total: rows.reduce((a, r) => a + r.requests, 0),
          ceiling: CEILINGS.qualification,
          usedSoFar: ledger.state.inference.qualification,
          note: 'No call was made.',
        },
        null,
        2,
      ),
    );
    return;
  }
  if (!process.argv.includes('--live') || process.env['QUAL_ALLOW_LIVE'] !== '1') {
    console.error('Live qualification refused. Use --live with QUAL_ALLOW_LIVE=1.');
    process.exitCode = 2;
    return;
  }
  const session = new LiveSession(ledger, finalRound ? 'final' : 'qualification');
  for (const c of list) {
    const from = session.calls.length;
    const result = await qualifyOne(c, env, session);
    const calls = session.calls.slice(from);
    const file = path.resolve(
      process.cwd(),
      arg('items')
        ? `docs/qualification/confirm-${c.id}.json`
        : `docs/qualification/qualification-${c.id}.json`,
    );
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          datasetVersion: '2026-12-06.2',
          candidate: c,
          comparisonPassageMode: arg('passage') === 'bounded' ? 'BOUNDED' : 'FULL_EXCERPT',
          ...result,
          calls,
        },
        null,
        2,
      ) + '\n',
    );
    console.error(
      `${c.id}: ${calls.length} requests${result.stoppedBy ? `, stopped by ${result.stoppedBy}` : ''}`,
    );
  }
}

if (process.argv[1] && /qualify-live\.ts$/.test(process.argv[1])) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.name : 'Error');
    process.exitCode = 1;
  });
}
