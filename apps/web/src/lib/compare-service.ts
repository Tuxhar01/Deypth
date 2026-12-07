import crypto from 'node:crypto';
import {
  COMPARE_VERSION,
  CompareDocumentLabelSchema,
  CompareLimitsSchema,
  CompareReportSchema,
  DEFAULT_COMPARE_LIMITS,
  buildCompareTraceGraph,
  compareModelRequestReservation,
  type CompareLimits,
  type CompareReport,
  type CompareSpan,
  type CompareVerification,
  type ExternalVerificationStatus,
  type TraceGraph,
} from '@ghostwriter/core';
import {
  canonicalJson,
  PgComparisonRepository,
  saveComparisonResult,
  type ClaimedJob,
  type ComparisonDocumentInput,
  type ComparisonDocumentRecord,
  type ComparisonVerificationRecord,
  type IDatabaseClient,
  type IDatabaseSession,
} from '@ghostwriter/db';
import {
  buildInvestigationScope,
  NormalizedDocumentSchema,
  ScopeError,
  textToDocument,
  type InvestigationScope,
  type NormalizedDocument,
} from '@ghostwriter/ingestion';
import type {
  CompareBlockInput,
  CompareDocumentExecutionInput,
  CompareExecutionOutput,
} from '@ghostwriter/pipeline';
import { computeSha256 } from '@ghostwriter/verification';
import { z } from 'zod';
import { IngestionRejectedError, prepareSubmission } from './ingestion-service';
import {
  createProductionPipeline,
  type InvestigationAttemptResult,
  type InvestigationExecutionOptions,
} from './investigation-service';
import { loadVerifiedReport } from './report-store';

/**
 * Phase 9 Narrative Compare service: limits, submission validation, the worker attempt,
 * persistence of the report and its verified retrieval, and the read-time status of linked
 * external verifications. A comparison is a durable job of kind COMPARE with its own
 * investigation row, so it uses the same claim, lease, cancellation, fencing, dispatch ledger,
 * allowances, retention and deletion as an investigation. No search request is made.
 */

const intEnv = (name: string, fallback: number, min: number, max: number): number => {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v >= min && v <= max ? v : fallback;
};

/** Engineering limits (upper bounds). Environment overrides are clamped. */
export function readCompareLimits(): CompareLimits {
  const d = DEFAULT_COMPARE_LIMITS;
  const maxDocuments = intEnv('COMPARE_MAX_DOCUMENTS', d.maxDocuments, 2, 4);
  const maxClaimsPerDocument = intEnv(
    'COMPARE_MAX_CLAIMS_PER_DOCUMENT',
    d.maxClaimsPerDocument,
    1,
    12,
  );
  return CompareLimitsSchema.parse({
    minDocuments: 2,
    maxDocuments,
    maxCharsPerDocument: intEnv('COMPARE_MAX_CHARS_PER_DOCUMENT', d.maxCharsPerDocument, 500, 5000),
    maxClaimsPerDocument,
    maxTotalClaims: Math.min(
      intEnv('COMPARE_MAX_TOTAL_CLAIMS', d.maxTotalClaims, 2, 48),
      maxDocuments * maxClaimsPerDocument,
    ),
    maxCandidatePairs: intEnv('COMPARE_MAX_CANDIDATE_PAIRS', d.maxCandidatePairs, 1, 48),
    maxAdjudications: intEnv('COMPARE_MAX_ADJUDICATIONS', d.maxAdjudications, 0, 6),
  });
}

export function compareReservation(limits: CompareLimits = readCompareLimits()): number {
  return compareModelRequestReservation(limits);
}

// ---------------------------------------------------------------------------
// Submission
// ---------------------------------------------------------------------------

export const CompareSubmissionSchema = z.object({
  documents: z
    .array(z.object({ label: CompareDocumentLabelSchema, ingestion: z.unknown() }))
    .min(2)
    .max(4),
});

export class CompareRejectedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
    readonly status = 422,
  ) {
    super(message);
    this.name = 'CompareRejectedError';
  }
}

/**
 * Verifies every submitted document with the Phase 7 ingestion checks (structure, offsets,
 * fingerprints, provenance claims, confirmation, URL attestation), builds each selected scope
 * and refuses, never truncates, a scope over the per-document limit. Text is turned into a
 * normalized document here. Errors carry codes, slot numbers and counts only, never text.
 */
export async function prepareCompareSubmission(
  ownerId: string,
  raw: unknown,
  limits: CompareLimits = readCompareLimits(),
): Promise<ComparisonDocumentInput[]> {
  const parsed = CompareSubmissionSchema.safeParse(raw);
  if (!parsed.success) {
    throw new CompareRejectedError(
      'INVALID_COMPARISON',
      `A comparison needs ${limits.minDocuments} to ${limits.maxDocuments} documents, each with a label of 1 to 80 characters.`,
    );
  }
  if (parsed.data.documents.length > limits.maxDocuments) {
    throw new CompareRejectedError(
      'TOO_MANY_DOCUMENTS',
      `At most ${limits.maxDocuments} documents can be compared.`,
    );
  }
  const out: ComparisonDocumentInput[] = [];
  const seen = new Set<string>();
  for (const [position, entry] of parsed.data.documents.entries()) {
    const slot = { slot: position + 1 };
    let document: NormalizedDocument;
    let scope: InvestigationScope;
    const ing = entry.ingestion as { kind?: unknown; text?: unknown } | null;
    try {
      if (ing && ing.kind === 'TEXT') {
        if (typeof ing.text !== 'string' || ing.text.trim().length === 0) {
          throw new CompareRejectedError('INVALID_COMPARISON', 'A text document is empty.', slot);
        }
        if (ing.text.length > limits.maxCharsPerDocument) {
          throw new CompareRejectedError(
            'SCOPE_TOO_LARGE',
            `Document ${position + 1} is ${ing.text.length} characters; the limit is ${limits.maxCharsPerDocument}. Shorten it or select a passage.`,
            { ...slot, selectedChars: ing.text.length, maxChars: limits.maxCharsPerDocument },
            413,
          );
        }
        document = await textToDocument(ing.text, crypto.randomUUID());
        scope = buildInvestigationScope(
          document,
          { blockIds: document.blocks.map((b) => b.id) },
          limits.maxCharsPerDocument,
        );
      } else {
        const prepared = await prepareSubmission(ownerId, entry.ingestion);
        if (prepared.kind !== 'DOCUMENT') {
          throw new CompareRejectedError('INVALID_COMPARISON', 'Unsupported document.', slot);
        }
        document = prepared.prepared.document;
        scope = prepared.prepared.scope;
        if (scope.selectedChars > limits.maxCharsPerDocument) {
          throw new CompareRejectedError(
            'SCOPE_TOO_LARGE',
            `Document ${position + 1} selection is ${scope.selectedChars} characters; the limit is ${limits.maxCharsPerDocument}. Select fewer blocks.`,
            { ...slot, selectedChars: scope.selectedChars, maxChars: limits.maxCharsPerDocument },
            413,
          );
        }
      }
    } catch (err) {
      if (err instanceof CompareRejectedError) throw err;
      if (err instanceof IngestionRejectedError) {
        throw new CompareRejectedError(
          err.code,
          `Document ${position + 1}: ${err.message}`,
          { ...slot, ...(err.details ?? {}) },
          err.code === 'SCOPE_TOO_LARGE' ? 413 : 422,
        );
      }
      if (err instanceof ScopeError) {
        throw new CompareRejectedError(
          'SCOPE_INVALID',
          `Document ${position + 1}: ${err.message}`,
          slot,
        );
      }
      throw err;
    }
    if (seen.has(document.documentId)) {
      throw new CompareRejectedError(
        'DUPLICATE_DOCUMENT',
        `Document ${position + 1} was submitted twice.`,
        slot,
      );
    }
    seen.add(document.documentId);
    out.push({
      position,
      documentId: document.documentId,
      label: entry.label,
      inputKind: document.kind,
      schemaVersion: document.schemaVersion,
      document,
      scope,
      textSha256: document.textSha256,
      extractedTextSha256: document.extractedTextSha256,
      scopeSha256: computeSha256(scope.text),
      artifactVerification: document.provenance.artifact?.verification ?? 'NOT_AVAILABLE',
      serverAttested: document.kind === 'URL',
      correctedBlockCount: document.blocks.filter((b) => b.corrected).length,
    });
  }
  return out;
}

/** Idempotency fingerprint material: every document identity, fingerprint, scope and label. */
export function compareFingerprint(docs: ComparisonDocumentInput[]): string {
  // Pasted text gets a fresh document id per request, so its identity is its content.
  return docs
    .map(
      (d) =>
        `${d.position}:${d.inputKind === 'TEXT' ? 'text' : d.documentId}:${d.textSha256}:${d.scopeSha256}:${d.label}`,
    )
    .join('|');
}

// ---------------------------------------------------------------------------
// Worker attempt
// ---------------------------------------------------------------------------

export interface CompareAttemptResult {
  kind: 'COMPARE';
  report: CompareReport;
  output: CompareExecutionOutput;
  observedModelRequests: number | null;
}

interface RebuiltDocument {
  record: ComparisonDocumentRecord;
  document: NormalizedDocument;
  scope: InvestigationScope;
}

/**
 * Re-reads a stored comparison document: schema, text fingerprint, and the scope rebuilt from the
 * stored selection must reproduce the stored scope fingerprint. Returns null on any mismatch.
 */
export function rebuildStoredDocument(record: ComparisonDocumentRecord): RebuiltDocument | null {
  const doc = NormalizedDocumentSchema.safeParse(record.document);
  if (!doc.success) return null;
  if (doc.data.textSha256 !== record.textSha256 || doc.data.documentId !== record.documentId)
    return null;
  if (computeSha256(doc.data.text) !== doc.data.textSha256) return null;
  const stored = record.scope as { selectedBlockIds?: unknown } | null;
  const ids = Array.isArray(stored?.selectedBlockIds) ? stored!.selectedBlockIds.map(String) : [];
  let scope: InvestigationScope;
  try {
    scope = buildInvestigationScope(doc.data, { blockIds: ids }, 5000);
  } catch {
    return null;
  }
  if (computeSha256(scope.text) !== record.scopeSha256) return null;
  return { record, document: doc.data, scope };
}

function toExecutionInput(r: RebuiltDocument): CompareDocumentExecutionInput {
  const { document: doc, scope, record } = r;
  const byId = new Map(doc.blocks.map((b) => [b.id, b]));
  const selected = new Set(scope.selectedBlockIds);
  const blocks: CompareBlockInput[] = scope.segments.map((seg) => {
    const b = byId.get(seg.blockId)!;
    return {
      blockId: b.id,
      scopeStart: seg.scopeStart,
      scopeEnd: seg.scopeEnd,
      documentStart: b.start,
      ...(b.page ? { page: b.page } : {}),
      method: b.method,
      heading: b.kind === 'HEADING',
      lowConfidenceRanges: b.corrected
        ? []
        : (b.ocr?.lowConfidenceWords ?? []).map(
            (w) => [seg.scopeStart + w.start, seg.scopeStart + w.end] as [number, number],
          ),
    };
  });
  const meta = doc.metadata;
  return {
    document: {
      documentId: doc.documentId,
      position: record.position,
      label: record.label,
      kind: doc.kind,
      metadata: {
        ...(meta.title ? { title: meta.title } : {}),
        ...(meta.author ? { author: meta.author } : {}),
        ...(meta.publishedAt ? { publishedAt: meta.publishedAt } : {}),
        ...(meta.siteName ? { siteName: meta.siteName } : {}),
        ...(meta.filename ? { filename: meta.filename } : {}),
        ...(doc.provenance.source?.finalUrl ? { finalUrl: doc.provenance.source.finalUrl } : {}),
        ...(meta.canonicalUrlDeclared ? { canonicalUrlDeclared: meta.canonicalUrlDeclared } : {}),
      },
      provenance: {
        extractionLocation: doc.provenance.extraction.location,
        method: doc.provenance.extraction.method,
        extractorVersion: doc.provenance.extraction.extractorVersion,
        artifactVerification: doc.provenance.artifact?.verification ?? 'NOT_AVAILABLE',
        metadataVerification: doc.provenance.metadataVerification,
        serverAttested: record.serverAttested,
      },
      textSha256: doc.textSha256,
      extractedTextSha256: doc.extractedTextSha256,
      scopeSha256: record.scopeSha256,
      selectedChars: scope.selectedChars,
      totalChars: scope.totalChars,
      selectedBlockCount: scope.selectedBlockCount,
      excludedBlockCount: scope.excludedBlockCount,
      correctedBlockCount: record.correctedBlockCount,
      lowConfidenceOcrBlocks: doc.blocks.filter(
        (b) => selected.has(b.id) && !b.corrected && (b.ocr?.lowConfidenceWords.length ?? 0) > 0,
      ).length,
      confirmedByUser: doc.confirmation.confirmedByUser,
      truncatedAtExtraction: doc.coverage.truncated,
      warningCodes: [...new Set(doc.warnings.map((w) => w.code))].slice(0, 30),
    },
    scopeText: scope.text,
    blocks,
  };
}

function errorAttempt(
  status: number,
  code: string,
  message: string,
  id: string,
): InvestigationAttemptResult {
  return {
    kind: 'ERROR',
    status,
    errorCode: code,
    body: { error: code, message, requestId: `job-${id}` },
  };
}

/** Loads and re-verifies the stored documents, then runs the comparison with a fresh budget. */
export async function runCompareAttempt(
  client: IDatabaseClient,
  job: ClaimedJob,
  ctx: { signal: AbortSignal; deadlineMs: number },
  options?: InvestigationExecutionOptions,
): Promise<CompareAttemptResult | InvestigationAttemptResult> {
  const records = await new PgComparisonRepository(client).findDocumentsForJob(job.investigationId);
  const limits = readCompareLimits();
  if (records.length < 2 || records.length > limits.maxDocuments) {
    return errorAttempt(
      500,
      'COMPARE_DOCUMENTS_INVALID',
      'The comparison documents could not be read.',
      job.investigationId,
    );
  }
  const rebuilt = records.map(rebuildStoredDocument);
  if (rebuilt.some((r) => r === null)) {
    return errorAttempt(
      500,
      'COMPARE_DOCUMENTS_INVALID',
      'A stored comparison document failed its integrity checks.',
      job.investigationId,
    );
  }
  const reservation = compareReservation(limits);
  // A fresh pipeline, coordinator and budget per attempt. No framing reserve: Compare has no
  // framing stage. Adjudication uses COMPARISON priority within the protected share.
  const { pipeline } = createProductionPipeline(options ?? {}, {
    maxTotalBudget: reservation,
    protectedComparisonBudget: limits.maxAdjudications,
    reservedForFraming: 0,
    framingReserveMs: 0,
    reservedFramingWindowSlots: 0,
  });
  const output = await pipeline.runCompare(
    {
      comparisonId: job.investigationId,
      documents: (rebuilt as RebuiltDocument[]).map(toExecutionInput),
      limits,
    },
    { signal: ctx.signal, deadlineMs: ctx.deadlineMs },
  );
  return {
    kind: 'COMPARE',
    report: output.report,
    output,
    observedModelRequests: output.providerTelemetry
      ? output.providerTelemetry.physicalAttempts
      : null,
  };
}

export function compareDigest(report: CompareReport): string {
  return crypto.createHash('sha256').update(canonicalJson(report)).digest('hex');
}

/** Writes the report record in the caller's transaction (with the fenced job completion). */
export async function writeCompareBundle(
  session: IDatabaseSession,
  input: { comparisonId: string; ownerId: string; attempt: CompareAttemptResult; now: Date },
): Promise<void> {
  const report = input.attempt.report;
  await saveComparisonResult(session, {
    comparisonId: input.comparisonId,
    ownerId: input.ownerId,
    status: report.status,
    analysisVersion: COMPARE_VERSION,
    document: report,
    digest: compareDigest(report),
    now: input.now,
  });
  await session.query(`UPDATE investigations SET status = $2, updated_at = $3 WHERE id = $1;`, [
    input.comparisonId,
    report.status === 'COMPLETED'
      ? 'COMPLETED'
      : report.status === 'PARTIAL'
        ? 'INCOMPLETE'
        : 'FAILED',
    input.now.toISOString(),
  ]);
}

// ---------------------------------------------------------------------------
// Verified retrieval
// ---------------------------------------------------------------------------

export type LoadedComparison =
  | { kind: 'OK'; report: CompareReport; documents: RebuiltDocument[] }
  | { kind: 'MISSING' }
  | { kind: 'INTEGRITY_FAILED'; reason: 'DIGEST' | 'SCHEMA' | 'IDENTITY' | 'DOCUMENT' | 'SPAN' };

/**
 * Loads a stored comparison for its owner and re-verifies it: digest, schema, identity, every
 * document (fingerprints and the rebuilt scope) and every span (verbatim slice of the scope text
 * at its UTF-16 offsets and its SHA-256). A failure is reported, never repaired. Containment shows
 * the wording is in the document, not that any relationship holds.
 */
export async function loadVerifiedComparison(
  client: IDatabaseClient,
  ownerId: string,
  comparisonId: string,
): Promise<LoadedComparison> {
  const repo = new PgComparisonRepository(client);
  const record = await repo.findResultForOwner(ownerId, comparisonId);
  if (!record) return { kind: 'MISSING' };
  const parsed = CompareReportSchema.safeParse(record.document);
  if (!parsed.success) return { kind: 'INTEGRITY_FAILED', reason: 'SCHEMA' };
  if (compareDigest(record.document as CompareReport) !== record.digest) {
    return { kind: 'INTEGRITY_FAILED', reason: 'DIGEST' };
  }
  const report = parsed.data;
  if (report.comparisonId !== comparisonId) return { kind: 'INTEGRITY_FAILED', reason: 'IDENTITY' };
  const records = await repo.findDocumentsForOwner(ownerId, comparisonId);
  const docs: RebuiltDocument[] = [];
  const scopeText = new Map<string, string>();
  for (const d of report.documents) {
    const rec = records.find((r) => r.documentId === d.documentId && r.position === d.position);
    const rebuilt = rec ? rebuildStoredDocument(rec) : null;
    if (
      !rebuilt ||
      rebuilt.record.scopeSha256 !== d.scopeSha256 ||
      rebuilt.document.textSha256 !== d.textSha256
    ) {
      return { kind: 'INTEGRITY_FAILED', reason: 'DOCUMENT' };
    }
    docs.push(rebuilt);
    scopeText.set(d.documentId, rebuilt.scope.text);
  }
  const claimDoc = new Map(report.claims.map((c) => [c.id, c.documentId]));
  const spans: CompareSpan[] = [
    ...report.claims.flatMap((c) => (c.span ? [c.span] : [])),
    ...report.relationships.flatMap((r) => r.spans),
    ...report.narrative.flatMap((n) => n.spans),
  ];
  for (const s of spans) {
    const text = scopeText.get(s.documentId);
    const slice = text?.slice(s.scopeStart, s.scopeEnd);
    if (
      text === undefined ||
      claimDoc.get(s.claimId) !== s.documentId ||
      slice !== s.quote ||
      computeSha256(slice) !== s.quoteSha256
    ) {
      return { kind: 'INTEGRITY_FAILED', reason: 'SPAN' };
    }
  }
  for (const r of report.relationships) {
    if (r.claimIds.some((id) => !claimDoc.has(id)))
      return { kind: 'INTEGRITY_FAILED', reason: 'SPAN' };
  }
  return { kind: 'OK', report, documents: docs };
}

/** Read-time status of a linked verification investigation, from its job and verified report. */
export async function verificationStatus(
  client: IDatabaseClient,
  link: ComparisonVerificationRecord,
): Promise<CompareVerification> {
  const base = {
    investigationId: link.childInvestigationId,
    claimIds: link.claimIds.slice(0, 4),
    createdAt: link.createdAt,
  };
  const state = link.job?.state;
  let status: ExternalVerificationStatus;
  let verdicts: CompareVerification['verdicts'];
  if (state === 'QUEUED') status = 'VERIFICATION_QUEUED';
  else if (state === 'RUNNING') status = 'VERIFICATION_IN_PROGRESS';
  else if (!link.reportStatus) status = 'INCOMPLETE_VERIFICATION';
  else {
    const loaded = await loadVerifiedReport(client, link.childInvestigationId);
    if (loaded.kind !== 'OK') status = 'INCOMPLETE_VERIFICATION';
    else {
      const r = loaded.response;
      verdicts = r.claims
        .slice(0, 20)
        .map((c) => ({ claimText: c.claimText.slice(0, 1000), factualStatus: c.factualStatus }));
      if (
        r.status === 'EVALUATION_INCOMPLETE' ||
        r.status === 'PARTIAL_FAILURE' ||
        r.status === 'FAILED'
      ) {
        status = 'INCOMPLETE_VERIFICATION';
      } else if (
        r.claims.some((c) => c.uncertaintyReasons?.some((u) => u.code === 'CONFLICTING_EVIDENCE'))
      ) {
        status = 'CONFLICTING_EVIDENCE';
      } else if (r.claims.some((c) => c.factualStatus !== 'UNVERIFIABLE')) {
        status = 'VERIFIED_ASSESSMENT_AVAILABLE';
      } else {
        status = 'INSUFFICIENT_EVIDENCE';
      }
    }
  }
  return { ...base, status, ...(verdicts ? { verdicts } : {}) };
}

export function compareTrace(
  report: CompareReport,
  verifications: CompareVerification[],
): TraceGraph {
  return buildCompareTraceGraph(report, verifications);
}
