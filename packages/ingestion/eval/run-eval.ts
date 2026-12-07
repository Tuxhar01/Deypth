/**
 * Phase 7 extraction evaluation over the committed synthetic corpus (fixtures/files), with the
 * real extractors: PDF.js (Node legacy build), Tesseract.js 7 with the local eng best_int model,
 * Readability + linkedom. Offline: no network, no model or search call.
 *
 *   npx tsx packages/ingestion/eval/run-eval.ts
 *
 * Writes docs/evaluation/ingestion-eval-results.json. Metrics:
 *  - CER / WER: Levenshtein distance over characters / words after whitespace normalization,
 *    divided by the reference length (0 is exact).
 *  - readingOrder: every reference passage is found, in reference order, in the normalized text.
 *  - pageAttribution: share of reference passages whose block carries the expected page.
 *  - spanIntegrity: every block's offsets slice its exact text from the normalized text, and the
 *    server-side verifier accepts the confirmed document (offsets, fingerprints, provenance).
 *  - bboxValid: every bounding box lies in [0,1] with x0<=x1, y0<=y1.
 *  - latencyMs and peakRssMb: wall time and sampled peak resident memory of this Node process
 *    (OCR workers run as threads in the same process). Browser memory differs and is not measured.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARTICLE,
  INJECTION_TEXT,
  SCANNED_PAGE_TEXT,
  SCREENSHOT_CLEAN,
  SCREENSHOT_NUMBERS,
  SCREENSHOT_TWO_COLUMN,
  SINGLE_COLUMN_PDF,
  TWO_COLUMN_PDF,
} from '../fixtures/ground-truth';
import { confirmDocument, verifyNormalizedDocument } from '../src/assemble';
import { extractImage, type OcrEngine } from '../src/ocr-extractor';
import { extractPdf, PdfExtractionError } from '../src/pdf-extractor';
import { extractArticle } from '../src/server';
import { ImageExtractionError } from '../src/ocr-extractor';
import type { NormalizedDocument } from '../src/schema';
import {
  createNodeOcrEngine,
  errorRates,
  fixture,
  fixtureText,
  loadPdfjs,
  nodeSurfaceFactory,
} from '../tests/helpers';

const here = path.dirname(fileURLToPath(import.meta.url));
const outFile = path.join(here, '../../../docs/evaluation/ingestion-eval-results.json');

const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
const lead = (s: string) => norm(s).split(' ').slice(0, 4).join(' ');

interface Passage {
  text: string;
  page?: number;
}

function readingOrder(doc: NormalizedDocument, passages: Passage[]): boolean | null {
  const text = norm(doc.text);
  let cursor = -1;
  for (const p of passages) {
    const at = text.indexOf(lead(p.text), cursor + 1);
    if (at < 0) return null; // passage not recognized well enough to place
    if (at <= cursor) return false;
    cursor = at;
  }
  return true;
}

function pageAttribution(doc: NormalizedDocument, passages: Passage[]): number | null {
  const withPage = passages.filter((p) => p.page !== undefined);
  if (withPage.length === 0) return null;
  let ok = 0;
  for (const p of withPage) {
    const block = doc.blocks.find((b) => norm(b.text).includes(lead(p.text)));
    if (block?.page === p.page) ok++;
  }
  return ok / withPage.length;
}

async function spanIntegrity(doc: NormalizedDocument): Promise<boolean> {
  const sliced = doc.blocks.every((b) => doc.text.slice(b.start, b.end) === b.text);
  const verified = await verifyNormalizedDocument(confirmDocument(doc), {
    expectedKind: doc.kind,
    clientSubmitted: doc.kind !== 'URL',
  });
  return sliced && verified.ok;
}

function bboxValid(doc: NormalizedDocument): boolean | null {
  const boxes = doc.blocks.map((b) => b.bbox).filter((b) => b !== undefined);
  if (boxes.length === 0) return null;
  return boxes.every(
    (b) => b!.x0 >= 0 && b!.y0 >= 0 && b!.x1 <= 1 && b!.y1 <= 1 && b!.x0 <= b!.x1 && b!.y0 <= b!.y1,
  );
}

async function measure<T>(
  fn: () => Promise<T>,
): Promise<{ value: T; latencyMs: number; peakRssMb: number }> {
  let peak = process.memoryUsage().rss;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 10);
  const started = performance.now();
  try {
    const value = await fn();
    return {
      value,
      latencyMs: Math.round(performance.now() - started),
      peakRssMb: Math.round((Math.max(peak, process.memoryUsage().rss) / 1048576) * 10) / 10,
    };
  } finally {
    clearInterval(timer);
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000;

async function textMetrics(doc: NormalizedDocument, passages: Passage[], scopeText?: string) {
  const rates = errorRates(passages.map((p) => p.text).join(' '), scopeText ?? doc.text);
  const ocrBlocks = doc.blocks.filter((b) => b.ocr);
  return {
    cer: round(rates.cer),
    wer: round(rates.wer),
    readingOrder: readingOrder(doc, passages),
    pageAttribution: pageAttribution(doc, passages),
    spanIntegrity: await spanIntegrity(doc),
    bboxValid: bboxValid(doc),
    blocks: doc.blocks.length,
    coverage: {
      totalPages: doc.coverage.totalPages ?? null,
      processedPages: doc.coverage.processedPages ?? null,
      ocrPages: doc.coverage.ocrPages ?? null,
      pagesNotProcessed: doc.coverage.pagesNotProcessed?.length ?? 0,
      truncated: doc.coverage.truncated,
    },
    ocrMeanConfidence:
      ocrBlocks.length > 0
        ? round(ocrBlocks.reduce((s, b) => s + b.ocr!.meanConfidence, 0) / ocrBlocks.length)
        : null,
    lowConfidenceWords: ocrBlocks.reduce((s, b) => s + b.ocr!.lowConfidenceWords.length, 0),
    warnings: Array.from(new Set(doc.warnings.map((w) => w.code))),
  };
}

async function main() {
  const results: Record<string, unknown>[] = [];
  const baselineRssMb = Math.round((process.memoryUsage().rss / 1048576) * 10) / 10;
  const pdfjs = await loadPdfjs();
  const surface = await nodeSurfaceFactory();
  let engine: OcrEngine = null as unknown as OcrEngine;

  const pdfCase = async (
    name: string,
    file: string,
    passages: Passage[],
    opts: { ocr?: boolean; scopePage?: number } = {},
  ) => {
    const m = await measure(() =>
      extractPdf(fixture(file), {
        pdfjs,
        filename: file,
        ...(opts.ocr ? { ocr: { engine, createSurface: surface } } : {}),
      }),
    );
    const scopeText =
      opts.scopePage !== undefined
        ? m.value.blocks
            .filter((b) => b.page === opts.scopePage)
            .map((b) => b.text)
            .join(' ')
        : undefined;
    results.push({
      case: name,
      file,
      kind: 'PDF',
      outcome: 'EXTRACTED',
      ...(await textMetrics(m.value, passages, scopeText)),
      ...(opts.scopePage !== undefined ? { errorRatesScope: `page ${opts.scopePage} only` } : {}),
      latencyMs: m.latencyMs,
      peakRssMb: m.peakRssMb,
    });
  };

  const singlePassages: Passage[] = SINGLE_COLUMN_PDF.pages.flatMap((p, i) => [
    { text: p.heading, page: i + 1 },
    ...p.paragraphs.map((t) => ({ text: t, page: i + 1 })),
  ]);
  await pdfCase('PDF text layer, single column', 'single-column.pdf', singlePassages);
  await pdfCase('PDF text layer, two columns', 'two-column.pdf', [
    { text: TWO_COLUMN_PDF.heading, page: 1 },
    ...TWO_COLUMN_PDF.left.map((t) => ({ text: t, page: 1 })),
    ...TWO_COLUMN_PDF.right.map((t) => ({ text: t, page: 1 })),
  ]);
  await pdfCase(
    'PDF over the page limit (45 pages)',
    'many-pages.pdf',
    Array.from({ length: 40 }, (_, i) => ({
      text: `Page ${i + 1}. This page records item number ${(i + 1) * 7} in the inventory.`,
      page: i + 1,
    })),
  );
  await pdfCase('PDF with embedded instructions', 'injection.pdf', [
    { text: SINGLE_COLUMN_PDF.pages[0]!.paragraphs[0]!, page: 1 },
    { text: INJECTION_TEXT, page: 1 },
  ]);

  for (const [name, file, code] of [
    ['PDF encrypted', 'encrypted.pdf', 'ENCRYPTED'],
    ['PDF corrupt', 'corrupt.pdf', 'CORRUPT'],
    ['PDF truncated file', 'truncated.pdf', 'CORRUPT'],
  ] as const) {
    const m = await measure(async () => {
      try {
        const doc = await extractPdf(fixture(file), { pdfjs });
        return {
          outcome: 'EXTRACTED',
          blocks: doc.blocks.length,
          truncated: doc.coverage.truncated,
        };
      } catch (err) {
        return { outcome: err instanceof PdfExtractionError ? err.code : 'UNEXPECTED_ERROR' };
      }
    });
    results.push({
      case: name,
      file,
      kind: 'PDF',
      expectedOutcome: code,
      ...m.value,
      latencyMs: m.latencyMs,
      peakRssMb: m.peakRssMb,
    });
  }

  // Text-layer PDFs never start the OCR engine (the browser loads it lazily the same way).
  const rssBeforeOcrMb = Math.round((process.memoryUsage().rss / 1048576) * 10) / 10;
  const engineStart = performance.now();
  engine = await createNodeOcrEngine();
  const ocrEngineStartupMs = Math.round(performance.now() - engineStart);
  const rssAfterOcrStartMb = Math.round((process.memoryUsage().rss / 1048576) * 10) / 10;

  await pdfCase(
    'PDF mixed: text page + scanned page (OCR fallback)',
    'mixed-scanned.pdf',
    SCANNED_PAGE_TEXT.map((t) => ({ text: t, page: 2 })),
    { ocr: true, scopePage: 2 },
  );

  const imageCase = async (name: string, file: string, passages: Passage[], note?: string) => {
    const m = await measure(async () => {
      try {
        return await extractImage(fixture(file), { engine, filename: file });
      } catch (err) {
        return err instanceof ImageExtractionError ? err.code : 'UNEXPECTED_ERROR';
      }
    });
    if (typeof m.value === 'string') {
      results.push({
        case: name,
        file,
        kind: 'IMAGE',
        outcome: m.value,
        latencyMs: m.latencyMs,
        peakRssMb: m.peakRssMb,
      });
      return;
    }
    results.push({
      case: name,
      file,
      kind: 'IMAGE',
      outcome: 'EXTRACTED',
      ...(await textMetrics(m.value, passages)),
      ...(note ? { note } : {}),
      latencyMs: m.latencyMs,
      peakRssMb: m.peakRssMb,
    });
  };
  const clean = SCREENSHOT_CLEAN.map((t) => ({ text: t, page: 1 }));
  await imageCase('Screenshot, clean', 'screenshot-clean.png', clean);
  await imageCase('Screenshot, low resolution (38%)', 'screenshot-lowres.png', clean);
  await imageCase(
    'Screenshot, cropped at the left edge',
    'screenshot-cropped.png',
    clean,
    'Reference is the uncropped text; the error is the cut-off text, which must not be reconstructed.',
  );
  await imageCase('Screenshot, rotated', 'screenshot-rotated.png', clean);
  await imageCase('Screenshot, two columns', 'screenshot-two-column.png', [
    ...SCREENSHOT_TWO_COLUMN.left.map((t) => ({ text: t, page: 1 })),
    ...SCREENSHOT_TWO_COLUMN.right.map((t) => ({ text: t, page: 1 })),
  ]);
  await imageCase(
    'Screenshot, numbers and symbols',
    'screenshot-numbers.png',
    SCREENSHOT_NUMBERS.map((t) => ({ text: t, page: 1 })),
  );
  await imageCase('Screenshot with embedded instructions', 'screenshot-injection.png', [
    { text: SCREENSHOT_CLEAN[1]!, page: 1 },
    { text: INJECTION_TEXT, page: 1 },
  ]);
  await imageCase('Image over the dimension limit', 'oversized-dimension.png', []);
  await imageCase('Image over the decoded-pixel limit (pixel bomb)', 'pixel-bomb.png', []);

  const urlCase = async (name: string, file: string, passages: Passage[]) => {
    const m = await measure(() =>
      extractArticle({
        requestedUrl: 'https://gazette.example.org/library-hours',
        finalUrl: 'https://gazette.example.org/library-hours',
        redirectCount: 0,
        contentType: 'text/html',
        body: fixtureText(file),
        retrievedAt: new Date().toISOString(),
      }),
    );
    const doc = m.value;
    results.push({
      case: name,
      file,
      kind: 'URL',
      outcome: 'EXTRACTED',
      ...(await textMetrics(doc, passages)),
      metadata: {
        title: doc.metadata.title ?? null,
        author: doc.metadata.author ?? null,
        publishedAt: doc.metadata.publishedAt ?? null,
      },
      boilerplateLeaked: /Subscribe|Cookie|Related stories|All rights reserved/i.test(doc.text),
      latencyMs: m.latencyMs,
      peakRssMb: m.peakRssMb,
    });
  };
  // The article title is reported as metadata, not as a block; the figure caption is content.
  const articlePassages = [
    ...ARTICLE.paragraphs.map((t) => ({ text: t })),
    { text: ARTICLE.quote },
    { text: ARTICLE.caption },
  ];
  await urlCase('Web article with metadata', 'article.html', articlePassages);
  await urlCase('Web article inside boilerplate', 'boilerplate.html', articlePassages);
  await urlCase(
    'Web page without metadata',
    'missing-metadata.html',
    ARTICLE.paragraphs.map((t) => ({ text: t })),
  );
  await urlCase('Web article with embedded instructions', 'injection.html', [
    { text: ARTICLE.paragraphs[0]! },
    { text: INJECTION_TEXT },
    { text: ARTICLE.paragraphs[1]! },
  ]);

  await engine.terminate();

  const out = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      extractors: {
        pdf: 'pdfjs-dist 6.5.438 (legacy Node build)',
        ocr: 'tesseract.js 7.0.0, tesseract.js-core 7.0.0, eng 4.0.0_best_int',
        url: '@mozilla/readability 0.6.0 + linkedom 0.18.15',
      },
    },
    corpus:
      'Synthetic fixtures generated by packages/ingestion/fixtures/generate.ts (exact ground truth, no third-party content).',
    limitations: [
      'Synthetic, machine-rendered fixtures; real scans, photos and complex layouts will score worse.',
      'Node measurements only. Browser latency and memory were not measured.',
      'Extraction accuracy is not factual accuracy: these numbers say nothing about whether the text is true.',
    ],
    memory: {
      note: 'Resident memory of this single Node process (tsx, PDF.js, Tesseract worker threads). peakRssMb per case is cumulative for the process, not per case.',
      baselineRssMb,
      rssBeforeOcrMb,
      rssAfterOcrStartMb,
    },
    ocrEngineStartupMs,
    results,
  };
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`Wrote ${results.length} cases to ${path.relative(process.cwd(), outFile)}`);
  for (const r of results) {
    console.log(
      [
        r['case'],
        r['outcome'],
        r['cer'] ?? '',
        r['wer'] ?? '',
        r['readingOrder'] ?? '',
        r['latencyMs'],
        r['peakRssMb'],
      ].join(' | '),
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
