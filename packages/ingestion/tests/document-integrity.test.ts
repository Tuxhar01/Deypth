import { describe, expect, it } from 'vitest';
import {
  applyCorrections,
  buildInvestigationScope,
  finalizeDocument,
  mapScopeSpanToRegions,
  normalizeBlockText,
  sanitizeFilename,
  ScopeError,
  sha256Hex,
  verifyNormalizedDocument,
  type DraftBlock,
} from '../src/assemble';
import { BLOCK_SEPARATOR, INGESTION_LIMITS } from '../src/limits';
import type { NormalizedDocument } from '../src/schema';

const NOW = new Date('2026-12-07T10:00:00.000Z');

async function pdfLikeDoc(drafts: DraftBlock[], confirmed = true): Promise<NormalizedDocument> {
  const doc = await finalizeDocument({
    documentId: '11111111-1111-4111-8111-111111111111',
    kind: 'PDF',
    metadata: { filename: 'report.pdf' },
    drafts,
    warnings: [],
    coverage: { totalPages: 2, processedPages: 2, ocrPages: 0, truncated: false },
    provenance: {
      extraction: {
        location: 'CLIENT',
        method: 'PDF_TEXT_LAYER',
        extractorVersion: 'test',
        extractedAt: NOW.toISOString(),
      },
      artifact: { sha256: 'a'.repeat(64), byteLength: 100, verification: 'CLIENT_REPORTED' },
      metadataVerification: 'CLIENT_REPORTED',
      history: [],
    },
    confirmationRequired: true,
  });
  return confirmed ? { ...doc, confirmation: { ...doc.confirmation, confirmedByUser: true } } : doc;
}

const DRAFTS: DraftBlock[] = [
  {
    kind: 'HEADING',
    method: 'PDF_TEXT_LAYER',
    page: 1,
    text: 'Annual  Review',
    bbox: { x0: 0.1, y0: 0.05, x1: 0.6, y1: 0.09 },
  },
  {
    kind: 'PARAGRAPH',
    method: 'PDF_TEXT_LAYER',
    page: 1,
    text: 'Arrivals rose to 4,812\nlast year.',
    bbox: { x0: 0.1, y0: 0.12, x1: 0.9, y1: 0.2 },
  },
  {
    kind: 'PARAGRAPH',
    method: 'OCR_TESSERACT',
    page: 2,
    text: 'Budget was 2,45O pounds.',
    bbox: { x0: 0.1, y0: 0.1, x1: 0.8, y1: 0.15 },
    ocr: {
      meanConfidence: 0.7,
      lowConfidenceWords: [{ text: '2,45O', confidence: 0.41, start: 0, end: 0 }],
    },
  },
];

describe('Normalized document assembly and verification', () => {
  it('assigns stable ids, reading order and exact offsets', async () => {
    const doc = await pdfLikeDoc(DRAFTS);
    expect(doc.blocks.map((b) => b.id)).toEqual(['p1-b0', 'p1-b1', 'p2-b0']);
    expect(doc.text).toBe(
      ['Annual Review', 'Arrivals rose to 4,812 last year.', 'Budget was 2,45O pounds.'].join(
        BLOCK_SEPARATOR,
      ),
    );
    for (const b of doc.blocks) expect(doc.text.slice(b.start, b.end)).toBe(b.text);
    expect(doc.textSha256).toBe(await sha256Hex(doc.text));
    const ocr = doc.blocks[2]!.ocr!.lowConfidenceWords[0]!;
    expect(doc.blocks[2]!.text.slice(ocr.start, ocr.end)).toBe('2,45O');
    // Deterministic: the same drafts give the same document text and ids.
    const again = await pdfLikeDoc(DRAFTS);
    expect(again.text).toBe(doc.text);
    expect(again.blocks.map((b) => [b.id, b.start, b.end])).toEqual(
      doc.blocks.map((b) => [b.id, b.start, b.end]),
    );
  });

  it('accepts an untampered confirmed client document', async () => {
    const result = await verifyNormalizedDocument(await pdfLikeDoc(DRAFTS), {
      expectedKind: 'PDF',
      clientSubmitted: true,
    });
    expect(result.ok).toBe(true);
  });

  const tamper = async (mutate: (d: NormalizedDocument) => NormalizedDocument) =>
    verifyNormalizedDocument(mutate(await pdfLikeDoc(DRAFTS)), {
      expectedKind: 'PDF',
      clientSubmitted: true,
    });

  it.each([
    [
      'edited text without correction record',
      (d: NormalizedDocument) => ({ ...d, text: d.text.replace('4,812', '9,999') }),
      'TEXT_MISMATCH',
    ],
    [
      'edited block without correction record',
      (d: NormalizedDocument) => ({
        ...d,
        blocks: d.blocks.map((b, i) =>
          i === 1 ? { ...b, text: b.text.replace('4,812', '9,999') } : b,
        ),
      }),
      'HASH_MISMATCH',
    ],
    [
      'shifted offsets',
      (d: NormalizedDocument) => ({
        ...d,
        blocks: d.blocks.map((b, i) => (i === 1 ? { ...b, start: b.start + 1 } : b)),
      }),
      'OFFSET_MISMATCH',
    ],
    [
      'reordered blocks',
      (d: NormalizedDocument) => ({ ...d, blocks: [d.blocks[1]!, d.blocks[0]!, d.blocks[2]!] }),
      'READING_ORDER',
    ],
    [
      'duplicate block id',
      (d: NormalizedDocument) => ({
        ...d,
        blocks: d.blocks.map((b, i) => (i === 2 ? { ...b, id: 'p1-b0' } : b)),
      }),
      'DUPLICATE_BLOCK_ID',
    ],
    [
      'claims server verification of an unseen file',
      (d: NormalizedDocument) => ({
        ...d,
        provenance: {
          ...d.provenance,
          artifact: { ...d.provenance.artifact!, verification: 'SERVER_VERIFIED' as const },
        },
      }),
      'PROVENANCE_CLAIM',
    ],
    [
      'claims server extraction',
      (d: NormalizedDocument) => ({
        ...d,
        provenance: {
          ...d.provenance,
          extraction: { ...d.provenance.extraction, location: 'SERVER' as const },
        },
      }),
      'PROVENANCE_CLAIM',
    ],
    [
      'not confirmed',
      (d: NormalizedDocument) => ({
        ...d,
        confirmation: { ...d.confirmation, confirmedByUser: false },
      }),
      'NOT_CONFIRMED',
    ],
    [
      'forged extracted fingerprint',
      (d: NormalizedDocument) => ({ ...d, extractedTextSha256: 'b'.repeat(64) }),
      'EXTRACTED_HASH_MISMATCH',
    ],
    [
      'OCR word pointing outside its block',
      (d: NormalizedDocument) => ({
        ...d,
        blocks: d.blocks.map((b, i) =>
          i === 2
            ? {
                ...b,
                ocr: {
                  meanConfidence: 0.7,
                  lowConfidenceWords: [{ text: 'zzz', confidence: 0.2, start: 0, end: 3 }],
                },
              }
            : b,
        ),
      }),
      'OCR_WORD_OFFSETS',
    ],
  ])('rejects %s', async (_label, mutate, code) => {
    const result = await tamper(mutate);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.code)).toContain(code);
  });

  it('rejects a document of another kind and an oversized image text', async () => {
    const doc = await pdfLikeDoc(DRAFTS);
    const r = await verifyNormalizedDocument(doc, { expectedKind: 'IMAGE', clientSubmitted: true });
    expect(r.ok).toBe(false);
    const big = await pdfLikeDoc(
      Array.from({ length: 30 }, (_, i) => ({
        kind: 'PARAGRAPH' as const,
        method: 'OCR_TESSERACT' as const,
        page: 1,
        text: `${'word '.repeat(150)}${i}`,
      })),
    );
    const asImage = { ...big, kind: 'IMAGE' as const };
    const r2 = await verifyNormalizedDocument(asImage, {
      expectedKind: 'IMAGE',
      clientSubmitted: true,
    });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.issues.map((i) => i.code)).toContain('LIMIT_EXCEEDED');
  });
});

describe('User corrections', () => {
  it('keeps the extracted text, records the correction and stays verifiable', async () => {
    const doc = await pdfLikeDoc(DRAFTS);
    const corrected = await applyCorrections(doc, { 'p2-b0': 'Budget was 2,450 pounds.' }, NOW);
    const block = corrected.blocks[2]!;
    expect(block.text).toBe('Budget was 2,450 pounds.');
    expect(block.originalText).toBe('Budget was 2,45O pounds.');
    expect(block.corrected).toBe(true);
    expect(block.ocr?.lowConfidenceWords).toEqual([]);
    expect(corrected.extractedTextSha256).toBe(doc.extractedTextSha256);
    expect(corrected.textSha256).not.toBe(doc.textSha256);
    expect(corrected.provenance.history.at(-1)?.step).toBe('USER_CORRECTION');
    const r = await verifyNormalizedDocument(corrected, {
      expectedKind: 'PDF',
      clientSubmitted: true,
    });
    expect(r.ok).toBe(true);

    // Restoring the original text removes the correction.
    const restored = await applyCorrections(
      corrected,
      { 'p2-b0': 'Budget was 2,45O pounds.' },
      NOW,
    );
    expect(restored.blocks[2]!.corrected).toBe(false);
    expect(restored.blocks[2]!.originalText).toBeUndefined();
    expect(restored.textSha256).toBe(doc.textSha256);
  });

  it('refuses empty corrections and unknown blocks', async () => {
    const doc = await pdfLikeDoc(DRAFTS);
    await expect(applyCorrections(doc, { 'p1-b0': '   ' })).rejects.toThrow(/empty/);
    await expect(applyCorrections(doc, { nope: 'x' })).rejects.toThrow(/Unknown/);
  });

  it('detects a correction whose original text was altered', async () => {
    const corrected = await applyCorrections(await pdfLikeDoc(DRAFTS), {
      'p2-b0': 'Budget was 2,450 pounds.',
    });
    const forged = {
      ...corrected,
      blocks: corrected.blocks.map((b, i) =>
        i === 2 ? { ...b, originalText: 'Budget was 9,999 pounds.' } : b,
      ),
    };
    const r = await verifyNormalizedDocument(forged, {
      expectedKind: 'PDF',
      clientSubmitted: true,
    });
    expect(r.ok).toBe(false);
  });
});

describe('Investigation scope and claim span mapping', () => {
  it('builds scope text from selected blocks in reading order', async () => {
    const doc = await pdfLikeDoc(DRAFTS);
    const scope = buildInvestigationScope(doc, { blockIds: ['p2-b0', 'p1-b1'] });
    expect(scope.text).toBe(
      ['Arrivals rose to 4,812 last year.', 'Budget was 2,45O pounds.'].join(BLOCK_SEPARATOR),
    );
    expect(scope.selectedBlockIds).toEqual(['p1-b1', 'p2-b0']);
    expect(scope.pagesInScope).toEqual([1, 2]);
    expect(scope.excludedBlockCount).toBe(1);
    for (const seg of scope.segments) {
      const block = doc.blocks.find((b) => b.id === seg.blockId)!;
      expect(scope.text.slice(seg.scopeStart, seg.scopeEnd)).toBe(block.text);
    }
  });

  it('refuses (never truncates) a selection over the investigation limit', async () => {
    const big = await pdfLikeDoc(
      Array.from({ length: 4 }, (_, i) => ({
        kind: 'PARAGRAPH' as const,
        method: 'PDF_TEXT_LAYER' as const,
        page: 1,
        text: `${'x'.repeat(1500)} ${i}`,
      })),
    );
    let err: unknown;
    try {
      buildInvestigationScope(big, { blockIds: big.blocks.map((b) => b.id) });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ScopeError);
    expect((err as ScopeError).code).toBe('SCOPE_TOO_LARGE');
    expect((err as ScopeError).selectedChars).toBeGreaterThan(
      INGESTION_LIMITS.investigationMaxChars,
    );
    expect(() => buildInvestigationScope(big, { blockIds: ['missing'] })).toThrow(ScopeError);
  });

  it('maps claim spans back to blocks, pages, boxes and low-confidence OCR words', async () => {
    const doc = await pdfLikeDoc(DRAFTS);
    const scope = buildInvestigationScope(doc, { blockIds: doc.blocks.map((b) => b.id) });
    const quote = 'Budget was 2,45O pounds.';
    const start = scope.text.indexOf(quote);
    const regions = mapScopeSpanToRegions(doc, scope, {
      startOffset: start,
      endOffset: start + quote.length,
    });
    expect(regions).toHaveLength(1);
    expect(regions[0]).toMatchObject({
      blockId: 'p2-b0',
      page: 2,
      lowConfidenceOcr: true,
      corrected: false,
      method: 'OCR_TESSERACT',
    });
    expect(doc.text.slice(regions[0]!.documentStart, regions[0]!.documentEnd)).toBe(quote);

    const first = 'Arrivals rose';
    const s2 = scope.text.indexOf(first);
    const r2 = mapScopeSpanToRegions(doc, scope, { startOffset: s2, endOffset: s2 + first.length });
    expect(r2[0]).toMatchObject({
      blockId: 'p1-b1',
      page: 1,
      lowConfidenceOcr: false,
      blockStart: 0,
      blockEnd: first.length,
    });
    expect(r2[0]!.bbox).toEqual(DRAFTS[1]!.bbox);

    // A span crossing two blocks maps to both.
    const cross = mapScopeSpanToRegions(doc, scope, {
      startOffset: scope.segments[0]!.scopeEnd - 3,
      endOffset: scope.segments[1]!.scopeStart + 3,
    });
    expect(cross.map((r) => r.blockId)).toEqual(['p1-b0', 'p1-b1']);
    // A span on the separator only maps nowhere.
    const sep = scope.segments[0]!.scopeEnd;
    expect(mapScopeSpanToRegions(doc, scope, { startOffset: sep, endOffset: sep + 2 })).toEqual([]);
  });

  it('marks corrected OCR text as no longer low confidence', async () => {
    const corrected = await applyCorrections(await pdfLikeDoc(DRAFTS), {
      'p2-b0': 'Budget was 2,450 pounds.',
    });
    const scope = buildInvestigationScope(corrected, { blockIds: ['p2-b0'] });
    const regions = mapScopeSpanToRegions(corrected, scope, {
      startOffset: 0,
      endOffset: scope.text.length,
    });
    expect(regions[0]).toMatchObject({ corrected: true, lowConfidenceOcr: false });
  });
});

describe('Text helpers', () => {
  it('normalizes whitespace and Unicode identically', () => {
    expect(normalizeBlockText('  A\u00a0b\n\tc  ')).toBe('A b c');
    expect(normalizeBlockText('Cafe\u0301')).toBe('Café');
  });
  it('sanitizes file names', () => {
    expect(sanitizeFilename('C:\\Users\\me\\Secret Plans\\report<1>.pdf')).toBe('report1.pdf');
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('\u0000')).toBe('document');
  });
});

describe('User confirmation', () => {
  it('records confirmation in provenance without changing text, offsets or fingerprints', async () => {
    const { confirmDocument } = await import('../src/assemble');
    const doc = await pdfLikeDoc(DRAFTS, false);
    expect(
      (await verifyNormalizedDocument(doc, { expectedKind: 'PDF', clientSubmitted: true })).ok,
    ).toBe(false);
    const confirmed = confirmDocument(doc, NOW);
    expect(confirmed.confirmation).toEqual({
      required: true,
      confirmedByUser: true,
      confirmedAt: NOW.toISOString(),
    });
    expect(confirmed.provenance.history.at(-1)).toEqual({
      step: 'USER_CONFIRMED',
      at: NOW.toISOString(),
    });
    expect(confirmed.text).toBe(doc.text);
    expect(confirmed.textSha256).toBe(doc.textSha256);
    expect(confirmed.blocks).toEqual(doc.blocks);
    const verified = await verifyNormalizedDocument(confirmed, {
      expectedKind: 'PDF',
      clientSubmitted: true,
    });
    expect(verified.ok).toBe(true);
  });
});
