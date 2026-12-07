import crypto from 'node:crypto';
import { canonicalJson } from '@ghostwriter/db';
import {
  buildInvestigationScope,
  IngestionInputSchema,
  INGESTION_LIMITS,
  mapScopeSpanToRegions,
  NormalizedDocumentSchema,
  ScopeError,
  verifyNormalizedDocument,
  type InputRegion,
  type InvestigationScope,
  type NormalizedDocument,
} from '@ghostwriter/ingestion';
import type { InvestigationExecutionResult } from '@ghostwriter/pipeline';
import type { InputDocumentSummary, InvestigationResponse } from './api-types';

/** A verified submitted document and the scope selected for investigation. */
export interface PreparedDocument {
  document: NormalizedDocument;
  scope: InvestigationScope;
}

export type PreparedSubmission =
  { kind: 'TEXT'; text: string } | { kind: 'DOCUMENT'; text: string; prepared: PreparedDocument };

export class IngestionRejectedError extends Error {
  constructor(
    readonly code:
      | 'INVALID_INGESTION'
      | 'DOCUMENT_REJECTED'
      | 'ATTESTATION_INVALID'
      | 'SCOPE_TOO_LARGE'
      | 'SCOPE_INVALID',
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'IngestionRejectedError';
  }
}

const ATTESTATION_TTL_MS = 30 * 60_000;

function attestationKey(): Buffer {
  const secret = process.env['BETTER_AUTH_SECRET'] ?? '';
  if (secret.length < 32) throw new Error('Attestation key unavailable.');
  return crypto.createHmac('sha256', secret).update('deypth-url-attestation-v1').digest();
}

/**
 * Digest of the server-established parts of a URL document: identity, the extracted text
 * fingerprint (stable under user corrections), metadata, fetched source and extraction facts.
 * Blocks are bound through extractedTextSha256, which the server recomputes from them.
 */
function attestationDigest(doc: NormalizedDocument): string {
  return crypto
    .createHash('sha256')
    .update(
      canonicalJson({
        documentId: doc.documentId,
        kind: doc.kind,
        extractedTextSha256: doc.extractedTextSha256,
        metadata: doc.metadata,
        source: doc.provenance.source ?? null,
        artifact: doc.provenance.artifact ?? null,
        extraction: doc.provenance.extraction,
        metadataVerification: doc.provenance.metadataVerification,
        coverage: { truncated: doc.coverage.truncated },
      }),
    )
    .digest('hex');
}

/**
 * Signs a URL preview for one owner. The client returns the document with the attestation at
 * submission; the server then knows the extracted text, metadata and source are what it fetched
 * (user corrections are recorded separately and remain visible).
 */
export function signUrlPreview(ownerId: string, doc: NormalizedDocument, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const payload = Buffer.from(JSON.stringify({ v: 1, iat })).toString('base64url');
  const mac = crypto
    .createHmac('sha256', attestationKey())
    .update(`${payload}|${ownerId}|${attestationDigest(doc)}`)
    .digest('base64url');
  return `${payload}.${mac}`;
}

export function verifyUrlAttestation(
  ownerId: string,
  doc: NormalizedDocument,
  token: string,
  now = Date.now(),
): boolean {
  const [payload, mac] = token.split('.');
  if (!payload || !mac) return false;
  let iat: number;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      v?: number;
      iat?: number;
    };
    if (parsed.v !== 1 || typeof parsed.iat !== 'number') return false;
    iat = parsed.iat;
  } catch {
    return false;
  }
  if (now - iat * 1000 > ATTESTATION_TTL_MS || iat * 1000 - now > 60_000) return false;
  const expected = crypto
    .createHmac('sha256', attestationKey())
    .update(`${payload}|${ownerId}|${attestationDigest(doc)}`)
    .digest();
  const given = Buffer.from(mac, 'base64url');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * Validates a workspace ingestion submission and produces the text the pipeline investigates.
 * Plain text passes through. Documents are verified (structure, offsets, fingerprints, limits,
 * provenance claims, confirmation); URL documents must carry a valid attestation from this
 * server for this owner. The scope must fit the existing investigation limit; it is never cut.
 */
export async function prepareSubmission(
  ownerId: string,
  raw: unknown,
  /** Scope limit; the investigation limit by default. Editorial Review passes its own. */
  maxChars: number = INGESTION_LIMITS.investigationMaxChars,
): Promise<PreparedSubmission> {
  const parsed = IngestionInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new IngestionRejectedError(
      'INVALID_INGESTION',
      'The submission is not a valid ingestion request.',
    );
  }
  const input = parsed.data;
  if (input.kind === 'TEXT') return { kind: 'TEXT', text: input.text };

  const verified = await verifyNormalizedDocument(input.document, {
    expectedKind: input.kind,
    clientSubmitted: input.kind !== 'URL',
  });
  if (!verified.ok) {
    throw new IngestionRejectedError(
      'DOCUMENT_REJECTED',
      'The submitted document failed verification.',
      {
        issues: verified.issues.map((i) => i.code),
      },
    );
  }
  const document = verified.document;
  if (input.kind === 'URL') {
    if (
      document.provenance.extraction.location !== 'SERVER' ||
      !document.provenance.source ||
      !verifyUrlAttestation(ownerId, document, input.attestation)
    ) {
      throw new IngestionRejectedError(
        'ATTESTATION_INVALID',
        'This page preview is not valid for your account or has expired. Load the URL again.',
      );
    }
  }
  let scope: InvestigationScope;
  try {
    scope = buildInvestigationScope(document, input.selection, maxChars);
  } catch (err) {
    if (err instanceof ScopeError) {
      throw new IngestionRejectedError(
        err.code === 'SCOPE_TOO_LARGE' ? 'SCOPE_TOO_LARGE' : 'SCOPE_INVALID',
        err.message,
        err.selectedChars !== undefined
          ? { selectedChars: err.selectedChars, maxChars }
          : undefined,
      );
    }
    throw err;
  }
  return { kind: 'DOCUMENT', text: scope.text, prepared: { document, scope } };
}

export function parseStoredDocument(raw: {
  document: unknown;
  scope: unknown;
}): PreparedDocument | null {
  const doc = NormalizedDocumentSchema.safeParse(raw.document);
  if (!doc.success || !raw.scope || typeof raw.scope !== 'object') return null;
  return { document: doc.data, scope: raw.scope as InvestigationScope };
}

/** Claim id to its regions in the submitted document. */
export function mapClaimRegions(
  prepared: PreparedDocument,
  claims: Array<{ id: string; span?: { startOffset: number; endOffset: number } }>,
): Map<string, InputRegion[]> {
  const out = new Map<string, InputRegion[]>();
  for (const claim of claims) {
    if (!claim.span) continue;
    const regions = mapScopeSpanToRegions(prepared.document, prepared.scope, claim.span);
    if (regions.length > 0) out.set(claim.id, regions.slice(0, 50));
  }
  return out;
}

const DEFINITIVE = new Set(['FACTUALLY_ACCURATE', 'FACTUALLY_INACCURATE']);

/** True when a selected block still has low-confidence OCR words the user did not correct. */
export function scopeHasLowConfidenceOcr(prepared: PreparedDocument): boolean {
  const selected = new Set(prepared.scope.selectedBlockIds);
  return prepared.document.blocks.some(
    (b) => selected.has(b.id) && !b.corrected && (b.ocr?.lowConfidenceWords.length ?? 0) > 0,
  );
}
const DECISIVE_ROLES = new Set(['ESTABLISHED_VERDICT', 'CONFLICTING']);

/**
 * Input extraction policy, applied to the pipeline result before the report is formatted and
 * persisted. A claim whose wording overlaps low-confidence OCR words the user did not correct
 * cannot keep a definitive verdict: evidence was compared with the recognized wording, which may
 * not be what the document says. Such claims become UNVERIFIABLE with INPUT_EXTRACTION_UNCERTAIN,
 * the verdict-bearing roles of their citations become ELIGIBLE_NOT_DECISIVE (the quotations stay
 * and remain verified), and the summary says so. This only removes conclusions; it never adds one.
 */
export function applyInputExtractionPolicy(
  result: InvestigationExecutionResult,
  regions: Map<string, InputRegion[]>,
  prepared?: PreparedDocument,
): { downgradedClaimIds: string[] } {
  const affected = new Set(
    [...regions.entries()].filter(([, rs]) => rs.some((r) => r.lowConfidenceOcr)).map(([id]) => id),
  );
  // Fail closed: when the investigated text contains uncorrected low-confidence words, a claim
  // that cannot be located in that text (a paraphrase, or wording the model produced) cannot be
  // shown to come from confidently recognized text.
  if (prepared && scopeHasLowConfidenceOcr(prepared)) {
    for (const claim of result.report.claims) {
      if (!regions.has(claim.id)) affected.add(claim.id);
    }
  }
  const downgraded: string[] = [];
  const claimLists = [result.report.claims, result.persistencePayload?.claims ?? []];
  for (const list of claimLists) {
    for (const claim of list) {
      if (!affected.has(claim.id)) continue;
      const already = (claim.uncertaintyReasons ?? []).some(
        (r) => r.code === 'INPUT_EXTRACTION_UNCERTAIN',
      );
      if (already) continue;
      const before = claim.factualStatus ?? 'UNVERIFIABLE';
      const origin = regions.has(claim.id)
        ? "This claim's wording comes from text recognized with low OCR confidence."
        : 'This claim could not be located in the submitted text, which contains words recognized with low OCR confidence.';
      claim.uncertaintyReasons = [
        ...(claim.uncertaintyReasons ?? []),
        {
          code: 'INPUT_EXTRACTION_UNCERTAIN',
          message: DEFINITIVE.has(before)
            ? `${origin} Evidence was evaluated against the recognized wording (provisional result: ${before}), which may differ from the original document. Correct the text and rerun for a conclusion.`
            : `${origin} The wording may differ from the original document.`,
        },
      ];
      if (DEFINITIVE.has(before)) claim.factualStatus = 'UNVERIFIABLE';
      if (list === result.report.claims && !downgraded.includes(claim.id))
        downgraded.push(claim.id);
    }
  }
  if (affected.size > 0) {
    for (const list of [result.report.citations, result.persistencePayload?.citations ?? []]) {
      for (const c of list) {
        if (affected.has(c.claimId) && c.verdictRole && DECISIVE_ROLES.has(c.verdictRole)) {
          c.verdictRole = 'ELIGIBLE_NOT_DECISIVE';
        }
      }
    }
  }
  if (downgraded.length > 0) {
    const note = `${downgraded.length} claim(s) rely on text recognized with low OCR confidence and are reported without a definitive conclusion.`;
    result.report.executiveSummary = `${note} ${result.report.executiveSummary}`;
    const definitiveLeft = result.report.claims.some((c) => DEFINITIVE.has(c.factualStatus ?? ''));
    if (!definitiveLeft) result.report.hasSufficientEvidence = false;
  }
  return { downgradedClaimIds: downgraded };
}

/** Report-side summary of the submitted document and the scope that was investigated. */
export function summarizeInputDocument(
  prepared: PreparedDocument,
  claimsWithoutRegion: number,
): InputDocumentSummary {
  const { document: doc, scope } = prepared;
  const methods = Array.from(new Set(doc.blocks.map((b) => b.method)));
  const lowOcr = doc.blocks.filter(
    (b) => !b.corrected && (b.ocr?.lowConfidenceWords.length ?? 0) > 0,
  ).length;
  const parts = [
    `Investigated ${scope.selectedBlockCount} of ${scope.totalBlockCount} extracted blocks (${scope.selectedChars} of ${scope.totalChars} characters).`,
  ];
  if (doc.coverage.truncated) parts.push('Extraction did not cover the whole document.');
  if (doc.coverage.pagesNotProcessed?.length) {
    parts.push(`Pages not processed: ${doc.coverage.pagesNotProcessed.join(', ')}.`);
  }
  parts.push(
    'Only claims extracted from the selected text were checked; other statements were not.',
  );
  parts.push('The document is the subject of the investigation, not evidence for its own claims.');
  return {
    documentId: doc.documentId,
    kind: doc.kind,
    ...(doc.metadata.title ? { title: doc.metadata.title } : {}),
    ...(doc.metadata.author ? { author: doc.metadata.author } : {}),
    ...(doc.metadata.publishedAt ? { publishedAt: doc.metadata.publishedAt } : {}),
    ...(doc.metadata.siteName ? { siteName: doc.metadata.siteName } : {}),
    ...(doc.metadata.filename ? { filename: doc.metadata.filename } : {}),
    ...(doc.provenance.source
      ? {
          requestedUrl: doc.provenance.source.requestedUrl,
          finalUrl: doc.provenance.source.finalUrl,
          retrievedAt: doc.provenance.source.retrievedAt,
        }
      : {}),
    ...(doc.metadata.canonicalUrlDeclared
      ? { canonicalUrlDeclared: doc.metadata.canonicalUrlDeclared }
      : {}),
    extraction: {
      location: doc.provenance.extraction.location,
      method: doc.provenance.extraction.method,
      extractorVersion: doc.provenance.extraction.extractorVersion,
      methodsUsed: methods,
    },
    ...(doc.provenance.artifact?.sha256 ? { artifactSha256: doc.provenance.artifact.sha256 } : {}),
    artifactVerification: doc.provenance.artifact?.verification ?? 'NOT_AVAILABLE',
    metadataVerification: doc.provenance.metadataVerification,
    textSha256: doc.textSha256,
    extractedTextSha256: doc.extractedTextSha256,
    correctedBlockCount: doc.blocks.filter((b) => b.corrected).length,
    lowConfidenceOcrBlockCount: lowOcr,
    warnings: doc.warnings
      .slice(0, 50)
      .map((w) => ({ code: w.code, message: w.message, ...(w.page ? { page: w.page } : {}) })),
    coverage: {
      ...(doc.coverage.totalPages !== undefined ? { totalPages: doc.coverage.totalPages } : {}),
      ...(doc.coverage.processedPages !== undefined
        ? { processedPages: doc.coverage.processedPages }
        : {}),
      ...(doc.coverage.ocrPages !== undefined ? { ocrPages: doc.coverage.ocrPages } : {}),
      ...(doc.coverage.pagesNotProcessed
        ? { pagesNotProcessed: doc.coverage.pagesNotProcessed }
        : {}),
      extractionTruncated: doc.coverage.truncated,
      totalChars: scope.totalChars,
      selectedChars: scope.selectedChars,
      totalBlocks: scope.totalBlockCount,
      selectedBlocks: scope.selectedBlockCount,
      pagesInScope: scope.pagesInScope,
      claimsWithoutRegion,
    },
    scopeNotice: parts.join(' '),
  };
}

/** Adds the input summary and claim regions to a formatted response (additive fields). */
export function attachInputDocument(
  response: InvestigationResponse,
  prepared: PreparedDocument,
  regions: Map<string, InputRegion[]>,
): InvestigationResponse {
  const claims = response.claims.map((c) => {
    const r = regions.get(c.id);
    return r ? { ...c, inputRegions: r } : c;
  });
  const withoutRegion = claims.filter((c) => !c.inputRegions).length;
  return { ...response, claims, inputDocument: summarizeInputDocument(prepared, withoutRegion) };
}
