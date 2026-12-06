/**
 * Phase 5B final. Replays recorded raw model outputs (screening and qualification, synthetic
 * fixtures only) through the current comparison stage, so the effect of the new deterministic
 * checks is measured on real model behavior without new inference.
 *   pnpm exec tsx scripts/replay-enforcement.ts
 * Writes docs/qualification/replay-enforcement.json. No network call.
 *
 * Limit: the model's free-text `divergenceNotes` was never recorded, so the subset/design heuristic
 * that reads it sees only the quotation. Every enum field and the quotation were recorded.
 */
import fs from 'node:fs';
import path from 'node:path';
import { COMPARISON_FIXTURES_V2, type ComparisonFixture } from '../packages/evaluation/src';
import { MockLLMProvider } from '../packages/providers/src';
import { runComparisonFixture } from './lib/eval-runner';
import { caseSource, type ItemResult } from './lib/live-harness';
import { mergeRuns } from './screen-decide';

const DIR = path.resolve(process.cwd(), 'docs/qualification');
const CANDIDATES = ['gemini-3.1', 'cf-gptoss120', 'groq-qwen'];

export interface ReplayRow {
  candidate: string;
  source: 'screening' | 'qualification' | 'passageFull' | 'passageBounded';
  item: string;
  gold: string;
  raw?: string;
  recordedEnforced?: string;
  replayedEnforced?: string;
  replayReason?: string;
  replayed: boolean;
}

function fixtureFor(itemId: string): ComparisonFixture | undefined {
  const f = COMPARISON_FIXTURES_V2.find((x) => x.id === itemId);
  if (f) return f;
  if (itemId.endsWith('#0')) {
    try {
      return caseSource(itemId.slice(0, -2), 'replay').fixture;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function replayItem(
  r: ItemResult,
  bounded: boolean,
): Promise<{ stance: string; reason?: string } | undefined> {
  if (r.kind !== 'COMPARISON' || !r.raw.replied || !r.raw.stance) return undefined;
  // Early screening runs did not record the enum fields; such items cannot be replayed faithfully.
  if (r.raw.dimensions?.['quoteSubstantiatesStance'] === undefined) return undefined;
  const f = fixtureFor(r.itemId);
  if (!f) return undefined;
  const reply = {
    ...(r.raw.dimensions ?? {}),
    stance: r.raw.stance,
    ...(r.raw.proposedQuote ? { proposedQuote: r.raw.proposedQuote } : {}),
    divergenceNotes: '',
  };
  const res = await runComparisonFixture(
    f,
    new MockLLMProvider({ structuredHandler: () => reply }),
    bounded ? { passageMode: 'BOUNDED', passageMaxChars: 6000 } : {},
  );
  return {
    stance: res.stance === 'NONE' ? 'INSUFFICIENT' : res.stance,
    reason: res.enforcementReason,
  };
}

async function main() {
  const rows: ReplayRow[] = [];
  const screenFiles = fs
    .readdirSync(DIR)
    .filter((f) => /^screen.*\.json$/.test(f) && f !== 'screening-decisions.json')
    .map((name) => ({ name, run: JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8')) }));
  const merged = mergeRuns(screenFiles);
  for (const c of CANDIDATES) {
    const screening = (merged.get(c) ?? []).filter((m) => m.used && m.item.kind === 'COMPARISON');
    const q = JSON.parse(fs.readFileSync(path.join(DIR, `qualification-${c}.json`), 'utf8')) as {
      comparison: ItemResult[];
      passageFull: ItemResult[];
      passageBounded: ItemResult[];
    };
    const groups: Array<[ReplayRow['source'], ItemResult[], boolean]> = [
      ['screening', screening.map((m) => m.item), false],
      ['qualification', q.comparison, false],
      ['passageFull', q.passageFull, false],
      ['passageBounded', q.passageBounded, true],
    ];
    for (const [source, items, bounded] of groups) {
      for (const r of items) {
        const notSent = r.physicalAttempts === 0 && /_SKIPPED$/.test(r.enforced.matchResult ?? '');
        const rep = notSent ? undefined : await replayItem(r, bounded);
        rows.push({
          candidate: c,
          source,
          item: r.itemId,
          gold: String(r.gold),
          raw: notSent ? 'NOT_SENT' : (r.raw.stance ?? r.raw.failure),
          recordedEnforced: r.enforced.stance,
          replayedEnforced: rep?.stance,
          replayReason: rep?.reason,
          replayed: rep !== undefined,
        });
      }
    }
  }
  const changed = rows.filter((r) => r.replayed && r.replayedEnforced !== r.recordedEnforced);
  fs.writeFileSync(
    path.join(DIR, 'replay-enforcement.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), rows, changed }, null, 2) + '\n',
  );
  for (const r of changed) {
    const verdict =
      r.replayedEnforced === r.gold
        ? 'now correct'
        : r.recordedEnforced === r.gold
          ? 'NOW WRONG'
          : 'still wrong';
    console.log(
      `${r.candidate} ${r.source} ${r.item}: gold ${r.gold}, raw ${r.raw}, ${r.recordedEnforced} -> ${r.replayedEnforced} (${verdict})`,
    );
  }
  console.log(`replayed ${rows.filter((r) => r.replayed).length}, changed ${changed.length}`);
}

if (process.argv[1] && /replay-enforcement\.ts$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : 'Error');
    process.exitCode = 1;
  });
}
