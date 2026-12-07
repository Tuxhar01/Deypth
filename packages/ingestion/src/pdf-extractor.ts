import { finalizeDocument, sanitizeFilename, sha256Hex, type DraftBlock } from './assemble';
import { linesToBlocks, type PositionedLine } from './layout';
import { EXTRACTOR_VERSIONS, INGESTION_LIMITS } from './limits';
import { OcrCancelledError, recognitionToDrafts, type OcrEngine } from './ocr-extractor';
import type { ExtractionWarning, NormalizedDocument, PageInfo } from './schema';

/** The parts of pdfjs-dist this module uses (browser build or the Node legacy build). */
export interface PdfjsModule {
  getDocument: (params: Record<string, unknown>) => {
    promise: Promise<PdfDocument>;
    destroy: () => Promise<void>;
  };
}
interface PdfDocument {
  numPages: number;
  getPage: (n: number) => Promise<PdfPage>;
  getMetadata: () => Promise<{ info?: Record<string, unknown> }>;
}
interface PdfViewport {
  width: number;
  height: number;
  convertToViewportPoint: (x: number, y: number) => number[];
}
interface PdfPage {
  getViewport: (o: { scale: number }) => PdfViewport;
  getTextContent: (o?: Record<string, unknown>) => Promise<{ items: unknown[] }>;
  render: (o: Record<string, unknown>) => { promise: Promise<void>; cancel: () => void };
  cleanup: () => void;
}
interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
}

export class PdfExtractionError extends Error {
  constructor(
    readonly code:
      'TOO_LARGE' | 'ENCRYPTED' | 'CORRUPT' | 'EMPTY' | 'CANCELLED' | 'NO_PAGES_SELECTED',
    message: string,
  ) {
    super(message);
    this.name = 'PdfExtractionError';
  }
}

/** A canvas-like surface for rendering a scanned page before OCR. */
export interface RenderSurface {
  canvas: unknown;
  context: unknown;
  width: number;
  height: number;
  /** What the OCR engine receives: the canvas itself in browsers, encoded PNG bytes in Node. */
  ocrInput: () => unknown | Promise<unknown>;
  release: () => void;
}

export interface PdfExtractionOptions {
  pdfjs: PdfjsModule;
  filename?: string;
  /** 1-based pages to process. Default: the first `pdfMaxPages` pages. */
  pages?: number[];
  /** Pages without a text layer to OCR (subset of `pages`). Default: the first `ocrMaxPdfPages` of them. */
  ocrPages?: number[];
  /** OCR fallback for pages without a text layer. Omit to skip OCR (pages are reported, not guessed). */
  ocr?: {
    engine: OcrEngine;
    createSurface: (width: number, height: number) => RenderSurface;
  };
  signal?: AbortSignal;
  onProgress?: (p: { phase: 'parse' | 'text' | 'ocr'; page: number; total: number }) => void;
  documentId?: string;
  now?: Date;
  /** pdfjs worker setting passthrough (browser sets GlobalWorkerOptions separately). */
  extraParams?: Record<string, unknown>;
}

/**
 * Reads a PDF with PDF.js. Active content is disabled: no eval, no XFA, no font-face
 * injection, no auto-fetching, no scripting (PDF.js only runs document JavaScript in its viewer
 * sandbox, which is not loaded). Attachments are never opened.
 *
 * Text pages are reconstructed into blocks with page numbers, boxes and a two-column reading
 * order heuristic. Pages without a usable text layer are reported and, when an OCR engine is
 * given, rendered and recognized up to the OCR page limit. Pages past the page limit or not
 * selected are listed as not processed; the result is marked truncated and never described as
 * the whole document.
 */
export async function extractPdf(
  data: Uint8Array,
  options: PdfExtractionOptions,
): Promise<NormalizedDocument> {
  const limits = INGESTION_LIMITS;
  if (data.length > limits.pdfMaxBytes) {
    throw new PdfExtractionError(
      'TOO_LARGE',
      `PDF is ${(data.length / 1048576).toFixed(1)} MB; the limit is ${limits.pdfMaxBytes / 1048576} MB.`,
    );
  }
  const artifactSha256 = await sha256Hex(data);
  const now = options.now ?? new Date();
  const checkCancel = () => {
    if (options.signal?.aborted)
      throw new PdfExtractionError('CANCELLED', 'PDF extraction was cancelled.');
  };
  checkCancel();

  const task = options.pdfjs.getDocument({
    // PDF.js may transfer (detach) the buffer it receives; give it a copy.
    data: data.slice(),
    isEvalSupported: false,
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    stopAtErrors: false,
    verbosity: 0,
    ...(options.extraParams ?? {}),
  });
  const onAbort = () => void task.destroy();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  let doc: PdfDocument;
  try {
    doc = await task.promise;
  } catch (err) {
    options.signal?.removeEventListener('abort', onAbort);
    checkCancel();
    const name = (err as { name?: string })?.name ?? '';
    if (name === 'PasswordException') {
      throw new PdfExtractionError(
        'ENCRYPTED',
        'This PDF is password-protected. Remove the password and try again.',
      );
    }
    throw new PdfExtractionError('CORRUPT', 'This file could not be read as a PDF.');
  }

  try {
    return await extractPages(doc, data, artifactSha256, now, options, checkCancel);
  } catch (err) {
    if (options.signal?.aborted)
      throw new PdfExtractionError('CANCELLED', 'PDF extraction was cancelled.');
    throw err;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    await task.destroy().catch(() => undefined);
  }
}

async function extractPages(
  doc: PdfDocument,
  data: Uint8Array,
  artifactSha256: string,
  now: Date,
  options: PdfExtractionOptions,
  checkCancel: () => void,
): Promise<NormalizedDocument> {
  const limits = INGESTION_LIMITS;
  {
    const total = doc.numPages;
    if (total < 1) throw new PdfExtractionError('EMPTY', 'The PDF has no pages.');
    const requested = (options.pages ?? Array.from({ length: total }, (_, i) => i + 1))
      .filter((p) => Number.isInteger(p) && p >= 1 && p <= total)
      .sort((a, b) => a - b);
    const unique = Array.from(new Set(requested));
    if (unique.length === 0)
      throw new PdfExtractionError('NO_PAGES_SELECTED', 'Select at least one page.');
    const pagesToProcess = unique.slice(0, limits.pdfMaxPages);
    const notProcessed = Array.from({ length: total }, (_, i) => i + 1).filter(
      (p) => !pagesToProcess.includes(p),
    );

    const warnings: ExtractionWarning[] = [];
    const drafts: DraftBlock[] = [];
    const pageInfos: PageInfo[] = [];
    const textlessPages: number[] = [];
    let ocrCount = 0;
    const ocrAllowed = new Set(
      (options.ocrPages ?? pagesToProcess).filter((p) => pagesToProcess.includes(p)),
    );

    for (const pageNumber of pagesToProcess) {
      checkCancel();
      options.onProgress?.({ phase: 'text', page: pageNumber, total: pagesToProcess.length });
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent({ includeMarkedContent: false });
      const lines = itemsToLines(content.items as PdfTextItem[], viewport);
      const chars = lines.reduce((s, l) => s + l.text.trim().length, 0);
      const hasTextLayer = chars >= limits.pdfPageMinUsefulChars;

      if (hasTextLayer) {
        const layout = linesToBlocks(lines, pageNumber, 'PDF_TEXT_LAYER');
        drafts.push(...layout.blocks);
        warnings.push(...layout.warnings);
        pageInfos.push({
          page: pageNumber,
          hasTextLayer: true,
          method: 'PDF_TEXT_LAYER',
          processed: true,
          charCount: layout.blocks.reduce((s, b) => s + b.text.length, 0),
          blockCount: layout.blocks.length,
          widthPt: viewport.width,
          heightPt: viewport.height,
        });
        page.cleanup();
        continue;
      }

      textlessPages.push(pageNumber);
      const canOcr =
        !!options.ocr && ocrAllowed.has(pageNumber) && ocrCount < limits.ocrMaxPdfPages;
      if (!canOcr) {
        pageInfos.push({
          page: pageNumber,
          hasTextLayer: false,
          method: null,
          processed: false,
          charCount: 0,
          blockCount: 0,
          widthPt: viewport.width,
          heightPt: viewport.height,
        });
        page.cleanup();
        continue;
      }

      options.onProgress?.({ phase: 'ocr', page: pageNumber, total: pagesToProcess.length });
      const scale = Math.min(
        3,
        limits.ocrRenderMaxEdge / Math.max(viewport.width, viewport.height),
      );
      const renderViewport = page.getViewport({ scale });
      const surface = options.ocr!.createSurface(
        Math.ceil(renderViewport.width),
        Math.ceil(renderViewport.height),
      );
      try {
        const render = page.render({
          canvasContext: surface.context,
          canvas: surface.canvas,
          viewport: renderViewport,
        });
        await render.promise;
        checkCancel();
        const rec = await options.ocr!.engine.recognize(await surface.ocrInput(), options.signal);
        const {
          drafts: ocrDrafts,
          warnings: ocrWarnings,
          meanConfidence,
        } = recognitionToDrafts(
          { ...rec, width: surface.width, height: surface.height },
          pageNumber,
        );
        ocrCount++;
        drafts.push(...ocrDrafts);
        warnings.push(...ocrWarnings.filter((w) => w.code !== 'IMAGE_CROPPED_CONTENT_POSSIBLE'));
        pageInfos.push({
          page: pageNumber,
          hasTextLayer: false,
          method: 'OCR_TESSERACT',
          processed: true,
          charCount: ocrDrafts.reduce((s, b) => s + b.text.length, 0),
          blockCount: ocrDrafts.length,
          ocrMeanConfidence: Math.max(0, Math.min(1, meanConfidence)),
          widthPt: viewport.width,
          heightPt: viewport.height,
        });
      } catch (err) {
        if (err instanceof OcrCancelledError)
          throw new PdfExtractionError('CANCELLED', 'OCR was cancelled.');
        throw err;
      } finally {
        surface.release();
        page.cleanup();
      }
    }

    for (const p of textlessPages) {
      const info = pageInfos.find((i) => i.page === p);
      warnings.push({
        code: 'PAGE_WITHOUT_TEXT_LAYER',
        message: info?.processed
          ? `Page ${p} has no text layer; its text comes from OCR.`
          : `Page ${p} has no text layer and was not OCR-processed; its content is not included.`,
        page: p,
      });
    }
    const skippedOcr = textlessPages.filter((p) => !pageInfos.find((i) => i.page === p)?.processed);
    if (options.ocr && skippedOcr.length > 0 && ocrCount >= limits.ocrMaxPdfPages) {
      warnings.push({
        code: 'OCR_PAGE_LIMIT_REACHED',
        message: `OCR is limited to ${limits.ocrMaxPdfPages} pages per document; select the scanned pages you need.`,
      });
    }
    if (notProcessed.length > 0) {
      warnings.push({
        code: 'PAGES_NOT_PROCESSED',
        message: `${notProcessed.length} of ${total} pages were not processed (page limit ${limits.pdfMaxPages} or not selected).`,
      });
    }

    const info = (await doc.getMetadata().catch(() => ({ info: undefined }))).info ?? {};
    const title =
      typeof info['Title'] === 'string' && info['Title'].trim()
        ? String(info['Title']).trim().slice(0, 500)
        : undefined;
    const author =
      typeof info['Author'] === 'string' && info['Author'].trim()
        ? String(info['Author']).trim().slice(0, 300)
        : undefined;

    const truncated = notProcessed.length > 0 || skippedOcr.length > 0;
    return await finalizeDocument({
      documentId: options.documentId ?? crypto.randomUUID(),
      kind: 'PDF',
      metadata: {
        ...(options.filename ? { filename: sanitizeFilename(options.filename) } : {}),
        ...(title ? { title } : {}),
        ...(author ? { author } : {}),
      },
      drafts,
      pages: pageInfos,
      warnings,
      coverage: {
        totalPages: total,
        processedPages: pageInfos.filter((p) => p.processed).length,
        ocrPages: ocrCount,
        pagesWithoutText: textlessPages,
        pagesNotProcessed: [...notProcessed, ...skippedOcr].sort((a, b) => a - b),
        truncated,
        ...(truncated
          ? {
              truncationReason:
                'Some pages were not processed; their content is not part of this document.',
            }
          : {}),
      },
      provenance: {
        extraction: {
          location: 'CLIENT',
          method: 'PDF_TEXT_LAYER',
          extractorVersion:
            ocrCount > 0
              ? `${EXTRACTOR_VERSIONS.PDF_TEXT_LAYER}+${EXTRACTOR_VERSIONS.OCR_TESSERACT}`
              : EXTRACTOR_VERSIONS.PDF_TEXT_LAYER,
          extractedAt: now.toISOString(),
        },
        artifact: {
          sha256: artifactSha256,
          byteLength: data.length,
          mimeType: 'application/pdf',
          verification: 'CLIENT_REPORTED',
        },
        metadataVerification:
          options.filename || title || author ? 'CLIENT_REPORTED' : 'NOT_AVAILABLE',
        history: [
          {
            step: 'EXTRACTED',
            at: now.toISOString(),
            detail: `${pagesToProcess.length} of ${total} pages`,
          },
          ...(ocrCount > 0
            ? [{ step: 'OCR' as const, at: now.toISOString(), detail: `${ocrCount} pages` }]
            : []),
          ...(truncated ? [{ step: 'TRUNCATED' as const, at: now.toISOString() }] : []),
        ],
      },
      confirmationRequired: true,
    });
  }
}

/**
 * Groups PDF.js text items into lines in normalized top-left coordinates. Items on the same
 * baseline join when the horizontal gap is under 1.5x the font height; a larger gap (a column
 * gutter or a table cell) starts a new line.
 */
export function itemsToLines(items: PdfTextItem[], viewport: PdfViewport): PositionedLine[] {
  type Piece = { text: string; x0: number; x1: number; base: number; h: number };
  const pieces: Piece[] = [];
  for (const item of items) {
    if (typeof item?.str !== 'string' || !item.str || !Array.isArray(item.transform)) continue;
    const [, , c = 0, d = 0, e = 0, f = 0] = item.transform;
    const fontH = Math.hypot(c, d) || item.height || 10;
    const [x, y] = viewport.convertToViewportPoint(e, f);
    if (!Number.isFinite(x!) || !Number.isFinite(y!)) continue;
    pieces.push({ text: item.str, x0: x!, x1: x! + (item.width || 0), base: y!, h: fontH });
  }
  pieces.sort((a, b) =>
    Math.abs(a.base - b.base) < Math.min(a.h, b.h) * 0.4 ? a.x0 - b.x0 : a.base - b.base,
  );
  const lines: PositionedLine[] = [];
  let cur: Piece[] = [];
  const flush = () => {
    if (cur.length === 0) return;
    let text = '';
    for (const [i, p] of cur.entries()) {
      if (i > 0) {
        const gap = p.x0 - cur[i - 1]!.x1;
        if (gap > p.h * 0.15 && !text.endsWith(' ') && !p.text.startsWith(' ')) text += ' ';
      }
      text += p.text;
    }
    const h = Math.max(...cur.map((p) => p.h));
    const x0 = Math.min(...cur.map((p) => p.x0));
    const x1 = Math.max(...cur.map((p) => p.x1));
    const base = cur[0]!.base;
    const W = viewport.width;
    const H = viewport.height;
    lines.push({
      text,
      x0: x0 / W,
      x1: Math.min(1, x1 / W),
      y0: Math.max(0, (base - h) / H),
      y1: Math.min(1, (base + h * 0.25) / H),
      height: h / H,
    });
    cur = [];
  };
  for (const p of pieces) {
    const last = cur[cur.length - 1];
    if (
      last &&
      (Math.abs(p.base - last.base) > Math.min(p.h, last.h) * 0.4 || p.x0 - last.x1 > p.h * 1.5)
    ) {
      flush();
    }
    cur.push(p);
  }
  flush();
  return lines;
}
