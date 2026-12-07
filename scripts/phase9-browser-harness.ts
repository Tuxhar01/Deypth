/**
 * Phase 9 browser harness: builds a static page that renders the real CompareReportView over a
 * comparison produced by the real pipeline (InvestigationPipeline.runCompare).
 *
 *   npx tsx scripts/phase9-browser-harness.ts <outDir>
 *   CHROME_PATH=<chrome.exe> HARNESS_DIR=<outDir> node scripts/phase9-browser-check.mjs
 *
 * Offline. The extractor is a deterministic sentence splitter on a mock provider (not a model),
 * on the direct-provider path where semantic adjudication is qualification-blocked, as in
 * production. The workspace itself needs a signed-in session and a database, so this checks the
 * report view, its tabs, keyboard use, the Trace graph and the verification confirmation flow,
 * not sign-in or the job lifecycle (those are covered by the API and real-PostgreSQL tests).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import {
  DEFAULT_COMPARE_LIMITS,
  buildCompareTraceGraph,
  validateTraceGraph,
} from '@ghostwriter/core';
import { InvestigationPipeline, type CompareDocumentExecutionInput } from '@ghostwriter/pipeline';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { computeSha256 } from '@ghostwriter/verification';

// esbuild is a transitive dependency (of tsx and Vite), not a project dependency: load it from the
// pnpm store instead of adding one.
const storeDir = path.resolve('node_modules/.pnpm');
const esbuildDir = fs.readdirSync(storeDir).find((n) => /^esbuild@\d/.test(n));
if (!esbuildDir) throw new Error('esbuild not found in node_modules/.pnpm');
const { build } = createRequire(import.meta.url)(
  path.join(storeDir, esbuildDir, 'node_modules', 'esbuild'),
) as { build: (options: Record<string, unknown>) => Promise<unknown> };

const outDir = path.resolve(process.argv[2] ?? 'phase9-harness');
fs.mkdirSync(outDir, { recursive: true });

const DOCS = [
  {
    label: 'City council release',
    text: 'The council approved the budget on Tuesday. The homicide rate was 5 per 100,000 residents. The new library opened in March 2024.',
  },
  {
    label: 'Local newspaper',
    text: 'The council did not approve the budget. The homicide rate was 7 per 100,000 residents. The new library opened in March 2024, after two years of delays.',
  },
  {
    label: 'Opposition newsletter',
    text: 'The council approved the budget on Tuesday. Officials say the library may close next year.',
  },
];

function extraction(prompt: string) {
  const m = /<<UNTRUSTED:INPUT_TEXT:[^>]+>>\n?([\s\S]*?)\n?<<END_UNTRUSTED:INPUT_TEXT/.exec(prompt);
  const sentences = (m?.[1] ?? '')
    .split(/(?<=[.!?])\s+|\n\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
  return { claims: sentences.map((s) => ({ claimText: s, quoteInInput: s })) };
}

const inputs: CompareDocumentExecutionInput[] = DOCS.map((d, position) => ({
  document: {
    documentId: crypto.randomUUID(),
    position,
    label: d.label,
    kind: 'TEXT',
    metadata: {},
    provenance: {
      extractionLocation: 'SERVER',
      method: 'TEXT_INPUT',
      extractorVersion: 'harness',
      artifactVerification: 'NOT_AVAILABLE',
      metadataVerification: 'NOT_AVAILABLE',
      serverAttested: false,
    },
    textSha256: computeSha256(d.text),
    extractedTextSha256: computeSha256(d.text),
    scopeSha256: computeSha256(d.text),
    selectedChars: d.text.length,
    totalChars: d.text.length,
    selectedBlockCount: 1,
    excludedBlockCount: 0,
    correctedBlockCount: 0,
    lowConfidenceOcrBlocks: 0,
    confirmedByUser: true,
    truncatedAtExtraction: false,
    warningCodes: [],
  },
  scopeText: d.text,
  blocks: [
    {
      blockId: 'b0',
      scopeStart: 0,
      scopeEnd: d.text.length,
      documentStart: 0,
      method: 'TEXT_INPUT',
      heading: false,
      lowConfidenceRanges: [],
    },
  ],
}));

const pipeline = new InvestigationPipeline({
  llmProvider: new MockLLMProvider({ structuredHandler: async (p: string) => extraction(p) }),
  searchProvider: new MockSearchProvider({ defaultResults: [] }),
  fetchProvider: new MockContentFetchProvider(),
});
const { report } = await pipeline.runCompare({
  comparisonId: crypto.randomUUID(),
  documents: inputs,
  limits: DEFAULT_COMPARE_LIMITS,
});
const trace = buildCompareTraceGraph(report);
const valid = validateTraceGraph(trace);
const documents = inputs.map((i) => ({
  documentId: i.document.documentId,
  label: i.document.label,
  kind: i.document.kind,
  scopeText: i.scopeText,
  selectedChars: i.document.selectedChars,
  totalChars: i.document.totalChars,
}));
fs.writeFileSync(path.join(outDir, 'fixture.json'), JSON.stringify({ report, trace, documents }));

const entry = path.join(outDir, 'entry.tsx');
const viewPath = path
  .resolve('apps/web/src/components/compare/CompareReportView')
  .replace(/\\/g, '/');
fs.writeFileSync(
  entry,
  `import React from 'react';
import { createRoot } from 'react-dom/client';
import { CompareReportView } from '${viewPath}';
import fixture from './fixture.json';
const policy = { verificationReservedModelRequests: 11, dailyAttemptsUsed: 0, dailyAttemptLimit: 20 };
(window as any).__verifyCalls = [];
createRoot(document.getElementById('root')!).render(
  <CompareReportView
    report={fixture.report as any}
    verifications={[]}
    trace={fixture.trace as any}
    documents={fixture.documents}
    policy={policy}
    onVerify={async (ids) => { (window as any).__verifyCalls.push(ids); return 'child-1'; }}
  />,
);
`,
);
await build({
  entryPoints: [entry],
  bundle: true,
  outfile: path.join(outDir, 'bundle.js'),
  format: 'iife',
  jsx: 'automatic',
  loader: { '.module.css': 'local-css', '.css': 'css' },
  define: { 'process.env.NODE_ENV': '"production"' },
  nodePaths: [path.resolve('apps/web/node_modules'), path.resolve('node_modules')],
  absWorkingDir: path.resolve('apps/web'),
  logLevel: 'warning',
});
fs.writeFileSync(
  path.join(outDir, 'index.html'),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Compare harness</title>
<link rel="stylesheet" href="bundle.css"></head><body><main id="root"></main>
<script src="bundle.js"></script></body></html>`,
);
console.log(
  JSON.stringify({
    outDir,
    status: report.status,
    relationships: report.relationships.map((r) => r.type),
    traceValid: valid.ok,
    nodes: trace.nodes.length,
    edges: trace.edges.length,
  }),
);
