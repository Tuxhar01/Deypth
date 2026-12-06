/**
 * Phase 5B final. Shows, offline, whether the comparison prompt for each qualification fixture is the
 * same text in full-excerpt mode and in bounded mode (6,000 characters). Where it is, a measurement
 * taken in one mode is a measurement of the other mode's prompt text for that item.
 *   pnpm exec tsx scripts/prompt-equivalence.ts
 * Writes docs/qualification/prompt-equivalence.json. No network call.
 */
import fs from 'node:fs';
import path from 'node:path';
import { COMPARISON_FIXTURES_V2 } from '../packages/evaluation/src';
import { MockLLMProvider, normalizeForFingerprint } from '../packages/providers/src';
import { runComparisonFixture } from './lib/eval-runner';
import { comparisonItems } from './qualify-live';
import { CRITICAL_SCREENING_COMPARISON_IDS } from './lib/qualification-criteria';

async function promptFor(id: string, mode: 'FULL_EXCERPT' | 'BOUNDED'): Promise<string> {
  const f = COMPARISON_FIXTURES_V2.find((x) => x.id === id)!;
  let captured = '';
  const llm = new MockLLMProvider({
    structuredHandler: (prompt: string) => {
      captured = prompt;
      return { stance: 'INSUFFICIENT', divergenceNotes: 'capture' };
    },
  });
  await runComparisonFixture(
    f,
    llm,
    mode === 'BOUNDED' ? { passageMode: 'BOUNDED', passageMaxChars: 6000 } : {},
  );
  return normalizeForFingerprint(captured);
}

async function main() {
  const ids = [...comparisonItems().map((i) => i.id), ...CRITICAL_SCREENING_COMPARISON_IDS];
  const rows = [];
  for (const id of ids) {
    const full = await promptFor(id, 'FULL_EXCERPT');
    const bounded = await promptFor(id, 'BOUNDED');
    rows.push({
      item: id,
      identical: full === bounded,
      fullChars: full.length,
      boundedChars: bounded.length,
    });
  }
  const out = path.resolve(process.cwd(), 'docs/qualification/prompt-equivalence.json');
  fs.writeFileSync(
    out,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        passageMaxChars: 6000,
        rows,
        allIdentical: rows.every((r) => r.identical),
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`${rows.filter((r) => r.identical).length}/${rows.length} identical`);
  for (const r of rows.filter((x) => !x.identical)) console.log(`differs: ${r.item}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : 'Error');
  process.exitCode = 1;
});
