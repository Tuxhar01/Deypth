import { BLOCK_SEPARATOR, INGESTION_LIMITS } from './limits';
import {
  NormalizedDocumentSchema,
  type BlockKind,
  type BoundingBox,
  type Coverage,
  type DocumentMetadata,
  type DocumentProvenance,
  type ExtractionMethod,
  type ExtractionWarning,
  type InputKind,
  type InputRegion,
  type InvestigationSelection,
  type NormalizedDocument,
  type PageInfo,
  type TextBlock,
} from './schema';

/** SHA-256 hex digest through Web Crypto (browser and Node 20+), so both sides agree. */
export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Whitespace normalization applied to every block: Unicode NFC, all whitespace runs (including
 * newlines and non-breaking spaces) collapsed to one space, trimmed. Applied identically in the
 * browser and on the server.
 */
export function normalizeBlockText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\s\u00a0\u2000-\u200b\u2028\u2029\u3000]+/g, ' ')
    .trim();
}

export interface DraftBlock {
  kind: BlockKind;
  method: ExtractionMethod;
  page?: number;
  text: string;
  bbox?: BoundingBox;
  ocr?: TextBlock['ocr'];
}

/**
 * Turns ordered draft blocks into blocks with stable ids, reading order and offsets into the
 * normalized text. Ids depend only on page and position: `p3-b7` is the 8th block of page 3.
 * Empty blocks are dropped. OCR word offsets are re-based onto the normalized block text.
 */
export function assembleBlocks(drafts: DraftBlock[]): { text: string; blocks: TextBlock[] } {
  const blocks: TextBlock[] = [];
  const perPage = new Map<number, number>();
  let offset = 0;
  const parts: string[] = [];
  for (const draft of drafts) {
    const text = normalizeBlockText(draft.text);
    if (!text) continue;
    const pageKey = draft.page ?? 0;
    const index = perPage.get(pageKey) ?? 0;
    perPage.set(pageKey, index + 1);
    if (parts.length > 0) offset += BLOCK_SEPARATOR.length;
    const block: TextBlock = {
      id: draft.page ? `p${draft.page}-b${index}` : `b${index}`,
      kind: draft.kind,
      method: draft.method,
      ...(draft.page ? { page: draft.page } : {}),
      readingOrder: blocks.length,
      text,
      corrected: false,
      start: offset,
      end: offset + text.length,
      ...(draft.bbox ? { bbox: draft.bbox } : {}),
      ...(draft.ocr ? { ocr: rebaseOcrWords(draft.text, text, draft.ocr) } : {}),
    };
    blocks.push(block);
    parts.push(text);
    offset += text.length;
  }
  return { text: parts.join(BLOCK_SEPARATOR), blocks };
}

/**
 * OCR word offsets are computed against raw text; after whitespace normalization they are
 * re-located by searching for each word in order. Words that cannot be located are dropped
 * from the low-confidence list (the block's mean confidence still reflects them).
 */
function rebaseOcrWords(
  _raw: string,
  normalized: string,
  ocr: NonNullable<TextBlock['ocr']>,
): NonNullable<TextBlock['ocr']> {
  const words: NonNullable<TextBlock['ocr']>['lowConfidenceWords'] = [];
  let cursor = 0;
  for (const word of ocr.lowConfidenceWords) {
    const needle = normalizeBlockText(word.text);
    if (!needle) continue;
    const at = normalized.indexOf(needle, cursor);
    if (at < 0) continue;
    words.push({ ...word, text: needle, start: at, end: at + needle.length });
    cursor = at + needle.length;
  }
  return { meanConfidence: ocr.meanConfidence, lowConfidenceWords: words };
}

function joinTexts(blocks: Pick<TextBlock, 'text'>[]): string {
  return blocks.map((b) => b.text).join(BLOCK_SEPARATOR);
}

/** Text of the document as extracted, before user corrections. */
export function extractedText(blocks: TextBlock[]): string {
  return blocks.map((b) => b.originalText ?? b.text).join(BLOCK_SEPARATOR);
}

export interface FinalizeInput {
  documentId: string;
  kind: InputKind;
  metadata: DocumentMetadata;
  drafts: DraftBlock[];
  pages?: PageInfo[];
  warnings: ExtractionWarning[];
  coverage: Omit<Coverage, 'charCount' | 'blockCount'>;
  provenance: DocumentProvenance;
  confirmationRequired: boolean;
}

export async function finalizeDocument(input: FinalizeInput): Promise<NormalizedDocument> {
  const { text, blocks } = assembleBlocks(input.drafts);
  const textSha256 = await sha256Hex(text);
  const warnings = [...input.warnings];
  if (blocks.length === 0 && !warnings.some((w) => w.code === 'EMPTY_DOCUMENT')) {
    warnings.push({ code: 'EMPTY_DOCUMENT', message: 'No usable text was extracted.' });
  }
  return NormalizedDocumentSchema.parse({
    schemaVersion: 1,
    documentId: input.documentId,
    kind: input.kind,
    metadata: input.metadata,
    text,
    textSha256,
    extractedTextSha256: textSha256,
    blocks,
    ...(input.pages ? { pages: input.pages } : {}),
    warnings: warnings.slice(0, 500),
    coverage: { ...input.coverage, charCount: text.length, blockCount: blocks.length },
    confirmation: { required: input.confirmationRequired, confirmedByUser: false },
    provenance: input.provenance,
  });
}

/**
 * Applies user corrections. The extracted text is kept in `originalText`, never replaced; the
 * document's `extractedTextSha256` stays the same and `textSha256` changes. A correction that
 * restores the extracted text clears the correction. Corrected OCR blocks drop their word-level
 * confidence list, because those offsets described the replaced text.
 */
export async function applyCorrections(
  doc: NormalizedDocument,
  corrections: Record<string, string>,
  now: Date = new Date(),
): Promise<NormalizedDocument> {
  const ids = new Set(doc.blocks.map((b) => b.id));
  for (const id of Object.keys(corrections)) {
    if (!ids.has(id)) throw new Error(`Unknown block ${id}`);
  }
  let offset = 0;
  const history = [...doc.provenance.history];
  const blocks: TextBlock[] = doc.blocks.map((block, i) => {
    if (i > 0) offset += BLOCK_SEPARATOR.length;
    const original = block.originalText ?? block.text;
    let next: TextBlock = { ...block };
    if (Object.prototype.hasOwnProperty.call(corrections, block.id)) {
      const text = normalizeBlockText(corrections[block.id] ?? '');
      if (!text)
        throw new Error(`Correction for ${block.id} is empty; deselect the block instead.`);
      if (text === original) {
        const { originalText: _o, ...rest } = block;
        void _o;
        next = { ...rest, text: original, corrected: false };
      } else {
        const { ocr, ...rest } = block;
        next = {
          ...rest,
          text,
          originalText: original,
          corrected: true,
          ...(ocr ? { ocr: { meanConfidence: ocr.meanConfidence, lowConfidenceWords: [] } } : {}),
        };
        history.push({
          step: 'USER_CORRECTION',
          at: now.toISOString(),
          detail: `block ${block.id}`,
        });
      }
    }
    next.start = offset;
    next.end = offset + next.text.length;
    offset = next.end;
    return next;
  });
  const text = joinTexts(blocks);
  return NormalizedDocumentSchema.parse({
    ...doc,
    text,
    textSha256: await sha256Hex(text),
    blocks,
    coverage: { ...doc.coverage, charCount: text.length },
    provenance: { ...doc.provenance, history: history.slice(-200) },
  });
}

/**
 * Records that the user reviewed the extracted text (and any corrections) and confirmed it is
 * what the document says. Text, offsets and fingerprints are unchanged.
 */
export function confirmDocument(
  doc: NormalizedDocument,
  now: Date = new Date(),
): NormalizedDocument {
  return NormalizedDocumentSchema.parse({
    ...doc,
    confirmation: { ...doc.confirmation, confirmedByUser: true, confirmedAt: now.toISOString() },
    provenance: {
      ...doc.provenance,
      history: [...doc.provenance.history, { step: 'USER_CONFIRMED', at: now.toISOString() }].slice(
        -200,
      ),
    },
  });
}

export interface VerificationIssue {
  code:
    | 'SCHEMA'
    | 'KIND_MISMATCH'
    | 'TEXT_MISMATCH'
    | 'OFFSET_MISMATCH'
    | 'HASH_MISMATCH'
    | 'EXTRACTED_HASH_MISMATCH'
    | 'READING_ORDER'
    | 'DUPLICATE_BLOCK_ID'
    | 'CORRECTION_STATE'
    | 'OCR_WORD_OFFSETS'
    | 'LIMIT_EXCEEDED'
    | 'PROVENANCE_CLAIM'
    | 'NOT_CONFIRMED'
    | 'EMPTY';
  message: string;
}

export interface VerifyOptions {
  expectedKind: InputKind;
  /** The client may not assert server-side facts for client-extracted kinds. */
  clientSubmitted: boolean;
}

/**
 * Server-side integrity check of a submitted normalized document. It recomputes the normalized
 * text and both fingerprints from the blocks, checks every offset and identifier, enforces the
 * limits, and rejects provenance the client cannot vouch for (a "server verified" artifact hash
 * for a file the server never saw, a server extraction location for a browser extraction).
 *
 * It cannot verify that the blocks came from the claimed file: PDFs and images are parsed in
 * the browser and never uploaded, so their content is what the user's browser reported.
 */
export async function verifyNormalizedDocument(
  raw: unknown,
  options: VerifyOptions,
): Promise<
  { ok: true; document: NormalizedDocument } | { ok: false; issues: VerificationIssue[] }
> {
  const parsed = NormalizedDocumentSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      issues: [{ code: 'SCHEMA', message: 'Document does not match the schema.' }],
    };
  }
  const doc = parsed.data;
  const issues: VerificationIssue[] = [];
  const add = (code: VerificationIssue['code'], message: string) => issues.push({ code, message });

  if (doc.kind !== options.expectedKind)
    add('KIND_MISMATCH', 'Document kind does not match the input kind.');
  if (doc.blocks.length === 0) add('EMPTY', 'The document has no text blocks.');

  const ids = new Set<string>();
  let offset = 0;
  doc.blocks.forEach((block, i) => {
    if (ids.has(block.id)) add('DUPLICATE_BLOCK_ID', `Duplicate block id ${block.id}.`);
    ids.add(block.id);
    if (block.readingOrder !== i)
      add('READING_ORDER', `Block ${block.id} is out of reading order.`);
    if (i > 0) offset += BLOCK_SEPARATOR.length;
    if (block.start !== offset || block.end !== offset + block.text.length) {
      add('OFFSET_MISMATCH', `Block ${block.id} offsets do not match the text.`);
    }
    offset = block.start + block.text.length;
    if (normalizeBlockText(block.text) !== block.text) {
      add('TEXT_MISMATCH', `Block ${block.id} text is not normalized.`);
    }
    if (block.corrected !== (block.originalText !== undefined)) {
      add('CORRECTION_STATE', `Block ${block.id} correction flag is inconsistent.`);
    }
    if (block.originalText !== undefined && block.originalText === block.text) {
      add('CORRECTION_STATE', `Block ${block.id} records a correction that changes nothing.`);
    }
    for (const w of block.ocr?.lowConfidenceWords ?? []) {
      if (
        block.corrected ||
        w.end > block.text.length ||
        block.text.slice(w.start, w.end) !== w.text
      ) {
        add('OCR_WORD_OFFSETS', `Block ${block.id} has an OCR word outside its text.`);
        break;
      }
    }
  });

  const text = joinTexts(doc.blocks);
  if (text !== doc.text) add('TEXT_MISMATCH', 'Normalized text does not equal the joined blocks.');
  if ((await sha256Hex(text)) !== doc.textSha256)
    add('HASH_MISMATCH', 'Text fingerprint does not match.');
  if ((await sha256Hex(extractedText(doc.blocks))) !== doc.extractedTextSha256) {
    add('EXTRACTED_HASH_MISMATCH', 'Extracted-text fingerprint does not match.');
  }

  const limits = INGESTION_LIMITS;
  if (doc.text.length > limits.documentMaxChars)
    add('LIMIT_EXCEEDED', 'Document exceeds the character limit.');
  if (doc.kind === 'IMAGE' && doc.text.length > limits.imageOcrMaxChars) {
    add('LIMIT_EXCEEDED', 'Image text exceeds the OCR character limit.');
  }
  if (doc.kind === 'PDF') {
    if ((doc.coverage.totalPages ?? 0) > 100_000) add('LIMIT_EXCEEDED', 'Implausible page count.');
    if ((doc.coverage.processedPages ?? 0) > limits.pdfMaxPages) {
      add('LIMIT_EXCEEDED', 'More pages processed than the PDF page limit.');
    }
    if ((doc.coverage.ocrPages ?? 0) > limits.ocrMaxPdfPages) {
      add('LIMIT_EXCEEDED', 'More pages OCR-processed than the limit.');
    }
  }

  if (options.clientSubmitted && (doc.kind === 'PDF' || doc.kind === 'IMAGE')) {
    if (doc.provenance.extraction.location !== 'CLIENT') {
      add('PROVENANCE_CLAIM', 'A browser-extracted document cannot claim server extraction.');
    }
    if (doc.provenance.artifact && doc.provenance.artifact.verification === 'SERVER_VERIFIED') {
      add('PROVENANCE_CLAIM', 'The server never received this file and cannot have verified it.');
    }
    if (doc.provenance.metadataVerification === 'SERVER_VERIFIED') {
      add('PROVENANCE_CLAIM', 'Client-extracted metadata cannot be server verified.');
    }
    if (doc.provenance.source)
      add('PROVENANCE_CLAIM', 'Only URL documents carry a fetched source.');
  }
  const usesOcr = doc.blocks.some((b) => b.method === 'OCR_TESSERACT');
  if ((doc.kind !== 'TEXT' || usesOcr) && !doc.confirmation.confirmedByUser) {
    add('NOT_CONFIRMED', 'Extracted text must be reviewed and confirmed before investigation.');
  }
  if ((doc.kind === 'IMAGE' || usesOcr) && !doc.confirmation.required) {
    add('NOT_CONFIRMED', 'OCR documents always require confirmation.');
  }

  return issues.length === 0 ? { ok: true, document: doc } : { ok: false, issues };
}

/** One contiguous piece of investigation scope text and the block it came from. */
export interface ScopeSegment {
  scopeStart: number;
  scopeEnd: number;
  blockId: string;
}

export interface InvestigationScope {
  text: string;
  segments: ScopeSegment[];
  selectedBlockIds: string[];
  selectedChars: number;
  totalChars: number;
  selectedBlockCount: number;
  totalBlockCount: number;
  pagesInScope: number[];
  /** Blocks in the document that are not part of this investigation. */
  excludedBlockCount: number;
}

export class ScopeError extends Error {
  constructor(
    readonly code: 'SCOPE_TOO_LARGE' | 'UNKNOWN_BLOCK' | 'EMPTY_SCOPE',
    message: string,
    readonly selectedChars?: number,
  ) {
    super(message);
    this.name = 'ScopeError';
  }
}

/**
 * Builds the investigation text from the selected blocks, in document reading order, joined by
 * the block separator. Refuses (never truncates) a selection over `maxChars`: the user narrows
 * the selection instead, so a report never presents a silently shortened document as checked.
 */
export function buildInvestigationScope(
  doc: NormalizedDocument,
  selection: InvestigationSelection,
  maxChars: number = INGESTION_LIMITS.investigationMaxChars,
): InvestigationScope {
  const wanted = new Set(selection.blockIds);
  const known = new Set(doc.blocks.map((b) => b.id));
  for (const id of wanted) {
    if (!known.has(id)) throw new ScopeError('UNKNOWN_BLOCK', `Unknown block ${id}.`);
  }
  const selected = doc.blocks.filter((b) => wanted.has(b.id));
  if (selected.length === 0) throw new ScopeError('EMPTY_SCOPE', 'Select at least one block.');
  const segments: ScopeSegment[] = [];
  let offset = 0;
  for (const [i, block] of selected.entries()) {
    if (i > 0) offset += BLOCK_SEPARATOR.length;
    segments.push({ scopeStart: offset, scopeEnd: offset + block.text.length, blockId: block.id });
    offset += block.text.length;
  }
  const text = joinTexts(selected);
  if (text.length > maxChars) {
    throw new ScopeError(
      'SCOPE_TOO_LARGE',
      `The selection is ${text.length} characters; one investigation checks at most ${maxChars}. Select fewer blocks.`,
      text.length,
    );
  }
  const pages = Array.from(new Set(selected.flatMap((b) => (b.page ? [b.page] : [])))).sort(
    (a, b) => a - b,
  );
  return {
    text,
    segments,
    selectedBlockIds: selected.map((b) => b.id),
    selectedChars: text.length,
    totalChars: doc.text.length,
    selectedBlockCount: selected.length,
    totalBlockCount: doc.blocks.length,
    pagesInScope: pages,
    excludedBlockCount: doc.blocks.length - selected.length,
  };
}

/**
 * Maps a span of the investigation text (a claim's verbatim location found by the pipeline)
 * back to the document blocks it overlaps. Returns an empty list when the span falls only on a
 * separator or outside the scope.
 */
export function mapScopeSpanToRegions(
  doc: NormalizedDocument,
  scope: InvestigationScope,
  span: { startOffset: number; endOffset: number },
): InputRegion[] {
  const byId = new Map(doc.blocks.map((b) => [b.id, b]));
  const regions: InputRegion[] = [];
  for (const seg of scope.segments) {
    const start = Math.max(span.startOffset, seg.scopeStart);
    const end = Math.min(span.endOffset, seg.scopeEnd);
    if (start >= end) continue;
    const block = byId.get(seg.blockId);
    if (!block) continue;
    const blockStart = start - seg.scopeStart;
    const blockEnd = end - seg.scopeStart;
    const lowConfidenceOcr =
      !block.corrected &&
      (block.ocr?.lowConfidenceWords ?? []).some((w) => w.start < blockEnd && w.end > blockStart);
    regions.push({
      blockId: block.id,
      ...(block.page ? { page: block.page } : {}),
      ...(block.bbox ? { bbox: block.bbox } : {}),
      blockStart,
      blockEnd,
      documentStart: block.start + blockStart,
      documentEnd: block.start + blockEnd,
      method: block.method,
      corrected: block.corrected,
      lowConfidenceOcr,
    });
  }
  return regions;
}

/**
 * Normalized document for pasted text, built where it was received (the server). Paragraphs
 * (blank-line separated) become blocks, so claims can be mapped to regions like any other input.
 * No metadata is inferred; the text is what the user typed or pasted.
 */
export async function textToDocument(
  text: string,
  documentId: string,
  now: Date = new Date(),
): Promise<NormalizedDocument> {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const at = now.toISOString();
  return finalizeDocument({
    documentId,
    kind: 'TEXT',
    metadata: {},
    drafts: paragraphs.map((p) => ({
      kind: 'PARAGRAPH' as const,
      method: 'TEXT_INPUT' as const,
      text: p,
    })),
    warnings: [],
    coverage: { truncated: false },
    provenance: {
      extraction: {
        location: 'SERVER',
        method: 'TEXT_INPUT',
        extractorVersion: 'text-input/1',
        extractedAt: at,
      },
      metadataVerification: 'NOT_AVAILABLE',
      history: [{ step: 'EXTRACTED', at }],
    },
    confirmationRequired: false,
  });
}

/** Display-safe file name: no path, no control characters, bounded length. */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base
    .normalize('NFC')
    // Control characters (\p{Cc}: U+0000-001F and U+007F-009F) and characters reserved in paths.
    .replace(/[\p{Cc}<>:"|?*]/gu, '')
    .trim()
    .slice(0, 200);
  return clean || 'document';
}
