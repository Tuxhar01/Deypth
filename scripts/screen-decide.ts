/**
 * Merges every screening run in docs/qualification/ and decides each candidate.
 *   pnpm exec tsx scripts/screen-decide.ts
 * Makes no network call. For each item the latest measurement is used, except that measurements
 * known to be invalid (listed in SUPERSEDED with the reason) are kept in the record but not used.
 * Every measurement, used or not, is listed in the output.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  COMPARISON_FIXTURES_V2,
  E2E_CASES_V2,
  FRAMING_FIXTURES_V2,
} from '../packages/evaluation/src';
import { SCREENING_V2, type ItemResult } from './lib/live-harness';
import { decideCandidate, scoreItem, type ScoredItem, type StageId } from './lib/screening-rules';

const DIR = path.resolve(process.cwd(), 'docs/qualification');

/**
 * Measurements that cannot be used, with the reason. Keyed by `${file}|${candidate}|${item}`
 * (`*` matches every item). Each entry describes a defect in the harness or adapter, not a model
 * result someone disliked.
 */
export const SUPERSEDED: Record<string, string> = {
  'screening-results.json|cf-gptoss120|*':
    'Adapter defect: no completion budget was sent, so Cloudflare truncated gpt-oss output and every reply failed to parse. Fixed (defaultMaxTokens) and re-run in screen-rerun-cf.json.',
  'screening-results.json|gemini-3.1|mis-02-vaccinated-hospitalised#0':
    'Dataset defect: the source did not contain the labelled omitted context. Repaired in dataset v2 and re-run.',
  'screening-results.json|cf-gptoss120|mis-02-vaccinated-hospitalised#0': 'As above.',
  'screening-results.json|gemini-3.5|mis-02-vaccinated-hospitalised#0': 'As above.',
  'screening-results.json|gemini-3.1|frm-09-contextual-baseline':
    'Scoring defect: a verified misleading finding of a class other than MISLEADING_OMISSION was scored as no finding. Re-run with the classification recorded.',
};

interface RunFile {
  generatedAt: string;
  outcomes: Array<{ id: string; items: ItemResult[] }>;
}

function itemMeta(
  itemId: string,
): { stage: StageId; critical: boolean; disputed: boolean; body?: string } | undefined {
  for (const stage of SCREENING_V2) {
    const item = stage.items.find((i) => i.id === itemId);
    if (!item) continue;
    let disputed = false;
    let body: string | undefined;
    if (item.kind === 'COMPARISON') {
      const fx = COMPARISON_FIXTURES_V2.find((f) => f.id === itemId);
      const caseId = itemId.endsWith('#0') ? itemId.slice(0, -2) : undefined;
      const c = caseId ? E2E_CASES_V2.find((x) => x.id === caseId) : undefined;
      disputed = Boolean(fx?.disputed ?? c?.disputed);
      body = fx?.sourceBody ?? c?.sources[0]?.body;
    } else {
      disputed = Boolean(FRAMING_FIXTURES_V2.find((f) => f.id === itemId)?.disputed);
    }
    return { stage: stage.id, critical: Boolean(item.critical), disputed, body };
  }
  return undefined;
}

export interface Measurement {
  file: string;
  generatedAt: string;
  used: boolean;
  supersededBecause?: string;
  item: ScoredItem;
}

export function mergeRuns(files: Array<{ name: string; run: RunFile }>) {
  const byCandidate = new Map<string, Measurement[]>();
  const ordered = [...files].sort((a, b) => a.run.generatedAt.localeCompare(b.run.generatedAt));
  for (const { name, run } of ordered) {
    for (const o of run.outcomes) {
      for (const it of o.items) {
        const meta = itemMeta(it.itemId);
        if (!meta) continue;
        const why = SUPERSEDED[`${name}|${o.id}|${it.itemId}`] ?? SUPERSEDED[`${name}|${o.id}|*`];
        const list = byCandidate.get(o.id) ?? [];
        list.push({
          file: name,
          generatedAt: run.generatedAt,
          used: false,
          supersededBecause: why,
          item: scoreItem(it, meta),
        });
        byCandidate.set(o.id, list);
      }
    }
  }
  // Latest valid measurement per item is used.
  for (const list of byCandidate.values()) {
    const latest = new Map<string, Measurement>();
    for (const m of list) if (!m.supersededBecause) latest.set(m.item.itemId, m);
    for (const m of latest.values()) m.used = true;
  }
  return byCandidate;
}

function main(): void {
  const files = fs
    .readdirSync(DIR)
    .filter((f) => /^screen.*\.json$/.test(f) && f !== 'screening-decisions.json')
    .map((name) => ({
      name,
      run: JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8')) as RunFile,
    }));
  const merged = mergeRuns(files);
  const usedItems = (id: string) => (merged.get(id) ?? []).filter((m) => m.used).map((m) => m.item);
  const baseline = usedItems('gemini-3.1');
  const decisions = [...merged.keys()].map((id) => {
    const items = usedItems(id);
    const decision = decideCandidate(items, id === 'gemini-3.1' ? undefined : baseline);
    return {
      candidate: id,
      decision,
      measurements: (merged.get(id) ?? []).map((m) => ({
        file: m.file,
        item: m.item.itemId,
        used: m.used,
        supersededBecause: m.supersededBecause,
        disputed: m.item.disputed,
        gold: m.item.gold,
        raw:
          m.item.raw.stance ??
          (m.item.raw.omissionFlagged ? 'flags omission' : (m.item.raw.failure ?? '-')),
        enforced: m.item.enforced.stance ?? m.item.enforced.framing,
        quote: m.item.quoteClass,
        rawFalseDefinitive: m.item.rawFalseDefinitive,
        enforcedFalseDefinitive: m.item.enforcedFalseDefinitive,
      })),
    };
  });
  const out = path.join(DIR, 'screening-decisions.json');
  fs.writeFileSync(
    out,
    JSON.stringify({ generatedAt: new Date().toISOString(), decisions }, null, 2) + '\n',
  );
  for (const d of decisions) {
    console.log(
      `${d.candidate}: ${d.decision.status} (reached ${d.decision.stageReached}) stance ${d.decision.stanceCorrect}/${d.decision.stanceTotal}` +
        `${d.decision.baselineStanceCorrect !== undefined ? ` baseline ${d.decision.baselineStanceCorrect}` : ''} omission ${d.decision.omissionFlagged} eligible [${d.decision.eligibleFor.join(',')}]` +
        `${d.decision.reasons.length ? ` :: ${d.decision.reasons.join(' | ')}` : ''}`,
    );
  }
}

if (process.argv[1] && /screen-decide\.ts$/.test(process.argv[1])) main();
