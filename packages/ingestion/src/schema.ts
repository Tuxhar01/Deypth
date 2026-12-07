import { z } from 'zod';

export const InputKindSchema = z.enum(['TEXT', 'URL', 'PDF', 'IMAGE']);
export type InputKind = z.infer<typeof InputKindSchema>;

export const ExtractionMethodSchema = z.enum([
  'TEXT_INPUT',
  'URL_READABILITY',
  'URL_FALLBACK_TEXT',
  'PDF_TEXT_LAYER',
  'OCR_TESSERACT',
]);
export type ExtractionMethod = z.infer<typeof ExtractionMethodSchema>;

/**
 * Box in normalized page/image coordinates: origin top-left, x to the right, y downward, both
 * in [0, 1] relative to the page (PDF) or the decoded image (screenshot).
 */
export const BoundingBoxSchema = z
  .object({
    x0: z.number().min(0).max(1),
    y0: z.number().min(0).max(1),
    x1: z.number().min(0).max(1),
    y1: z.number().min(0).max(1),
  })
  .refine((b) => b.x0 <= b.x1 && b.y0 <= b.y1, { message: 'Bounding box is inverted' });
export type BoundingBox = z.infer<typeof BoundingBoxSchema>;

export const COORDINATE_SYSTEM = 'NORMALIZED_TOP_LEFT' as const;

export const BlockKindSchema = z.enum([
  'HEADING',
  'PARAGRAPH',
  'QUOTE',
  'LIST_ITEM',
  'CAPTION',
  'TABLE_LIKE',
  'FOOTNOTE',
  'TEXT',
]);
export type BlockKind = z.infer<typeof BlockKindSchema>;

/** A recognized word under the low-confidence threshold, with block-relative offsets. */
export const LowConfidenceWordSchema = z.object({
  text: z.string(),
  confidence: z.number().min(0).max(1),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  bbox: BoundingBoxSchema.optional(),
});
export type LowConfidenceWord = z.infer<typeof LowConfidenceWordSchema>;

export const TextBlockSchema = z.object({
  /** Stable within the document: derived from page and position, never random. */
  id: z.string().regex(/^[a-z0-9-]{1,64}$/),
  kind: BlockKindSchema,
  method: ExtractionMethodSchema,
  /** 1-based page (PDF) or 1 for a single image. Absent for text and URLs. */
  page: z.number().int().positive().optional(),
  readingOrder: z.number().int().nonnegative(),
  /** Current text (after any user correction). */
  text: z.string().min(1),
  /** Extracted text before a user correction. Present only when corrected. */
  originalText: z.string().optional(),
  corrected: z.boolean(),
  /** UTF-16 offsets of `text` inside the document's normalized text. */
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  bbox: BoundingBoxSchema.optional(),
  /** OCR recognition quality. Not a statement about factual accuracy. */
  ocr: z
    .object({
      meanConfidence: z.number().min(0).max(1),
      lowConfidenceWords: z.array(LowConfidenceWordSchema).max(2000),
    })
    .optional(),
});
export type TextBlock = z.infer<typeof TextBlockSchema>;

export const PageInfoSchema = z.object({
  page: z.number().int().positive(),
  /** True when the PDF page had a usable text layer. */
  hasTextLayer: z.boolean(),
  method: ExtractionMethodSchema.nullable(),
  /** False when the page was not processed (over the page or OCR limit, or not selected). */
  processed: z.boolean(),
  charCount: z.number().int().nonnegative(),
  blockCount: z.number().int().nonnegative(),
  ocrMeanConfidence: z.number().min(0).max(1).optional(),
  widthPt: z.number().positive().optional(),
  heightPt: z.number().positive().optional(),
});
export type PageInfo = z.infer<typeof PageInfoSchema>;

export const ExtractionWarningCodeSchema = z.enum([
  'EMPTY_DOCUMENT',
  'TRUNCATED_AT_LIMIT',
  'PAGES_NOT_PROCESSED',
  'PAGE_WITHOUT_TEXT_LAYER',
  'OCR_PAGE_LIMIT_REACHED',
  'OCR_LOW_CONFIDENCE',
  'MULTI_COLUMN_LAYOUT',
  'LAYOUT_AMBIGUOUS',
  'TABLE_LIKE_CONTENT',
  'BOILERPLATE_REMOVED',
  'READABILITY_FALLBACK',
  'TITLE_UNKNOWN',
  'AUTHOR_UNKNOWN',
  'PUBLICATION_DATE_UNKNOWN',
  'CANONICAL_URL_DIFFERS',
  'IMAGE_DOWNSCALED',
  'IMAGE_CROPPED_CONTENT_POSSIBLE',
  'NON_TEXT_CONTENT_IGNORED',
]);
export type ExtractionWarningCode = z.infer<typeof ExtractionWarningCodeSchema>;

export const ExtractionWarningSchema = z.object({
  code: ExtractionWarningCodeSchema,
  message: z.string().min(1).max(500),
  page: z.number().int().positive().optional(),
  blockId: z.string().optional(),
});
export type ExtractionWarning = z.infer<typeof ExtractionWarningSchema>;

/**
 * Who established a fact about the document. SERVER_VERIFIED: the server fetched or computed it.
 * CLIENT_REPORTED: the browser reported it and the server could not check it (for example the
 * hash of a PDF that was parsed locally and never uploaded). NOT_AVAILABLE: nobody knows.
 */
export const VerificationLevelSchema = z.enum([
  'SERVER_VERIFIED',
  'CLIENT_REPORTED',
  'NOT_AVAILABLE',
]);
export type VerificationLevel = z.infer<typeof VerificationLevelSchema>;

export const HistoryStepSchema = z.object({
  step: z.enum([
    'EXTRACTED',
    'BOILERPLATE_REMOVED',
    'OCR',
    'TRUNCATED',
    'USER_CORRECTION',
    'USER_CONFIRMED',
    'SERVER_VERIFIED',
  ]),
  at: z.string().datetime(),
  detail: z.string().max(300).optional(),
});

export const DocumentProvenanceSchema = z.object({
  extraction: z.object({
    location: z.enum(['SERVER', 'CLIENT']),
    method: ExtractionMethodSchema,
    extractorVersion: z.string().min(1).max(100),
    extractedAt: z.string().datetime(),
  }),
  /** The original file or response bytes. */
  artifact: z
    .object({
      sha256: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      byteLength: z.number().int().nonnegative().optional(),
      mimeType: z.string().max(100).optional(),
      verification: VerificationLevelSchema,
    })
    .optional(),
  /** URL ingestion only; always server-verified (the server fetched it). */
  source: z
    .object({
      requestedUrl: z.string().url(),
      finalUrl: z.string().url(),
      redirectCount: z.number().int().nonnegative(),
      contentType: z.string().max(100),
      retrievedAt: z.string().datetime(),
    })
    .optional(),
  /** Metadata (title, author, dates) origin. */
  metadataVerification: VerificationLevelSchema,
  history: z.array(HistoryStepSchema).max(200),
});
export type DocumentProvenance = z.infer<typeof DocumentProvenanceSchema>;

export const DocumentMetadataSchema = z.object({
  title: z.string().max(500).optional(),
  author: z.string().max(300).optional(),
  /** ISO date only when the source declares one. Never inferred. */
  publishedAt: z.string().max(40).optional(),
  siteName: z.string().max(200).optional(),
  language: z.string().max(20).optional(),
  /** Declared <link rel="canonical">. A signal, not proof of ownership or independence. */
  canonicalUrlDeclared: z.string().url().optional(),
  /** Sanitized file name (no path components). */
  filename: z.string().max(200).optional(),
});
export type DocumentMetadata = z.infer<typeof DocumentMetadataSchema>;

export const CoverageSchema = z.object({
  totalPages: z.number().int().nonnegative().optional(),
  processedPages: z.number().int().nonnegative().optional(),
  ocrPages: z.number().int().nonnegative().optional(),
  pagesWithoutText: z.array(z.number().int().positive()).max(1000).optional(),
  pagesNotProcessed: z.array(z.number().int().positive()).max(1000).optional(),
  charCount: z.number().int().nonnegative(),
  blockCount: z.number().int().nonnegative(),
  /** True when extraction stopped at a limit. The rest of the document was not extracted. */
  truncated: z.boolean(),
  truncationReason: z.string().max(300).optional(),
});
export type Coverage = z.infer<typeof CoverageSchema>;

export const NormalizedDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  documentId: z.string().uuid(),
  kind: InputKindSchema,
  metadata: DocumentMetadataSchema,
  /** Blocks joined by BLOCK_SEPARATOR, in reading order. */
  text: z.string(),
  /** SHA-256 of `text`. */
  textSha256: z.string().regex(/^[a-f0-9]{64}$/),
  /** SHA-256 of the text as extracted, before any user correction. */
  extractedTextSha256: z.string().regex(/^[a-f0-9]{64}$/),
  blocks: z.array(TextBlockSchema).max(5000),
  pages: z.array(PageInfoSchema).max(1000).optional(),
  warnings: z.array(ExtractionWarningSchema).max(500),
  coverage: CoverageSchema,
  confirmation: z.object({
    required: z.boolean(),
    confirmedByUser: z.boolean(),
    confirmedAt: z.string().datetime().optional(),
  }),
  provenance: DocumentProvenanceSchema,
});
export type NormalizedDocument = z.infer<typeof NormalizedDocumentSchema>;

/** What the user chose to investigate. */
export const InvestigationSelectionSchema = z.object({
  blockIds: z.array(z.string()).min(1).max(5000),
});
export type InvestigationSelection = z.infer<typeof InvestigationSelectionSchema>;

/** Discriminated ingestion input accepted by the workspace API. */
export const IngestionInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('TEXT'), text: z.string().trim().min(1).max(5000) }),
  z.object({
    kind: z.literal('URL'),
    document: NormalizedDocumentSchema,
    /** Server-issued attestation from the URL preview. */
    attestation: z.string().min(20).max(500),
    selection: InvestigationSelectionSchema,
  }),
  z.object({
    kind: z.literal('PDF'),
    document: NormalizedDocumentSchema,
    selection: InvestigationSelectionSchema,
  }),
  z.object({
    kind: z.literal('IMAGE'),
    document: NormalizedDocumentSchema,
    selection: InvestigationSelectionSchema,
  }),
]);
export type IngestionInput = z.infer<typeof IngestionInputSchema>;

/** A claim's origin in the submitted document. Not evidence: a document stating a claim does not make it true. */
export const InputRegionSchema = z.object({
  blockId: z.string(),
  page: z.number().int().positive().optional(),
  bbox: BoundingBoxSchema.optional(),
  /** Offsets of the matched text inside the block. */
  blockStart: z.number().int().nonnegative(),
  blockEnd: z.number().int().nonnegative(),
  /** Offsets inside the document's normalized text. */
  documentStart: z.number().int().nonnegative(),
  documentEnd: z.number().int().nonnegative(),
  method: ExtractionMethodSchema,
  corrected: z.boolean(),
  lowConfidenceOcr: z.boolean(),
});
export type InputRegion = z.infer<typeof InputRegionSchema>;
