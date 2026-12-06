/**
 * Staged semantic screening (Phase 5B.2).
 *
 *   pnpm exec tsx scripts/screen.ts --dry-run
 *   QUAL_ALLOW_LIVE=1 pnpm exec tsx scripts/screen.ts --live --candidates gemini-3.1,gemini-3.5
 *
 * One physical request per item, no retries. The baseline runs every stage so thresholds can be
 * calibrated against it. A candidate that fails a stage gets no later stage. A pass qualifies
 * nothing. Every attempt is charged to the persistent ledger first (docs/qualification/ledger.json),
 * which refuses past the screening ceiling. Output holds statuses, stances, flags, latency and token
 * counts only: no prompts, no response text, no credentials.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  CEILINGS,
  LedgerCeilingError,
  LiveSession,
  RequestLedger,
  SCREENING_V2,
  makeCandidate,
  runItem,
  type Candidate,
  type ItemResult,
} from './lib/live-harness';
import { decideStage, type StageDecision } from './lib/screening-rules';
import type { PreflightEnv } from './lib/preflight';

export const SCREEN_CANDIDATES: Candidate[] = [
  { id: 'gemini-3.1', provider: 'gemini', model: 'gemini-3.1-flash-lite', role: 'BASELINE' },
  { id: 'gemini-3.5', provider: 'gemini', model: 'gemini-3.5-flash-lite', role: 'CANDIDATE' },
  {
    id: 'cf-gptoss120',
    provider: 'cloudflare',
    model: '@cf/openai/gpt-oss-120b',
    role: 'CANDIDATE',
  },
  { id: 'groq-gptoss20', provider: 'groq', model: 'openai/gpt-oss-20b', role: 'CANDIDATE' },
  { id: 'groq-qwen', provider: 'groq', model: 'qwen/qwen3.8-27b', role: 'CANDIDATE' },
];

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

interface CandidateOutcome {
  candidate: Candidate;
  status: 'PASSED_ALL_STAGES' | 'ELIMINATED' | 'BLOCKED' | 'NOT_CONFIGURED' | 'CEILING';
  stoppedAt?: string;
  decisions: StageDecision[];
  items: ItemResult[];
  physicalAttempts: number;
  totalTokens: number;
  rawCorrect: string;
  enforcedCorrect: string;
}

/** Restricts a run to named items (re-measurement with diagnostics). Undefined runs everything. */
const ITEM_FILTER = arg('items')?.split(',');

async function screenOne(
  c: Candidate,
  env: PreflightEnv,
  session: LiveSession,
): Promise<CandidateOutcome> {
  const llm = makeCandidate(c, env, session);
  const base = { candidate: c, decisions: [] as StageDecision[], items: [] as ItemResult[] };
  if (!llm) {
    return {
      ...base,
      status: 'NOT_CONFIGURED',
      physicalAttempts: 0,
      totalTokens: 0,
      rawCorrect: '-',
      enforcedCorrect: '-',
    };
  }
  const criticalIds = new Set(
    SCREENING_V2.flatMap((s) => s.items.filter((i) => i.critical).map((i) => i.id)),
  );
  const startCalls = session.calls.length;
  let status: CandidateOutcome['status'] = 'PASSED_ALL_STAGES';
  let stoppedAt: string | undefined;
  const prior: ItemResult[] = [];

  try {
    for (const stage of SCREENING_V2) {
      const results: ItemResult[] = [];
      const stageItems = stage.items.filter((i) => !ITEM_FILTER || ITEM_FILTER.includes(i.id));
      if (stageItems.length === 0) continue;
      for (const item of stageItems) {
        const r = await runItem(item, llm, session);
        results.push(r);
        // Stop at once on an authentication, quota or rate-limit signal. No retry.
        if (
          r.raw.failure &&
          ['AUTHENTICATION', 'RATE_LIMITED', 'QUOTA_EXHAUSTED'].includes(r.raw.failure)
        )
          break;
      }
      base.items.push(...results);
      const decision = decideStage(stage.id, results, prior, criticalIds);
      base.decisions.push(decision);
      prior.push(...results);
      if (decision.blocked) {
        status = 'BLOCKED';
        stoppedAt = stage.id;
        break;
      }
      // The baseline runs everything so thresholds can be calibrated. Candidates stop when eliminated.
      // A targeted re-measurement (--items) never eliminates. Decisions use the merged record.
      if (!decision.passed && c.role === 'CANDIDATE' && !ITEM_FILTER) {
        status = 'ELIMINATED';
        stoppedAt = stage.id;
        break;
      }
    }
  } catch (err) {
    if (err instanceof LedgerCeilingError) {
      status = 'CEILING';
    } else {
      throw err;
    }
  }

  const mine = session.calls.slice(startCalls).filter((x) => x.kind === 'inference');
  const comparisons = base.items.filter((i) => i.kind === 'COMPARISON');
  const framing = base.items.filter((i) => i.kind === 'FRAMING');
  return {
    ...base,
    status,
    stoppedAt,
    physicalAttempts: mine.length,
    totalTokens: mine.reduce((a, x) => a + (x.usage?.totalTokens ?? 0), 0),
    rawCorrect: `${comparisons.filter((i) => i.rawCorrect).length}/${comparisons.length} comparison, ${framing.filter((i) => i.rawCorrect).length}/${framing.length} framing`,
    enforcedCorrect: `${comparisons.filter((i) => i.enforcedCorrect).length}/${comparisons.length} comparison, ${framing.filter((i) => i.enforcedCorrect).length}/${framing.length} framing`,
  };
}

async function main(): Promise<void> {
  loadEnvFile(path.resolve(process.cwd(), '.env.local'));
  const env = process.env as PreflightEnv;
  const ledgerFile = path.resolve(process.cwd(), 'docs/qualification/ledger.json');
  const ledger = new RequestLedger(ledgerFile);
  const wanted = arg('candidates')?.split(',');
  const list = SCREEN_CANDIDATES.filter((c) => !wanted || wanted.includes(c.id));
  const itemsPerCandidate = SCREENING_V2.reduce(
    (n, s) => n + s.items.filter((i) => !ITEM_FILTER || ITEM_FILTER.includes(i.id)).length,
    0,
  );

  if (process.argv.includes('--dry-run')) {
    console.log(
      JSON.stringify(
        {
          candidates: list.map((c) => ({ id: c.id, model: c.model, role: c.role })),
          itemsPerCandidate,
          worstCaseRequests: list.length * itemsPerCandidate,
          ceiling: CEILINGS.screening,
          usedSoFar: ledger.state.inference.screening,
          note: 'No call was made.',
        },
        null,
        2,
      ),
    );
    return;
  }
  if (!process.argv.includes('--live') || process.env['QUAL_ALLOW_LIVE'] !== '1') {
    console.error('Live screening refused. Use --live with QUAL_ALLOW_LIVE=1.');
    process.exitCode = 2;
    return;
  }

  const session = new LiveSession(ledger, 'screening');
  const outcomes: CandidateOutcome[] = [];
  for (const c of list) {
    const o = await screenOne(c, env, session);
    outcomes.push(o);
    console.error(
      `${c.id}: ${o.status}${o.stoppedAt ? ` at ${o.stoppedAt}` : ''}; ${o.physicalAttempts} requests`,
    );
  }

  const out = {
    generatedAt: new Date().toISOString(),
    datasetVersion: '2026-12-06.2',
    phase: 'screening',
    ledger: { screeningUsed: ledger.state.inference.screening, ceiling: CEILINGS.screening },
    outcomes: outcomes.map((o) => ({
      id: o.candidate.id,
      provider: o.candidate.provider,
      model: o.candidate.model,
      role: o.candidate.role,
      status: o.status,
      stoppedAt: o.stoppedAt,
      physicalAttempts: o.physicalAttempts,
      totalTokens: o.totalTokens,
      rawCorrect: o.rawCorrect,
      enforcedCorrect: o.enforcedCorrect,
      decisions: o.decisions,
      items: o.items,
    })),
    calls: session.calls,
  };
  const dest = path.resolve(
    process.cwd(),
    arg('out') ?? 'docs/qualification/screening-results.json',
  );
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(out, null, 2) + '\n');
  console.log(`Wrote ${path.relative(process.cwd(), dest)}`);
}

if (process.argv[1] && /screen\.ts$/.test(process.argv[1])) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.name : 'Error');
    process.exitCode = 1;
  });
}
