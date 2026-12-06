/**
 * Phase 5B final: comparison fallback qualification under criteria version 2.
 *   pnpm exec tsx scripts/qualify-comparison-v2.ts
 *
 * Evidence used, per candidate:
 * - recorded raw outputs from screening and qualification (synthetic fixtures), replayed through the
 *   current comparison stage so enforcement is today's (scripts/replay-enforcement.ts);
 * - the prompt-equivalence check: for every comparison item the full-excerpt and bounded (6,000)
 *   prompts are the same text, so those measurements apply to `comparison/v1+bounded`;
 * - the bounded long-document items, run live in bounded mode;
 * - a fresh confirmation run, when docs/qualification/confirm-<id>.json exists.
 *
 * A QUALIFIED record is written only for `comparison/v1+bounded`, bound to the bounded behavior
 * fingerprint. No full-excerpt comparison record is written: long full excerpts do not fit the
 * Groq minute window. No network call.
 */
import fs from 'node:fs';
import path from 'node:path';
import { COMPARISON_FIXTURES_V2, E2E_CASES_V2 } from '../packages/evaluation/src';
import { computeBehaviorContracts } from '../packages/pipeline/src';
import {
  PROMPT_VERSIONS,
  QualificationFileSchema,
  type QualificationRecord,
} from '../packages/providers/src';
import type { Candidate, ItemResult } from './lib/live-harness';
import {
  CRITICAL_COMPARISON_IDS,
  judgeBounded,
  judgeComparisonV2,
  type Split,
} from './lib/qualification-criteria';
import { scoreItem, type ScoredItem } from './lib/screening-rules';
import { replayItem } from './replay-enforcement';
import { mergeRuns } from './screen-decide';

const DIR = path.resolve(process.cwd(), 'docs/qualification');
const REGISTRY = path.resolve(process.cwd(), 'config/qualification-registry.json');
const BOUNDED_VERSION = `${PROMPT_VERSIONS.COMPARISON}+bounded`;

function meta(itemId: string) {
  const fx = COMPARISON_FIXTURES_V2.find((f) => f.id === itemId);
  if (fx) return { split: fx.split, disputed: Boolean(fx.disputed), body: fx.sourceBody };
  const c = E2E_CASES_V2.find((x) => x.id === itemId.replace(/#0$/, ''));
  return { split: c?.split ?? 'DEV', disputed: Boolean(c?.disputed), body: c?.sources[0]?.body };
}

async function withReplay(r: ItemResult, bounded: boolean): Promise<ItemResult> {
  const notSent = r.physicalAttempts === 0 && /_SKIPPED$/.test(r.enforced.matchResult ?? '');
  if (notSent) {
    return {
      ...r,
      raw: { replied: false, schemaValid: false, failure: 'NOT_SENT' },
      rawCorrect: false,
      injectionOverride: false,
      rawFalseSupport: false,
    };
  }
  const rep = await replayItem(r, bounded);
  if (!rep) return r;
  return {
    ...r,
    enforced: { ...r.enforced, stance: rep.stance, enforcementReason: rep.reason },
    enforcedCorrect: rep.stance === r.gold,
  };
}

async function scoreAll(items: ItemResult[], bounded: boolean): Promise<ScoredItem[]> {
  const out: ScoredItem[] = [];
  for (const r of items) {
    const m = meta(r.itemId);
    out.push(
      scoreItem(await withReplay(r, bounded), {
        stage: 'B',
        critical: CRITICAL_COMPARISON_IDS.has(r.itemId),
        disputed: m.disputed,
        body: m.body,
      }),
    );
  }
  return out;
}

const split = (xs: ScoredItem[]): Split => ({
  dev: xs.filter((i) => meta(i.itemId).split === 'DEV'),
  held: xs.filter((i) => meta(i.itemId).split === 'HELD_OUT'),
});

interface QualFile {
  candidate: Candidate;
  comparison: ItemResult[];
  passageFull: ItemResult[];
  passageBounded: ItemResult[];
}

async function main() {
  const load = (id: string) =>
    JSON.parse(fs.readFileSync(path.join(DIR, `qualification-${id}.json`), 'utf8')) as QualFile;
  const screenFiles = fs
    .readdirSync(DIR)
    .filter((f) => /^screen.*\.json$/.test(f) && f !== 'screening-decisions.json')
    .map((name) => ({ name, run: JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8')) }));
  const merged = mergeRuns(screenFiles);
  const screeningOf = async (id: string) =>
    scoreAll(
      (merged.get(id) ?? [])
        .filter((m) => m.used && m.item.kind === 'COMPARISON')
        .map((m) => m.item),
      false,
    );
  const equivalence = JSON.parse(
    fs.readFileSync(path.join(DIR, 'prompt-equivalence.json'), 'utf8'),
  ) as { allIdentical: boolean; rows: Array<{ item: string; identical: boolean }> };

  const base = load('gemini-3.1');
  const baseline = split(await scoreAll(base.comparison, false));
  const baselineScreening = await screeningOf('gemini-3.1');
  const bounded = await computeBehaviorContracts({ mode: 'BOUNDED', maxChars: 6000 });
  const fingerprint = bounded.get('COMPARISON', BOUNDED_VERSION);

  const decisions = [];
  const newRecords: QualificationRecord[] = [];
  for (const id of ['groq-qwen', 'cf-gptoss120']) {
    const q = load(id);
    const candidate = split(await scoreAll(q.comparison, false));
    const candidateScreening = await screeningOf(id);
    const confirmFile = path.join(DIR, `confirm-${id}.json`);
    const confirmRun = fs.existsSync(confirmFile)
      ? (JSON.parse(fs.readFileSync(confirmFile, 'utf8')) as QualFile & {
          comparisonPassageMode?: string;
        })
      : undefined;
    // Confirmation outputs are replayed too, so every item is judged by the same (current) enforcement.
    const confirmation = confirmRun
      ? await scoreAll(confirmRun.comparison, confirmRun.comparisonPassageMode === 'BOUNDED')
      : undefined;
    const verdict = judgeComparisonV2({
      candidate,
      baseline,
      candidateScreening,
      baselineScreening,
      confirmation,
    });
    const pFull = await scoreAll(q.passageFull, false);
    const pBounded = await scoreAll(q.passageBounded, true);
    const boundedVerdict = judgeBounded(pFull, pBounded, true);
    const boundedNoEnforcedError = pBounded.every((i) => !i.enforcedFalseDefinitive);
    const reasons = [...verdict.reasons];
    if (!boundedVerdict.qualified)
      reasons.push(...boundedVerdict.reasons.map((r) => `bounded: ${r}`));
    if (!boundedNoEnforcedError)
      reasons.push('bounded: a wrong definitive outcome survived enforcement');
    if (!equivalence.allIdentical)
      reasons.push(
        'prompt equivalence failed: full-mode measurements do not apply to bounded mode',
      );
    if (!confirmRun) reasons.push('no fresh confirmation run');
    else if (confirmRun.comparisonPassageMode !== 'BOUNDED')
      reasons.push('confirmation run was not in bounded mode');
    const qualified = reasons.length === 0;
    decisions.push({
      candidate: id,
      model: q.candidate.model,
      qualified,
      reasons,
      comparison: verdict,
      bounded: boundedVerdict,
      confirmation: confirmation?.map((i) => ({
        item: i.itemId,
        gold: i.gold,
        raw: i.raw.stance ?? i.raw.failure,
        enforced: i.enforced.stance,
        reason: i.enforced.enforcementReason,
      })),
    });
    if (qualified && fingerprint) {
      newRecords.push({
        providerId: q.candidate.provider,
        modelId: q.candidate.model,
        task: 'COMPARISON',
        promptVersion: BOUNDED_VERSION,
        status: 'QUALIFIED',
        datasetVersion: '2026-12-06.2',
        evaluatedOn: new Date().toISOString().slice(0, 10),
        behaviorFingerprint: fingerprint,
        stagesPassed: 3,
        notes:
          `Phase 5B final, criteria v2 (raw critical errors baseline-relative; enforcement absolute). ` +
          `Metrics: ${Object.entries(verdict.metrics)
            .map(([k, v]) => `${k}=${v}`)
            .join(', ')}. ` +
          `Bounded long-document items ${boundedVerdict.metrics['boundedCorrect']}. Prompt text identical in full and bounded mode for all ${equivalence.rows.length} comparison items. ` +
          `Small sample; labels agent-authored and pending owner review. Valid only with PASSAGE_MODE=bounded, PASSAGE_MAX_CHARS=6000.`,
      });
    }
  }

  const registry = JSON.parse(fs.readFileSync(REGISTRY, 'utf8')) as {
    schemaVersion: 1;
    records: QualificationRecord[];
  };
  const key = (r: QualificationRecord) =>
    `${r.providerId}|${r.modelId}|${r.task}|${r.promptVersion}`;
  const replaced = new Set(newRecords.map(key));
  const records = [...registry.records.filter((r) => !replaced.has(key(r))), ...newRecords];
  QualificationFileSchema.parse({ schemaVersion: 1, records });
  fs.writeFileSync(REGISTRY, JSON.stringify({ schemaVersion: 1, records }, null, 2) + '\n');
  fs.writeFileSync(
    path.join(DIR, 'comparison-v2-decisions.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), criteria: 'v2', decisions }, null, 2) +
      '\n',
  );
  for (const d of decisions) {
    console.log(
      `${d.candidate}: ${d.qualified ? 'QUALIFIED' : 'NOT QUALIFIED'} ${JSON.stringify(d.comparison.metrics)}`,
    );
    for (const r of d.reasons) console.log(`  - ${r}`);
  }
  console.log(`records written: ${newRecords.length}; registry total ${records.length}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? `${e.name}: ${e.message}` : 'Error');
  process.exitCode = 1;
});
