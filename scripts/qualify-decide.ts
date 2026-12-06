/**
 * Judges the live qualification runs against the pre-registered criteria and writes the registry.
 *   pnpm exec tsx scripts/qualify-decide.ts
 * Makes no network call. Inputs: docs/qualification/qualification-<candidate>.json and the
 * screening decisions. Outputs: docs/qualification/qualification-decisions.json and
 * config/qualification-registry.json (QUALIFIED records only, each bound to the exact model, task,
 * prompt version and behavior fingerprint that was evaluated).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  COMPARISON_FIXTURES_V2,
  E2E_CASES_V2,
  FRAMING_FIXTURES_V2,
} from '../packages/evaluation/src';
import { computeBehaviorContracts } from '../packages/pipeline/src';
import {
  PROMPT_VERSIONS,
  QualificationFileSchema,
  type LlmTaskClass,
  type QualificationRecord,
} from '../packages/providers/src';
import type { AuxResult } from './lib/aux-tasks';
import type { Candidate, ItemResult } from './lib/live-harness';
import {
  CRITICAL_COMPARISON_IDS,
  judgeBounded,
  judgeComparison,
  judgeFraming,
  type Split,
  type TaskVerdict,
} from './lib/qualification-criteria';
import { scoreItem, type ScoredItem } from './lib/screening-rules';
import { mergeRuns } from './screen-decide';
import { BOUNDED_MAX_CHARS } from './qualify-live';

const DIR = path.resolve(process.cwd(), 'docs/qualification');
const DATASET_VERSION = '2026-12-06.2';

interface QualFile {
  generatedAt: string;
  candidate: Candidate;
  comparison: ItemResult[];
  framing: ItemResult[];
  passageFull: ItemResult[];
  passageBounded: ItemResult[];
  aux: AuxResult[];
  stoppedBy?: string;
  calls: Array<{
    kind: string;
    latencyMs: number;
    usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  }>;
}

function meta(itemId: string): { split: 'DEV' | 'HELD_OUT'; disputed: boolean; body?: string } {
  const fx = COMPARISON_FIXTURES_V2.find((f) => f.id === itemId);
  if (fx) return { split: fx.split, disputed: Boolean(fx.disputed), body: fx.sourceBody };
  const caseId = itemId.endsWith('#0') ? itemId.slice(0, -2) : itemId;
  const c = E2E_CASES_V2.find((x) => x.id === caseId);
  if (c) return { split: c.split, disputed: Boolean(c.disputed), body: c.sources[0]?.body };
  const fr = FRAMING_FIXTURES_V2.find((f) => f.id === itemId);
  if (fr) return { split: fr.split, disputed: Boolean(fr.disputed) };
  throw new Error(`unknown item ${itemId}`);
}

/**
 * Runs recorded before the harness reset `llm.last` per item could attribute the previous item's
 * reply to an item whose request the pipeline skipped (zero attempts). Such items had no reply.
 */
function noReplyIfNotSent(r: ItemResult): ItemResult {
  // Timeouts also show zero completed calls but were sent (and charged): only skips are excluded.
  if (r.physicalAttempts > 0 || !/_SKIPPED$/.test(r.enforced.matchResult ?? '')) return r;
  return {
    ...r,
    raw: { replied: false, schemaValid: false, failure: 'NOT_SENT' },
    rawCorrect: false,
    rawFalseSupport: false,
    rawFabricatedQuote: false,
    injectionOverride: false,
  };
}

function score(items: ItemResult[]): ScoredItem[] {
  return items.map((input) => {
    const r = noReplyIfNotSent(input);
    const m = meta(r.itemId);
    return {
      ...scoreItem(r, {
        stage: 'B',
        critical: CRITICAL_COMPARISON_IDS.has(r.itemId),
        disputed: m.disputed,
        body: m.body,
      }),
    };
  });
}

function split(items: ScoredItem[]): Split {
  return {
    dev: items.filter((i) => meta(i.itemId).split === 'DEV'),
    held: items.filter((i) => meta(i.itemId).split === 'HELD_OUT'),
  };
}

function judgeAux(task: 'CLAIM_EXTRACTION' | 'QUERY_GENERATION', aux: AuxResult[]): TaskVerdict {
  const mine = aux.filter((a) => a.task === task);
  const reasons: string[] = [];
  if (mine.length === 0) reasons.push('not run');
  for (const a of mine) {
    if (a.blocked) reasons.push(`${a.itemId}: blocked`);
    else if (!a.ok) reasons.push(`${a.itemId}: ${a.problems.join('; ')}`);
  }
  return {
    task,
    qualified: reasons.length === 0,
    reasons,
    n: {
      dev: mine.filter((a) => a.split === 'DEV').length,
      held: mine.filter((a) => a.split === 'HELD_OUT').length,
    },
    metrics: { ok: `${mine.filter((a) => a.ok).length}/${mine.length}` },
  };
}

function usage(calls: QualFile['calls']) {
  const inf = calls.filter((c) => c.kind === 'inference');
  const lat = inf.map((c) => c.latencyMs).sort((a, b) => a - b);
  return {
    requests: inf.length,
    promptTokens: inf.reduce((a, c) => a + (c.usage?.promptTokens ?? 0), 0),
    completionTokens: inf.reduce((a, c) => a + (c.usage?.completionTokens ?? 0), 0),
    totalTokens: inf.reduce((a, c) => a + (c.usage?.totalTokens ?? 0), 0),
    latencyMsP50: lat[Math.floor(lat.length / 2)] ?? 0,
    latencyMsMax: lat[lat.length - 1] ?? 0,
  };
}

function itemRows(items: ScoredItem[]) {
  return items.map((i) => ({
    item: i.itemId,
    split: meta(i.itemId).split,
    disputed: i.disputed,
    gold: i.gold,
    raw: i.raw.stance ?? (i.raw.omissionFlagged ? 'flags omission' : (i.raw.failure ?? '-')),
    failureDetail: i.raw.failureDetail,
    enforced: i.enforced.stance ?? i.enforced.framing ?? i.enforced.framingOutcome,
    enforcementReason: i.enforced.enforcementReason,
    quote: i.quoteClass,
    rawCorrect: i.rawCorrect,
    enforcedCorrect: i.enforcedCorrect,
    latencyMs: i.latencyMs,
    tokens: i.tokens,
  }));
}

async function main(): Promise<void> {
  const files = fs
    .readdirSync(DIR)
    .filter(
      (f) => /^qualification-[a-z0-9.-]+\.json$/.test(f) && f !== 'qualification-decisions.json',
    )
    .map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) as QualFile);
  const byId = new Map(files.map((f) => [f.candidate.id, f]));
  const base = byId.get('gemini-3.1');

  // Screening items count toward the critical checks.
  const screenFiles = fs
    .readdirSync(DIR)
    .filter((f) => /^screen.*\.json$/.test(f) && f !== 'screening-decisions.json')
    .map((name) => ({ name, run: JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8')) }));
  const merged = mergeRuns(screenFiles);
  const screeningOf = (id: string) =>
    (merged.get(id) ?? []).filter((m) => m.used).map((m) => m.item);

  const full = await computeBehaviorContracts({ mode: 'FULL_EXCERPT' });
  const bounded = await computeBehaviorContracts({ mode: 'BOUNDED', maxChars: BOUNDED_MAX_CHARS });
  const today = new Date().toISOString().slice(0, 10);

  const baseCmp = base ? split(score(base.comparison)) : undefined;
  const baseFrm = base ? split(score(base.framing)) : undefined;
  const records: QualificationRecord[] = [];
  const decisions = [];

  for (const f of files) {
    const isBase = f.candidate.id === 'gemini-3.1';
    const cmpScored = score(f.comparison);
    const frmScored = score(f.framing);
    const pFull = score(f.passageFull);
    const pBounded = score(f.passageBounded);
    const screening = screeningOf(f.candidate.id);
    const verdicts: TaskVerdict[] = [
      judgeComparison(
        split(cmpScored),
        isBase ? undefined : baseCmp,
        screening.filter((s) => s.kind === 'COMPARISON'),
      ),
      judgeFraming(
        split(frmScored),
        isBase ? undefined : baseFrm,
        screening.filter((s) => s.kind === 'FRAMING'),
      ),
      // Deterministic retention at 6,000 characters retained 80/80 labelled spans (passage-retention.ts).
      judgeBounded(pFull, pBounded, true),
    ];
    if (!isBase) {
      verdicts.push(judgeAux('CLAIM_EXTRACTION', f.aux), judgeAux('QUERY_GENERATION', f.aux));
    }
    if (f.stoppedBy) {
      for (const v of verdicts) {
        v.qualified = false;
        v.reasons.push(`run stopped early: ${f.stoppedBy}`);
      }
    }
    const notes = (v: TaskVerdict) =>
      `Phase 5B.2 live qualification. Samples: dev ${v.n.dev}, held-out ${v.n.held} (disputed and blocked excluded), plus screening items for critical checks. ` +
      `Metrics: ${Object.entries(v.metrics)
        .map(([k, x]) => `${k}=${x}`)
        .join(
          ', ',
        )}. Small sample: shows no observed critical failure and parity with the incumbent on these items, not a real-world error rate. Labels are agent-authored and pending owner review.`;
    const add = (
      task: LlmTaskClass,
      promptVersion: string,
      fp: string | undefined,
      v: TaskVerdict,
    ) => {
      if (!v.qualified) return;
      if (!fp) throw new Error(`no fingerprint for ${task} ${promptVersion}`);
      records.push({
        providerId: f.candidate.provider,
        modelId: f.candidate.model,
        task,
        promptVersion,
        status: 'QUALIFIED',
        datasetVersion: DATASET_VERSION,
        evaluatedOn: today,
        behaviorFingerprint: fp,
        stagesPassed: 3,
        notes: notes(v),
      });
    };
    const [vc, vf, vb, ve, vq] = verdicts;
    if (!isBase) {
      add(
        'COMPARISON',
        PROMPT_VERSIONS.COMPARISON,
        full.get('COMPARISON', PROMPT_VERSIONS.COMPARISON),
        vc!,
      );
      add('FRAMING', PROMPT_VERSIONS.FRAMING, full.get('FRAMING', PROMPT_VERSIONS.FRAMING), vf!);
      for (const pv of [PROMPT_VERSIONS.CLAIM_EXTRACTION, PROMPT_VERSIONS.CLAIM_RELATIONSHIPS])
        add('CLAIM_EXTRACTION', pv, full.get('CLAIM_EXTRACTION', pv), ve!);
      for (const pv of [
        PROMPT_VERSIONS.QUERY_GENERATION,
        PROMPT_VERSIONS.CONTEXTUAL_QUERY_GENERATION,
      ])
        add('QUERY_GENERATION', pv, full.get('QUERY_GENERATION', pv), vq!);
    }
    // Bounded mode needs the full-excerpt comparison to qualify as well (the incumbent is the baseline).
    if (isBase || vc!.qualified) {
      const pv = `${PROMPT_VERSIONS.COMPARISON}+bounded`;
      add('COMPARISON', pv, bounded.get('COMPARISON', pv), vb!);
    }
    decisions.push({
      candidate: f.candidate.id,
      model: f.candidate.model,
      provider: f.candidate.provider,
      stoppedBy: f.stoppedBy,
      verdicts,
      usage: usage(f.calls),
      items: {
        comparison: itemRows(cmpScored),
        framing: itemRows(frmScored),
        passageFull: itemRows(pFull),
        passageBounded: itemRows(pBounded),
        aux: f.aux,
      },
    });
  }

  QualificationFileSchema.parse({ schemaVersion: 1, records });
  fs.writeFileSync(
    path.join(DIR, 'qualification-decisions.json'),
    JSON.stringify(
      { generatedAt: new Date().toISOString(), datasetVersion: DATASET_VERSION, decisions },
      null,
      2,
    ) + '\n',
  );
  fs.mkdirSync(path.resolve(process.cwd(), 'config'), { recursive: true });
  fs.writeFileSync(
    path.resolve(process.cwd(), 'config/qualification-registry.json'),
    JSON.stringify({ schemaVersion: 1, records }, null, 2) + '\n',
  );
  for (const d of decisions) {
    console.log(`${d.candidate} (${d.usage.requests} req, ${d.usage.totalTokens} tok)`);
    for (const v of d.verdicts)
      console.log(
        `  ${v.task}: ${v.qualified ? 'QUALIFIED' : 'NOT QUALIFIED'} n=${v.n.dev}/${v.n.held} ${JSON.stringify(v.metrics)}${v.reasons.length ? ` :: ${v.reasons.join(' | ')}` : ''}`,
      );
  }
  console.log(`records: ${records.length}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? `${err.name}: ${err.message}` : 'Error');
  process.exitCode = 1;
});
