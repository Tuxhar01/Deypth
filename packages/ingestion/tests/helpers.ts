import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createTesseractEngine, type OcrEngine, type TesseractModule } from '../src/ocr-extractor';
import type { PdfjsModule, RenderSurface } from '../src/pdf-extractor';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

export const fixture = (name: string): Uint8Array =>
  new Uint8Array(fs.readFileSync(path.join(here, '../fixtures/files', name)));
export const fixtureText = (name: string): string =>
  fs.readFileSync(path.join(here, '../fixtures/files', name), 'utf8');

/** Real PDF.js (Node legacy build) with its worker module, no network. */
export async function loadPdfjs(): Promise<PdfjsModule> {
  const lib = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfjsModule & {
    GlobalWorkerOptions: { workerSrc: string };
  };
  lib.GlobalWorkerOptions.workerSrc = pathToFileURL(
    require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),
  ).href;
  return lib;
}

/** Local trained data shipped in @tesseract.js-data/eng (best_int LSTM model). */
export function langDir(): string {
  const pkg = path.dirname(require.resolve('@tesseract.js-data/eng/package.json'));
  return path.join(pkg, '4.0.0_best_int');
}

/** Real Tesseract.js engine running in a Node worker thread with local assets only. */
export async function createNodeOcrEngine(): Promise<OcrEngine> {
  const tesseract = (await import('tesseract.js')) as unknown as {
    default?: TesseractModule;
  } & TesseractModule;
  const cachePath = fs.mkdtempSync(path.join(os.tmpdir(), 'deypth-ocr-'));
  return createTesseractEngine(tesseract.default ?? tesseract, {
    langPath: langDir(),
    cachePath,
    cacheMethod: 'none',
    gzip: true,
  });
}

/** @napi-rs/canvas surface for rendering scanned PDF pages in Node. */
export async function nodeSurfaceFactory(): Promise<(w: number, h: number) => RenderSurface> {
  const { createCanvas } = await import('@napi-rs/canvas');
  return (width, height) => {
    const canvas = createCanvas(width, height);
    return {
      canvas,
      context: canvas.getContext('2d'),
      width,
      height,
      ocrInput: () => canvas.toBuffer('image/png'),
      release: () => {
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  };
}

/** Levenshtein distance over arrays (characters or words). */
export function editDistance<T>(a: T[], b: T[]): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();

/** Character and word error rates of `hyp` against `ref` after whitespace normalization. */
export function errorRates(ref: string, hyp: string): { cer: number; wer: number } {
  const r = norm(ref);
  const h = norm(hyp);
  const cer = editDistance([...r], [...h]) / Math.max(1, r.length);
  const rw = r.split(' ');
  const wer = editDistance(rw, h.split(' ')) / Math.max(1, rw.length);
  return { cer, wer };
}
