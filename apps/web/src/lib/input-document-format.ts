import type { FrontendClaimResult, InputDocumentSummary } from './api-types';

const KIND_LABEL: Record<InputDocumentSummary['kind'], string> = {
  TEXT: 'Text',
  URL: 'Web page',
  PDF: 'PDF',
  IMAGE: 'Image (text recognition)',
};

const VERIFICATION_LABEL: Record<InputDocumentSummary['artifactVerification'], string> = {
  SERVER_VERIFIED: 'verified by the server',
  CLIENT_REPORTED: 'reported by the browser, not verified by the server',
  NOT_AVAILABLE: 'not available',
};

/**
 * Plain lines describing the submitted document. The report UI and the clipboard text both use
 * this, so they cannot disagree.
 */
export function inputDocumentLines(
  doc: InputDocumentSummary,
): Array<{ label: string; value: string }> {
  const lines: Array<{ label: string; value: string }> = [
    { label: 'Input', value: KIND_LABEL[doc.kind] },
  ];
  if (doc.title) lines.push({ label: 'Title (as stated by the document)', value: doc.title });
  if (doc.author) lines.push({ label: 'Author (as stated by the document)', value: doc.author });
  if (doc.publishedAt) {
    lines.push({ label: 'Published (as stated by the document)', value: doc.publishedAt });
  }
  if (doc.filename) lines.push({ label: 'File', value: doc.filename });
  if (doc.finalUrl) {
    lines.push({
      label: 'Fetched from',
      value:
        doc.requestedUrl && doc.requestedUrl !== doc.finalUrl
          ? `${doc.finalUrl} (requested ${doc.requestedUrl})`
          : doc.finalUrl,
    });
  }
  if (doc.retrievedAt) lines.push({ label: 'Retrieved', value: doc.retrievedAt });
  if (doc.canonicalUrlDeclared) {
    lines.push({
      label: 'Declared canonical address (a signal only)',
      value: doc.canonicalUrlDeclared,
    });
  }
  lines.push({
    label: 'Extraction',
    value: `${doc.extraction.location === 'SERVER' ? 'Server' : 'Browser'}, ${doc.extraction.methodsUsed.join(', ')} (${doc.extraction.extractorVersion})`,
  });
  lines.push({
    label: 'File or page fingerprint',
    value: doc.artifactSha256
      ? `SHA-256 ${doc.artifactSha256}, ${VERIFICATION_LABEL[doc.artifactVerification]}`
      : VERIFICATION_LABEL[doc.artifactVerification],
  });
  lines.push({ label: 'Metadata', value: VERIFICATION_LABEL[doc.metadataVerification] });
  const c = doc.coverage;
  const pageText =
    c.totalPages !== undefined
      ? `${c.processedPages ?? 0} of ${c.totalPages} pages extracted${c.ocrPages ? ` (${c.ocrPages} by text recognition)` : ''}${c.pagesNotProcessed?.length ? `; pages not processed: ${c.pagesNotProcessed.length}` : ''}. `
      : '';
  lines.push({
    label: 'Scope',
    value: `${pageText}${c.selectedBlocks} of ${c.totalBlocks} blocks, ${c.selectedChars} of ${c.totalChars} characters investigated.${c.extractionTruncated ? ' Extraction stopped at a limit.' : ''}`,
  });
  if (doc.correctedBlockCount > 0) {
    lines.push({
      label: 'Corrections',
      value: `${doc.correctedBlockCount} block(s) corrected by the user`,
    });
  }
  if (doc.lowConfidenceOcrBlockCount > 0) {
    lines.push({
      label: 'Recognition quality',
      value: `${doc.lowConfidenceOcrBlockCount} block(s) contain uncorrected low-confidence words`,
    });
  }
  if (c.claimsWithoutRegion > 0) {
    lines.push({
      label: 'Claim locations',
      value: `${c.claimsWithoutRegion} claim(s) could not be located in the document text`,
    });
  }
  lines.push({ label: 'Note', value: doc.scopeNotice });
  return lines;
}

/** "page 3, block p3-b2" style location of a claim in the submitted document. */
export function claimRegionLabel(claim: FrontendClaimResult): string | null {
  const regions = claim.inputRegions ?? [];
  if (regions.length === 0) return null;
  const parts = regions.slice(0, 5).map((r) => {
    const where = r.page ? `page ${r.page}, block ${r.blockId}` : `block ${r.blockId}`;
    const flags = [
      r.method === 'OCR_TESSERACT' ? 'recognized text' : null,
      r.corrected ? 'corrected by the user' : null,
      r.lowConfidenceOcr ? 'low recognition confidence' : null,
    ].filter(Boolean);
    return flags.length > 0 ? `${where} (${flags.join(', ')})` : where;
  });
  const more = regions.length > 5 ? `, and ${regions.length - 5} more` : '';
  return `${parts.join('; ')}${more}`;
}
