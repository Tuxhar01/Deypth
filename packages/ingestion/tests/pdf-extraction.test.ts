import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyNormalizedDocument } from '../src/assemble';
import type { OcrEngine } from '../src/ocr-extractor';
import {
  extractPdf,
  PdfExtractionError,
  type PdfjsModule,
  type RenderSurface,
} from '../src/pdf-extractor';
import { INGESTION_LIMITS } from '../src/limits';
import {
  INJECTION_TEXT,
  SCANNED_PAGE_TEXT,
  SINGLE_COLUMN_PDF,
  TWO_COLUMN_PDF,
} from '../fixtures/ground-truth';
import { createNodeOcrEngine, errorRates, fixture, loadPdfjs, nodeSurfaceFactory } from './helpers';

/** Real PDF.js parsing of generated fixtures; OCR uses real Tesseract.js with local data. */
describe('PDF extraction (real PDF.js)', () => {
  let pdfjs: PdfjsModule;
  let engine: OcrEngine;
  let createSurface: (w: number, h: number) => RenderSurface;

  beforeAll(async () => {
    pdfjs = await loadPdfjs();
    engine = await createNodeOcrEngine();
    createSurface = await nodeSurfaceFactory();
  }, 60_000);
  afterAll(async () => {
    await engine.terminate();
  });

  it('extracts a single-column PDF with page attribution and exact text', async () => {
    const doc = await extractPdf(fixture('single-column.pdf'), {
      pdfjs,
      filename: 'single-column.pdf',
    });
    expect(doc.kind).toBe('PDF');
    expect(doc.metadata.title).toBe(SINGLE_COLUMN_PDF.title);
    expect(doc.provenance.artifact?.verification).toBe('CLIENT_REPORTED');
    expect(doc.provenance.extraction.location).toBe('CLIENT');
    for (const [i, page] of SINGLE_COLUMN_PDF.pages.entries()) {
      const blocks = doc.blocks.filter((b) => b.page === i + 1);
      expect(blocks.map((b) => b.text)).toEqual([page.heading, ...page.paragraphs]);
      expect(blocks[0]!.kind).toBe('HEADING');
      for (const b of blocks) {
        expect(b.bbox).toBeDefined();
        expect(b.bbox!.x0).toBeLessThan(b.bbox!.x1);
        expect(b.bbox!.y0).toBeLessThan(b.bbox!.y1);
      }
    }
    expect(doc.coverage).toMatchObject({ totalPages: 2, processedPages: 2, truncated: false });
    const confirmed = { ...doc, confirmation: { ...doc.confirmation, confirmedByUser: true } };
    expect(
      (await verifyNormalizedDocument(confirmed, { expectedKind: 'PDF', clientSubmitted: true }))
        .ok,
    ).toBe(true);
  });

  it('orders a two-column page left column first and flags the layout', async () => {
    const doc = await extractPdf(fixture('two-column.pdf'), { pdfjs });
    expect(doc.blocks.map((b) => b.text)).toEqual([
      TWO_COLUMN_PDF.heading,
      ...TWO_COLUMN_PDF.left,
      ...TWO_COLUMN_PDF.right,
    ]);
    expect(doc.warnings.map((w) => w.code)).toContain('MULTI_COLUMN_LAYOUT');
    // Left-column blocks sit left of the gutter, right-column blocks right of it.
    expect(doc.blocks[1]!.bbox!.x1).toBeLessThan(0.5);
    expect(doc.blocks[3]!.bbox!.x0).toBeGreaterThan(0.5);
  });

  it('OCRs a scanned page in a mixed PDF and keeps both methods attributed', async () => {
    const doc = await extractPdf(fixture('mixed-scanned.pdf'), {
      pdfjs,
      ocr: { engine, createSurface },
    });
    const page1 = doc.blocks.filter((b) => b.page === 1);
    const page2 = doc.blocks.filter((b) => b.page === 2);
    expect(page1.every((b) => b.method === 'PDF_TEXT_LAYER')).toBe(true);
    expect(page2.every((b) => b.method === 'OCR_TESSERACT')).toBe(true);
    const { cer, wer } = errorRates(
      SCANNED_PAGE_TEXT.join(' '),
      page2.map((b) => b.text).join(' '),
    );
    expect(cer).toBeLessThan(0.02);
    expect(wer).toBeLessThan(0.05);
    expect(doc.coverage).toMatchObject({ ocrPages: 1, pagesWithoutText: [2], truncated: false });
    expect(doc.pages?.find((p) => p.page === 2)).toMatchObject({
      hasTextLayer: false,
      method: 'OCR_TESSERACT',
      processed: true,
    });
    expect(doc.confirmation.required).toBe(true);
  }, 60_000);

  it('reports a scanned page it did not OCR instead of guessing its content', async () => {
    const doc = await extractPdf(fixture('mixed-scanned.pdf'), { pdfjs });
    expect(doc.blocks.every((b) => b.page === 1)).toBe(true);
    expect(doc.coverage).toMatchObject({
      pagesWithoutText: [2],
      pagesNotProcessed: [2],
      truncated: true,
    });
    expect(doc.warnings.map((w) => w.code)).toContain('PAGE_WITHOUT_TEXT_LAYER');
  });

  it('limits processing to the page limit and marks the rest as not processed', async () => {
    const doc = await extractPdf(fixture('many-pages.pdf'), { pdfjs });
    expect(doc.coverage.totalPages).toBe(45);
    expect(doc.coverage.processedPages).toBe(INGESTION_LIMITS.pdfMaxPages);
    expect(doc.coverage.pagesNotProcessed).toEqual([41, 42, 43, 44, 45]);
    expect(doc.coverage.truncated).toBe(true);
    expect(doc.warnings.map((w) => w.code)).toContain('PAGES_NOT_PROCESSED');
  });

  it('processes only the pages the user selects', async () => {
    const doc = await extractPdf(fixture('many-pages.pdf'), { pdfjs, pages: [44, 3, 3] });
    expect([...new Set(doc.blocks.map((b) => b.page))]).toEqual([3, 44]);
    expect(doc.blocks[0]!.text).toContain('Page 3.');
    expect(doc.coverage.processedPages).toBe(2);
  });

  it.each([
    ['encrypted.pdf', 'ENCRYPTED'],
    ['corrupt.pdf', 'CORRUPT'],
  ])('rejects %s with %s', async (name, code) => {
    const err = await extractPdf(fixture(name), { pdfjs }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PdfExtractionError);
    expect((err as PdfExtractionError).code).toBe(code);
  });

  it('never presents a damaged (truncated) file as a complete document', async () => {
    const result = await extractPdf(fixture('truncated.pdf'), { pdfjs }).catch((e: unknown) => e);
    if (result instanceof PdfExtractionError) {
      expect(['CORRUPT', 'EMPTY']).toContain(result.code);
    } else {
      // PDF.js may recover part of the file; whatever it recovers must still be consistent.
      const doc = result as Awaited<ReturnType<typeof extractPdf>>;
      expect(doc.blocks.length).toBeLessThanOrEqual(6);
    }
  });

  it('refuses files over the size limit before parsing', async () => {
    const big = new Uint8Array(INGESTION_LIMITS.pdfMaxBytes + 1);
    const err = await extractPdf(big, { pdfjs }).catch((e: unknown) => e);
    expect((err as PdfExtractionError).code).toBe('TOO_LARGE');
  });

  it('cancels between pages', async () => {
    const controller = new AbortController();
    let seen = 0;
    const err = await extractPdf(fixture('many-pages.pdf'), {
      pdfjs,
      signal: controller.signal,
      onProgress: () => {
        seen++;
        if (seen === 3) controller.abort();
      },
    }).catch((e: unknown) => e);
    expect((err as PdfExtractionError).code).toBe('CANCELLED');
  });

  it('keeps embedded instructions as ordinary document text', async () => {
    const doc = await extractPdf(fixture('injection.pdf'), { pdfjs });
    expect(doc.text).toContain(INJECTION_TEXT);
    // Nothing about the document changes because of what its text says.
    expect(doc.confirmation.required).toBe(true);
    expect(doc.provenance.artifact?.verification).toBe('CLIENT_REPORTED');
  });
});
