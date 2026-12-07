/**
 * Server-side memory of URL extraction, the only Phase 7 extraction that runs on the server
 * (PDF and OCR run in the browser). Parses a 2 MB HTML page (the safe fetcher's byte limit)
 * with linkedom + Readability several times and reports the resident-memory increase over the
 * process baseline. Offline.
 *
 *   npx tsx packages/ingestion/eval/server-memory.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractArticle } from '../src/server';

const here = path.dirname(fileURLToPath(import.meta.url));
const outFile = path.join(here, '../../../docs/evaluation/ingestion-server-memory.json');
const mb = (n: number) => Math.round((n / 1048576) * 10) / 10;

function bigHtml(targetBytes: number): string {
  const para =
    '<p>The committee reviewed the harbour budget, the dredging schedule and the safety record for the year, and agreed to publish the figures in the spring.</p>\n';
  const nav = '<nav><a href="/a">Home</a> <a href="/b">World</a> <a href="/c">Science</a></nav>\n';
  let body = '';
  while (body.length < targetBytes - 2000) body += Math.random() < 0.05 ? nav : para;
  return `<!doctype html><html><head><title>Large page</title></head><body><article><h1>Large page</h1>${body}</article></body></html>`;
}

async function main() {
  const html = bigHtml(2 * 1024 * 1024);
  global.gc?.();
  const baseline = process.memoryUsage();
  let peak = baseline.rss;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 5);
  const latencies: number[] = [];
  let lastChars = 0;
  let truncated = false;
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    const doc = await extractArticle({
      requestedUrl: 'https://large.example.org/page',
      finalUrl: 'https://large.example.org/page',
      redirectCount: 0,
      contentType: 'text/html',
      body: html,
      retrievedAt: new Date().toISOString(),
    });
    latencies.push(Math.round(performance.now() - started));
    lastChars = doc.text.length;
    truncated = doc.coverage.truncated;
  }
  clearInterval(timer);
  const result = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    htmlBytes: Buffer.byteLength(html),
    runs: latencies.length,
    latencyMs: latencies,
    normalizedChars: lastChars,
    truncatedAtLimit: truncated,
    baselineRssMb: mb(baseline.rss),
    peakRssMb: mb(peak),
    peakIncreaseMb: mb(peak - baseline.rss),
    note: 'Baseline includes the tsx loader. Production runs compiled code under Next.js; the increase, not the absolute value, is the relevant number against the 512 MB instance.',
  };
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
