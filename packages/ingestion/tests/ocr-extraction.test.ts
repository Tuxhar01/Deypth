import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateImage, ImageValidationError, readImageHeader } from '../src/image-header';
import { extractImage, type ImageExtractionError, type OcrEngine } from '../src/ocr-extractor';
import { buildInvestigationScope, mapScopeSpanToRegions } from '../src/assemble';
import {
  INJECTION_TEXT,
  SCREENSHOT_CLEAN,
  SCREENSHOT_NUMBERS,
  SCREENSHOT_TWO_COLUMN,
} from '../fixtures/ground-truth';
import { createNodeOcrEngine, errorRates, fixture } from './helpers';

/** Real Tesseract.js recognition of generated screenshots with local trained data. */
describe('Image OCR (real Tesseract.js)', () => {
  let engine: OcrEngine;
  beforeAll(async () => {
    engine = await createNodeOcrEngine();
  }, 60_000);
  afterAll(async () => {
    await engine.terminate();
  });

  it('recognizes a clean screenshot with low error and usable regions', async () => {
    const doc = await extractImage(fixture('screenshot-clean.png'), {
      engine,
      filename: 'clean.png',
    });
    const { cer, wer } = errorRates(
      SCREENSHOT_CLEAN.join(' '),
      doc.blocks.map((b) => b.text).join(' '),
    );
    expect(cer).toBeLessThan(0.02);
    expect(wer).toBeLessThan(0.05);
    expect(doc.blocks.map((b) => b.text)).toEqual(SCREENSHOT_CLEAN);
    expect(doc.blocks[0]!.kind).toBe('HEADING');
    for (const b of doc.blocks) {
      expect(b.method).toBe('OCR_TESSERACT');
      expect(b.page).toBe(1);
      expect(b.ocr!.meanConfidence).toBeGreaterThan(0.85);
      expect(b.bbox!.x1).toBeGreaterThan(b.bbox!.x0);
    }
    // Reading order follows the page from top to bottom.
    const ys = doc.blocks.map((b) => b.bbox!.y0);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    expect(doc.provenance.artifact).toMatchObject({
      mimeType: 'image/png',
      verification: 'CLIENT_REPORTED',
    });
    expect(doc.confirmation.required).toBe(true);
  }, 60_000);

  it('recognizes numbers exactly in a clean figure screenshot', async () => {
    const doc = await extractImage(fixture('screenshot-numbers.png'), { engine });
    expect(doc.blocks.map((b) => b.text)).toEqual(SCREENSHOT_NUMBERS);
  }, 60_000);

  it('orders a two-column screenshot column by column', async () => {
    const doc = await extractImage(fixture('screenshot-two-column.png'), { engine });
    expect(doc.blocks.map((b) => b.text)).toEqual([
      ...SCREENSHOT_TWO_COLUMN.left,
      ...SCREENSHOT_TWO_COLUMN.right,
    ]);
    expect(doc.warnings.map((w) => w.code)).toContain('MULTI_COLUMN_LAYOUT');
  }, 60_000);

  it('flags a low-resolution screenshot as low confidence and maps errors to claims', async () => {
    const doc = await extractImage(fixture('screenshot-lowres.png'), { engine });
    const { cer } = errorRates(SCREENSHOT_CLEAN.join(' '), doc.blocks.map((b) => b.text).join(' '));
    // Real recognition errors on this image; the system must say so rather than hide them.
    expect(cer).toBeGreaterThan(0.01);
    expect(doc.warnings.map((w) => w.code)).toContain('OCR_LOW_CONFIDENCE');
    const lowBlocks = doc.blocks.filter((b) => (b.ocr?.lowConfidenceWords.length ?? 0) > 0);
    expect(lowBlocks.length).toBeGreaterThan(0);
    const block = lowBlocks[0]!;
    const scope = buildInvestigationScope(
      { ...doc, confirmation: { ...doc.confirmation, confirmedByUser: true } },
      { blockIds: [block.id] },
    );
    const regions = mapScopeSpanToRegions(doc, scope, {
      startOffset: 0,
      endOffset: scope.text.length,
    });
    expect(regions[0]!.lowConfidenceOcr).toBe(true);
  }, 60_000);

  it('handles a slightly rotated screenshot', async () => {
    const doc = await extractImage(fixture('screenshot-rotated.png'), { engine });
    const { cer } = errorRates(SCREENSHOT_CLEAN.join(' '), doc.blocks.map((b) => b.text).join(' '));
    expect(cer).toBeLessThan(0.05);
  }, 60_000);

  it('warns that a cropped screenshot may be missing content and invents nothing', async () => {
    const doc = await extractImage(fixture('screenshot-cropped.png'), { engine });
    expect(doc.warnings.map((w) => w.code)).toContain('IMAGE_CROPPED_CONTENT_POSSIBLE');
    // The cut-off first word is not reconstructed.
    expect(doc.blocks[0]!.text.startsWith('City')).toBe(false);
  }, 60_000);

  it('keeps embedded instructions as recognized text only', async () => {
    const doc = await extractImage(fixture('screenshot-injection.png'), { engine });
    const { cer } = errorRates(INJECTION_TEXT, doc.blocks.at(-1)!.text);
    expect(cer).toBeLessThan(0.05);
  }, 60_000);

  it('cancels a recognition in progress and terminates the worker', async () => {
    const own = await createNodeOcrEngine();
    const controller = new AbortController();
    const pending = extractImage(fixture('screenshot-clean.png'), {
      engine: own,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 20);
    const err = await pending.catch((e: unknown) => e);
    expect((err as ImageExtractionError).code).toBe('CANCELLED');
    await expect(own.recognize(fixture('screenshot-clean.png'))).rejects.toThrow(/terminated/);
  }, 60_000);
});

describe('Image limits (no decoding)', () => {
  const neverCalled: OcrEngine = {
    recognize: () => {
      throw new Error('OCR must not run for a rejected image');
    },
    terminate: async () => undefined,
  };

  it('reads dimensions from headers', () => {
    expect(readImageHeader(fixture('screenshot-clean.png'))).toMatchObject({
      mimeType: 'image/png',
      width: 1200,
      height: 420,
    });
  });

  it.each([
    ['oversized-dimension.png', 'TOO_LARGE_DIMENSION'],
    ['pixel-bomb.png', 'TOO_MANY_PIXELS'],
  ])('rejects %s before OCR (%s)', async (name, code) => {
    expect(() => validateImage(fixture(name))).toThrow(ImageValidationError);
    try {
      validateImage(fixture(name));
    } catch (e) {
      expect((e as ImageValidationError).code).toBe(code);
    }
    const err = await extractImage(fixture(name), { engine: neverCalled }).catch((e: unknown) => e);
    expect((err as ImageExtractionError).code).toBe('INVALID_IMAGE');
  });

  it('rejects non-images by magic bytes, whatever the name says', async () => {
    const err = await extractImage(fixture('single-column.pdf'), {
      engine: neverCalled,
      filename: 'photo.png',
    }).catch((e: unknown) => e);
    expect((err as ImageExtractionError).code).toBe('INVALID_IMAGE');
  });

  it('rejects files over the byte limit', () => {
    const big = new Uint8Array(8 * 1024 * 1024 + 1);
    big.set(fixture('screenshot-clean.png').slice(0, 64));
    expect(() => validateImage(big)).toThrow(/limit/);
  });

  it('parses JPEG and WebP headers', () => {
    // Minimal JPEG: SOI, APP0, SOF0 (height 300, width 400).
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00,
      0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0x90, 0x03,
      0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    ]);
    expect(readImageHeader(jpeg)).toMatchObject({
      mimeType: 'image/jpeg',
      width: 400,
      height: 300,
    });
    // WebP VP8X with canvas 640x480.
    const webp = new Uint8Array(30);
    webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
    webp.set([639 & 0xff, (639 >> 8) & 0xff, 0, 479 & 0xff, (479 >> 8) & 0xff, 0], 24);
    expect(readImageHeader(webp)).toMatchObject({
      mimeType: 'image/webp',
      width: 640,
      height: 480,
    });
  });
});
