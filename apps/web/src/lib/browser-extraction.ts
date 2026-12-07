/**
 * Browser-side PDF and image extraction. PDF.js and Tesseract.js are loaded only when a user
 * picks a file, from this origin's /vendor directory (copied at build by
 * scripts/copy-vendor-assets.mjs). Files are processed locally and never uploaded; the server
 * receives only the extracted, user-confirmed text blocks.
 */
import { INGESTION_LIMITS, validateImage, type NormalizedDocument } from '@ghostwriter/ingestion';
import type { OcrEngine } from '@ghostwriter/ingestion';

export type ExtractionProgress = { label: string; fraction?: number };

const VENDOR = '/vendor';

function absolute(path: string): string {
  return new URL(path, window.location.origin).href;
}

/**
 * An OCR engine that starts the Tesseract worker on first use, so text-layer PDFs never load the
 * OCR model. Cancellation terminates the worker.
 */
function lazyOcrEngine(onProgress: (p: ExtractionProgress) => void): OcrEngine & {
  started: () => boolean;
} {
  let engine: Promise<OcrEngine> | null = null;
  const start = async (): Promise<OcrEngine> => {
    onProgress({ label: 'Loading the text recognition model (about 7 MB, first use only)…' });
    const [tesseract, { createTesseractEngine }] = await Promise.all([
      import('tesseract.js'),
      import('@ghostwriter/ingestion/ocr'),
    ]);
    const mod = (tesseract as unknown as { default?: unknown }).default ?? tesseract;
    return createTesseractEngine(mod as Parameters<typeof createTesseractEngine>[0], {
      workerPath: absolute(`${VENDOR}/tesseract/worker.min.js`),
      corePath: absolute(`${VENDOR}/tesseract/`),
      langPath: absolute(`${VENDOR}/tesseract/lang`),
      cacheMethod: 'none',
      gzip: true,
      onProgress: (fraction) => onProgress({ label: 'Recognizing text…', fraction }),
    });
  };
  return {
    started: () => engine !== null,
    async recognize(image, signal) {
      engine ??= start();
      return (await engine).recognize(image, signal);
    },
    async terminate() {
      if (engine) await (await engine).terminate().catch(() => undefined);
    },
  };
}

export async function extractPdfInBrowser(
  file: File,
  options: { pages?: number[]; signal: AbortSignal; onProgress: (p: ExtractionProgress) => void },
): Promise<NormalizedDocument> {
  if (file.size > INGESTION_LIMITS.pdfMaxBytes) {
    throw new Error(
      `This PDF is ${(file.size / 1048576).toFixed(1)} MB; the limit is ${INGESTION_LIMITS.pdfMaxBytes / 1048576} MB.`,
    );
  }
  options.onProgress({ label: 'Loading the PDF reader…' });
  const [pdfjs, { extractPdf }] = await Promise.all([
    import('pdfjs-dist'),
    import('@ghostwriter/ingestion/pdf'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = `${VENDOR}/pdfjs/pdf.worker.min.mjs`;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const engine = lazyOcrEngine(options.onProgress);
  try {
    return await extractPdf(bytes, {
      pdfjs: pdfjs as unknown as Parameters<typeof extractPdf>[1]['pdfjs'],
      filename: file.name,
      ...(options.pages ? { pages: options.pages } : {}),
      signal: options.signal,
      ocr: {
        engine,
        createSurface: (width, height) => {
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          return {
            canvas,
            context,
            width,
            height,
            ocrInput: () => canvas,
            release: () => {
              canvas.width = 0;
              canvas.height = 0;
            },
          };
        },
      },
      onProgress: (p) =>
        options.onProgress({
          label:
            p.phase === 'ocr'
              ? `Recognizing scanned page ${p.page} (${p.total} pages selected)…`
              : `Reading page ${p.page} (${p.total} pages selected)…`,
        }),
    });
  } finally {
    await engine.terminate();
  }
}

export async function extractImageInBrowser(
  file: File,
  options: { signal: AbortSignal; onProgress: (p: ExtractionProgress) => void },
): Promise<NormalizedDocument> {
  if (file.size > INGESTION_LIMITS.imageMaxBytes) {
    throw new Error(
      `This image is ${(file.size / 1048576).toFixed(1)} MB; the limit is ${INGESTION_LIMITS.imageMaxBytes / 1048576} MB.`,
    );
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Header checks (type by magic bytes, dimensions, decoded pixels) run before any decoding.
  validateImage(bytes);
  options.onProgress({ label: 'Decoding the image…' });
  const bitmap = await createImageBitmap(new Blob([bytes], { type: file.type || 'image/png' }), {
    imageOrientation: 'from-image',
  });
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { extractImage } = await import('@ghostwriter/ingestion/ocr');
  const engine = lazyOcrEngine(options.onProgress);
  try {
    return await extractImage(bytes, {
      engine,
      decoded: canvas,
      filename: file.name,
      signal: options.signal,
    });
  } finally {
    await engine.terminate();
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** PDF by magic bytes, otherwise an image type, otherwise unsupported. */
export async function sniffFileKind(file: File): Promise<'PDF' | 'IMAGE' | null> {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) return 'PDF';
  const png = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  const jpeg = head[0] === 0xff && head[1] === 0xd8;
  const webp =
    head[0] === 0x52 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x46 &&
    head[8] === 0x57 &&
    head[9] === 0x45 &&
    head[10] === 0x42 &&
    head[11] === 0x50;
  return png || jpeg || webp ? 'IMAGE' : null;
}

/** Parses "1-3, 7" into sorted unique 1-based pages. Returns null on invalid input. */
export function parsePageRange(input: string, max = 100_000): number[] | null {
  const pages = new Set<number>();
  for (const part of input
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a || b > max) return null;
    for (let p = a; p <= b; p++) {
      pages.add(p);
      if (pages.size > INGESTION_LIMITS.pdfMaxPages) return null;
    }
  }
  return pages.size > 0 ? [...pages].sort((x, y) => x - y) : null;
}
