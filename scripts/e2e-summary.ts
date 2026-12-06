/**
 * Prints a compact summary of docs/qualification/e2e-<case>.json files. No network.
 *   pnpm exec tsx scripts/e2e-summary.ts A B
 */
import fs from 'node:fs';
import path from 'node:path';

const ids = process.argv.slice(2);
for (const id of ids.length ? ids : ['A', 'B', 'C', 'D', 'E', 'F']) {
  const file = path.resolve(process.cwd(), `docs/qualification/e2e-${id}.json`);
  if (!fs.existsSync(file)) continue;
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const r = j.response;
  const host = (u: string) => {
    try {
      return new URL(u).hostname;
    } catch {
      return u;
    }
  };
  const calls = j.calls as Array<{
    provider: string;
    model?: string;
    kind: string;
    status: unknown;
    latencyMs: number;
    tokens?: number;
  }>;
  const byProv: Record<string, number> = {};
  for (const c of calls) {
    const k = `${c.kind}:${c.provider}${c.model && c.kind === 'inference' ? `:${c.model}` : ''}:${c.status}`;
    byProv[k] = (byProv[k] ?? 0) + 1;
  }
  console.log(`\n=== ${id}: ${j.case.name} | http ${j.httpStatus} | ${j.wallMs} ms`);
  console.log(`status=${r.status} summary=${r.summary}`);
  console.log(
    `calls ${JSON.stringify(byProv)} tokens=${calls.reduce((a, c) => a + (c.tokens ?? 0), 0)}`,
  );
  for (const c of r.claims ?? [])
    console.log(
      `  claim: ${c.claimText} -> ${c.factualStatus} ${c.uncertaintyReasons ? JSON.stringify(c.uncertaintyReasons) : ''}`,
    );
  for (const s of r.sources ?? [])
    console.log(
      `  source: ${host(s.url)} ${s.trustTier} ${s.evaluationStatus ?? ''} ${s.isContextual ? 'contextual' : ''}`,
    );
  for (const c of r.citations ?? []) {
    const src = (r.sources ?? []).find((s: { id: string }) => s.id === c.sourceId);
    console.log(
      `  cite: [${c.stance ?? '-'}|${c.verdictRole ?? '-'}|${c.evidenceClass ?? '-'}] ${src ? host(src.url) : c.sourceId} "${String(c.quotation).slice(0, 110)}"`,
    );
  }
  const f = r.statementFraming;
  if (f)
    console.log(
      `  framing: ${f.framingClassification ?? f.classification} outcome=${f.evidenceOutcome} coverage=${f.contextualCoverageStatus ?? ''} missing="${String(f.missingContext ?? '').slice(0, 160)}"`,
    );
  console.log(
    `  notices: ${JSON.stringify((r.technicalNotices ?? []).map((n: { code: string }) => n.code))}`,
  );
  console.log(`  coverage: ${JSON.stringify(r.evidenceCoverage ?? r.retrievalCoverage ?? null)}`);
  console.log(`  provenance: ${JSON.stringify(r.modelProvenance)}`);
  if (r.uncertaintyNotes) console.log(`  note: ${r.uncertaintyNotes}`);
}
