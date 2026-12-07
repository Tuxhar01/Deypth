import { finalizeDocument, sanitizeFilename, sha256Hex, type DraftBlock } from './assemble';
import { validateImage } from './image-header';
import { linesToBlocks, type PositionedLine } from './layout';
import { EXTRACTOR_VERSIONS, INGESTION_LIMITS } from './limits';
import type { BoundingBox, ExtractionWarning, NormalizedDocument } from './schema';

interface PixelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Engine-neutral OCR output in pixel coordinates; confidences are 0-100 as Tesseract reports. */
export interface OcrWord {
  text: string;
  confidence: number;
  bbox: PixelBox;
}
export interface OcrLine {
  text: string;
  confidence: number;
  bbox: PixelBox;
  words: OcrWord[];
}
export interface OcrParagraph {
  bbox: PixelBox;
  lines: OcrLine[];
}
export interface OcrRecognition {
  width: number;
  height: number;
  paragraphs: OcrParagraph[];
  /** Rotation (radians) Tesseract applied, when auto-rotation ran. */
  rotateRadians?: number;
}

/** Anything Tesseract.js accepts: canvas, ImageBitmap, Blob/File in the browser; Buffer in Node. */
export type OcrImageInput = unknown;

export interface OcrEngine {
  recognize(image: OcrImageInput, signal?: AbortSignal): Promise<OcrRecognition>;
  terminate(): Promise<void>;
}

export class OcrCancelledError extends Error {
  constructor() {
    super('OCR was cancelled.');
    this.name = 'OcrCancelledError';
  }
}

/** Minimal surface of tesseract.js used here, so the library can be injected or lazy-loaded. */
export interface TesseractModule {
  createWorker: (
    langs: string,
    oem?: number,
    options?: Record<string, unknown>,
  ) => Promise<TesseractWorker>;
}
interface TesseractWorker {
  recognize: (
    image: unknown,
    options?: Record<string, unknown>,
    output?: Record<string, boolean>,
  ) => Promise<{ data: TesseractData }>;
  terminate: () => Promise<unknown>;
}
interface TesseractBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface TesseractData {
  rotateRadians?: number | null;
  imageColor?: unknown;
  blocks?: Array<{
    bbox: TesseractBox;
    paragraphs: Array<{
      bbox: TesseractBox;
      lines: Array<{
        text: string;
        confidence: number;
        bbox: TesseractBox;
        words: Array<{ text: string; confidence: number; bbox: TesseractBox }>;
      }>;
    }>;
  }> | null;
}

export interface TesseractEngineOptions {
  /** Paths to locally hosted assets. Nothing is fetched from a CDN. */
  workerPath?: string;
  corePath?: string;
  langPath: string;
  /** Node only: where trained data is cached. */
  cachePath?: string;
  /** Browser: avoid IndexedDB caching of trained data. */
  cacheMethod?: 'none' | 'write' | 'readOnly' | 'refresh';
  gzip?: boolean;
  onProgress?: (progress: number) => void;
}

/**
 * Wraps one Tesseract.js worker (LSTM engine, English). The worker runs off the main thread.
 * Cancellation terminates the worker, because Tesseract cannot stop a recognition mid-way; a new
 * engine must be created afterwards.
 */
export async function createTesseractEngine(
  tesseract: TesseractModule,
  options: TesseractEngineOptions,
): Promise<OcrEngine> {
  const worker = await tesseract.createWorker('eng', 1, {
    langPath: options.langPath,
    ...(options.workerPath ? { workerPath: options.workerPath } : {}),
    ...(options.corePath ? { corePath: options.corePath } : {}),
    ...(options.cachePath ? { cachePath: options.cachePath } : {}),
    cacheMethod: options.cacheMethod ?? 'none',
    gzip: options.gzip ?? true,
    ...(options.onProgress
      ? {
          logger: (m: { status?: string; progress?: number }) => {
            if (m.status === 'recognizing text' && typeof m.progress === 'number') {
              options.onProgress?.(m.progress);
            }
          },
        }
      : {}),
  });
  let terminated = false;
  const terminate = async () => {
    if (terminated) return;
    terminated = true;
    await worker.terminate();
  };
  return {
    terminate,
    async recognize(image, signal) {
      if (terminated) throw new Error('OCR engine was terminated.');
      if (signal?.aborted) throw new OcrCancelledError();
      let onAbort: (() => void) | undefined;
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => {
          void terminate();
          reject(new OcrCancelledError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      try {
        const result = await Promise.race([
          worker.recognize(image, { rotateAuto: true }, { blocks: true, text: false }),
          aborted,
        ]);
        return toRecognition(result.data, image);
      } finally {
        if (onAbort) signal?.removeEventListener('abort', onAbort);
      }
    },
  };
}

function toRecognition(data: TesseractData, image: unknown): OcrRecognition {
  const paragraphs: OcrParagraph[] = [];
  let maxX = 0;
  let maxY = 0;
  for (const block of data.blocks ?? []) {
    for (const p of block.paragraphs) {
      const lines: OcrLine[] = p.lines.map((l) => ({
        text: l.text.replace(/\s+$/, ''),
        confidence: l.confidence,
        bbox: l.bbox,
        words: l.words.map((w) => ({ text: w.text, confidence: w.confidence, bbox: w.bbox })),
      }));
      maxX = Math.max(maxX, p.bbox.x1);
      maxY = Math.max(maxY, p.bbox.y1);
      paragraphs.push({ bbox: p.bbox, lines });
    }
  }
  const dims = imageDimensions(image);
  return {
    width: dims?.width ?? Math.max(1, maxX),
    height: dims?.height ?? Math.max(1, maxY),
    paragraphs,
    ...(data.rotateRadians ? { rotateRadians: data.rotateRadians } : {}),
  };
}

function imageDimensions(image: unknown): { width: number; height: number } | null {
  const o = image as { width?: unknown; height?: unknown } | null;
  if (o && typeof o.width === 'number' && typeof o.height === 'number') {
    return { width: o.width, height: o.height };
  }
  return null;
}

const norm = (b: PixelBox, w: number, h: number): BoundingBox => ({
  x0: Math.min(1, Math.max(0, b.x0 / w)),
  y0: Math.min(1, Math.max(0, b.y0 / h)),
  x1: Math.min(1, Math.max(0, b.x1 / w)),
  y1: Math.min(1, Math.max(0, b.y1 / h)),
});

/**
 * Converts OCR output into draft blocks. Tesseract's lines are split wherever the gap between
 * neighbouring words exceeds 1.5x the line height (Tesseract can join text across a column
 * gutter into one line), then the shared layout engine groups lines into blocks and orders
 * columns. Each block keeps its normalized box, mean word confidence and low-confidence words.
 */
export function recognitionToDrafts(
  rec: OcrRecognition,
  page: number,
  limits = INGESTION_LIMITS,
): { drafts: DraftBlock[]; warnings: ExtractionWarning[]; meanConfidence: number } {
  const W = Math.max(1, rec.width);
  const H = Math.max(1, rec.height);
  const lines: PositionedLine[] = [];
  let confSum = 0;
  let confCount = 0;
  for (const p of rec.paragraphs) {
    for (const line of p.lines) {
      const words = line.words.filter((w) => w.text.trim());
      if (words.length === 0) continue;
      const lineH = Math.max(1, line.bbox.y1 - line.bbox.y0);
      let segment: OcrWord[] = [];
      const pushSegment = () => {
        if (segment.length === 0) return;
        const box = {
          x0: Math.min(...segment.map((w) => w.bbox.x0)),
          y0: Math.min(...segment.map((w) => w.bbox.y0)),
          x1: Math.max(...segment.map((w) => w.bbox.x1)),
          y1: Math.max(...segment.map((w) => w.bbox.y1)),
        };
        const nb = norm(box, W, H);
        lines.push({
          text: segment.map((w) => w.text).join(' '),
          ...nb,
          // Lower-median word height: robust to descenders and punctuation.
          height:
            [...segment.map((w) => w.bbox.y1 - w.bbox.y0)].sort((a, b) => a - b)[
              Math.floor((segment.length - 1) / 2)
            ]! / H,
          ocrWords: segment.map((w) => ({
            text: w.text,
            confidence: Math.max(0, Math.min(1, w.confidence / 100)),
            bbox: norm(w.bbox, W, H),
          })),
        });
        segment = [];
      };
      for (const w of words) {
        const prev = segment[segment.length - 1];
        if (prev && w.bbox.x0 - prev.bbox.x1 > lineH * 1.5) pushSegment();
        segment.push(w);
        confSum += w.confidence;
        confCount++;
      }
      pushSegment();
    }
  }
  const layout = linesToBlocks(lines, page, 'OCR_TESSERACT', limits.ocrLowConfidence);
  const drafts = layout.blocks;
  const warnings: ExtractionWarning[] = [...layout.warnings];
  const meanConfidence = confCount ? confSum / confCount / 100 : 0;
  if (
    drafts.some((d) => (d.ocr?.lowConfidenceWords.length ?? 0) > 0) ||
    (confCount > 0 && meanConfidence < 0.75)
  ) {
    warnings.push({
      code: 'OCR_LOW_CONFIDENCE',
      message: `Some words were recognized with low confidence (mean ${(meanConfidence * 100).toFixed(0)}%). Check them before investigating; recognition confidence says nothing about factual accuracy.`,
      page,
    });
  }
  if (
    drafts.some(
      (d) =>
        d.bbox && (d.bbox.x0 < 0.01 || d.bbox.y0 < 0.01 || d.bbox.x1 > 0.99 || d.bbox.y1 > 0.99),
    )
  ) {
    warnings.push({
      code: 'IMAGE_CROPPED_CONTENT_POSSIBLE',
      message:
        'Text reaches the edge of the image; content may be cut off. Nothing outside the image is inferred.',
      page,
    });
  }
  return { drafts, warnings, meanConfidence };
}
export class ImageExtractionError extends Error {
  constructor(
    readonly code: 'INVALID_IMAGE' | 'CANCELLED' | 'NO_TEXT' | 'TOO_MUCH_TEXT' | 'OCR_FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'ImageExtractionError';
  }
}

export interface ImageExtractionOptions {
  engine: OcrEngine;
  /** What the engine should recognize (a decoded bitmap/canvas in the browser). Defaults to the bytes. */
  decoded?: OcrImageInput;
  filename?: string;
  signal?: AbortSignal;
  documentId?: string;
  now?: Date;
}

/**
 * Screenshot or document image: header validation (type by magic bytes, size, dimensions and
 * decoded pixels) before decoding, OCR, block reconstruction. The image is processed where this
 * runs (the browser in production) and is never uploaded; the server receives only the result.
 */
export async function extractImage(
  bytes: Uint8Array,
  options: ImageExtractionOptions,
): Promise<NormalizedDocument> {
  let header;
  try {
    header = validateImage(bytes);
  } catch (err) {
    throw new ImageExtractionError(
      'INVALID_IMAGE',
      err instanceof Error ? err.message : 'Invalid image.',
    );
  }
  const now = options.now ?? new Date();
  let rec: OcrRecognition;
  try {
    rec = await options.engine.recognize(options.decoded ?? bytes, options.signal);
  } catch (err) {
    if (err instanceof OcrCancelledError)
      throw new ImageExtractionError('CANCELLED', 'OCR was cancelled.');
    throw new ImageExtractionError('OCR_FAILED', 'Text recognition failed for this image.');
  }
  if (!imageDimensions(options.decoded ?? bytes)) {
    rec = { ...rec, width: header.width, height: header.height };
  }
  const { drafts, warnings, meanConfidence } = recognitionToDrafts(rec, 1);
  if (drafts.length === 0)
    throw new ImageExtractionError('NO_TEXT', 'No readable text was found in the image.');
  const charCount = drafts.reduce((s, d) => s + d.text.length + 2, 0);
  if (charCount > INGESTION_LIMITS.imageOcrMaxChars) {
    throw new ImageExtractionError(
      'TOO_MUCH_TEXT',
      `The image contains more than ${INGESTION_LIMITS.imageOcrMaxChars} characters of text. Crop it or split it.`,
    );
  }
  return finalizeDocument({
    documentId: options.documentId ?? crypto.randomUUID(),
    kind: 'IMAGE',
    metadata: options.filename ? { filename: sanitizeFilename(options.filename) } : {},
    drafts,
    pages: [
      {
        page: 1,
        hasTextLayer: false,
        method: 'OCR_TESSERACT',
        processed: true,
        charCount: drafts.reduce((s, d) => s + d.text.length, 0),
        blockCount: drafts.length,
        ocrMeanConfidence: Math.max(0, Math.min(1, meanConfidence)),
      },
    ],
    warnings,
    coverage: { totalPages: 1, processedPages: 1, ocrPages: 1, truncated: false },
    provenance: {
      extraction: {
        location: 'CLIENT',
        method: 'OCR_TESSERACT',
        extractorVersion: EXTRACTOR_VERSIONS.OCR_TESSERACT,
        extractedAt: now.toISOString(),
      },
      artifact: {
        sha256: await sha256Hex(bytes),
        byteLength: bytes.length,
        mimeType: header.mimeType,
        verification: 'CLIENT_REPORTED',
      },
      metadataVerification: options.filename ? 'CLIENT_REPORTED' : 'NOT_AVAILABLE',
      history: [
        {
          step: 'OCR',
          at: now.toISOString(),
          detail: `${header.width}x${header.height} ${header.mimeType}`,
        },
      ],
    },
    confirmationRequired: true,
  });
}
