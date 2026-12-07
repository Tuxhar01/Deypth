/**
 * Engineering defaults for ingestion. Extraction capacity (how much a document may contain) is
 * separate from investigation capacity (how much text one investigation checks): a large
 * document is extracted, previewed and narrowed by the user to an investigation scope that fits
 * the pipeline's existing limit. Nothing here changes pipeline budgets.
 */
export const INGESTION_LIMITS = {
  /** Normalized characters kept from a URL. Longer articles are cut at a block boundary. */
  urlMaxChars: 200_000,
  pdfMaxBytes: 5 * 1024 * 1024,
  pdfMaxPages: 40,
  /** Scanned (text-less) PDF pages that may be OCR'd in one ingestion. */
  ocrMaxPdfPages: 10,
  imageMaxBytes: 8 * 1024 * 1024,
  imageMaxDimension: 4096,
  /** Decoded pixels (width x height). Guards against decompression bombs. */
  imageMaxPixels: 12_000_000,
  imageOcrMaxChars: 20_000,
  /** Normalized characters in any document. */
  documentMaxChars: 200_000,
  documentMaxBlocks: 5_000,
  /** The existing pipeline input limit (MAX_INPUT_TEXT_LENGTH). Not changed in Phase 7. */
  investigationMaxChars: 5_000,
  /** Text extracted per PDF page above this many characters is flagged as possibly noisy. */
  pdfPageMinUsefulChars: 20,
  /** OCR word confidence (0-1) under which a word counts as low confidence. */
  ocrLowConfidence: 0.6,
  /** Long edge, in pixels, a scanned PDF page is rendered at for OCR. */
  ocrRenderMaxEdge: 2000,
} as const;

export type IngestionLimits = typeof INGESTION_LIMITS;

/** Separator placed between blocks in normalized text and in investigation scope text. */
export const BLOCK_SEPARATOR = '\n\n';

/** Version strings recorded in provenance. Change them when extractor behaviour changes. */
export const EXTRACTOR_VERSIONS = {
  TEXT_INPUT: 'text-input/1',
  URL_READABILITY: 'readability-0.6.0+linkedom-0.18.15/1',
  PDF_TEXT_LAYER: 'pdfjs-6.5.438/1',
  OCR_TESSERACT: 'tesseract.js-7.0.0+eng-4.0.0_best_int/1',
} as const;
