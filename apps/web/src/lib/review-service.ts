import crypto from 'node:crypto';
import {
  REVIEW_VERSION,
  ReviewLimitsSchema,
  ReviewTriageReportSchema,
  DEFAULT_REVIEW_LIMITS,
  reviewCheckCount,
  reviewTriageReservation,
  type ReviewCheck,
  type ReviewClaim,
  type ReviewClaimStatus,
  type ReviewLimits,
  type ReviewRecommendation,
  type ReviewTriageReport,
} from '@ghostwriter/core';
import {
  canonicalJson,
  PgReviewRepository,
  saveReviewResult,
  type ClaimedJob,
  type IDatabaseClient,
  type IDatabaseSession,
  type ReviewCheckRecord,
  type ReviewDraftInput,
  type ReviewDraftRecord,
} from '@ghostwriter/db';
import {
  buildInvestigationScope,
  NormalizedDocumentSchema,
  ScopeError,
  textToDocument,
  type InvestigationScope,
  type NormalizedDocument,
} from '@ghostwriter/ingestion';
import type { ReviewBlockInput, ReviewTriageOutput } from '@ghostwriter/pipeline';
import { computeSha256 } from '@ghostwriter/verification';
import { z } from 'zod';
import { MAX_INPUT_TEXT_LENGTH, type InvestigationResponse } from './api-types';
import { lensForReport } from './challenge-service';
import { IngestionRejectedError, prepareSubmission } from './ingestion-service';
import {
  createProductionPipeline,
  type InvestigationAttemptResult,
  type InvestigationExecutionOptions,
} from './investigation-service';
import { loadVerifiedReport } from './report-store';
import {
  assessmentsFor,
  recommendationsFor,
  type CheckedAssessment,
} from './review-recommendations';
import type { ReviewClaimView, ReviewView } from './review-format';

export type { ReviewClaimView, ReviewView } from './review-format';

/**
 * Phase 10 Editorial Review service. A review is a durable job of kind REVIEW (triage: claim
 * extraction over bounded segments of the draft). Selected claims are checked by ordinary
 * investigations linked through review_checks, each with the normal reservation and daily
 * attempt. Recommendations are derived on read, deterministically, from verified reports.
 */

const intEnv = (name: string, fallback: number, min: number, max: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = Number(raw);
  return Number.isInteger(v) && v >= min && v <= max ? v : fallback;
};

/** Engineering limits (upper bounds). Environment overrides are clamped. */
export function readReviewLimits(): ReviewLimits {
  const d = DEFAULT_REVIEW_LIMITS;
  return ReviewLimitsSchema.parse({
    maxSelectedChars: intEnv('REVIEW_MAX_SELECTED_CHARS', d.maxSelectedChars, 1000, 20000),
    segmentChars: d.segmentChars,
    maxClaims: intEnv('REVIEW_MAX_CLAIMS', d.maxClaims, 1, 40),
    maxSelectedClaims: intEnv('REVIEW_MAX_SELECTED_CLAIMS', d.maxSelectedClaims, 1, 12),
    claimsPerCheck: intEnv('REVIEW_CLAIMS_PER_CHECK', d.claimsPerCheck, 1, 3),
  });
}

export function reviewReservation(limits: ReviewLimits = readReviewLimits()): number {
  return reviewTriageReservation(limits);
}

export class ReviewRejectedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
    readonly status = 422,
  ) {
    super(message);
    this.name = 'ReviewRejectedError';
  }
}

const ReviewSubmissionSchema = z.object({ ingestion: z.unknown() });

/**
 * Verifies the draft with the Phase 7 ingestion checks and builds its scope with the review
 * limit. A selection over the limit is refused with its size, never truncated.
 */
export async function prepareReviewSubmission(
  ownerId: string,
  raw: unknown,
  limits: ReviewLimits = readReviewLimits(),
): Promise<ReviewDraftInput> {
  const parsed = ReviewSubmissionSchema.safeParse(raw);
  const ing = parsed.success ? (parsed.data.ingestion as { kind?: unknown; text?: unknown }) : null;
  if (!ing || typeof ing !== 'object') {
    throw new ReviewRejectedError('INVALID_REVIEW', 'Expected { ingestion } with a draft.');
  }
  let document: NormalizedDocument;
  let scope: InvestigationScope;
  try {
    if (ing.kind === 'TEXT') {
      if (typeof ing.text !== 'string' || ing.text.trim().length === 0) {
        throw new ReviewRejectedError('INVALID_REVIEW', 'The draft is empty.');
      }
      if (ing.text.length > limits.maxSelectedChars) {
        throw new ReviewRejectedError(
          'SCOPE_TOO_LARGE',
          `The draft is ${ing.text.length} characters; a review accepts ${limits.maxSelectedChars}. Select a part of it or split it into several reviews.`,
          { selectedChars: ing.text.length, maxChars: limits.maxSelectedChars },
          413,
        );
      }
      document = await textToDocument(ing.text, crypto.randomUUID());
      scope = buildInvestigationScope(
        document,
        { blockIds: document.blocks.map((b) => b.id) },
        limits.maxSelectedChars,
      );
    } else {
      const prepared = await prepareSubmission(ownerId, ing, limits.maxSelectedChars);
      if (prepared.kind !== 'DOCUMENT') {
        throw new ReviewRejectedError('INVALID_REVIEW', 'Unsupported draft.');
      }
      document = prepared.prepared.document;
      scope = prepared.prepared.scope;
    }
  } catch (err) {
    if (err instanceof ReviewRejectedError) throw err;
    if (err instanceof IngestionRejectedError) {
      throw new ReviewRejectedError(
        err.code,
        err.message,
        err.details,
        err.code === 'SCOPE_TOO_LARGE' ? 413 : 422,
      );
    }
    if (err instanceof ScopeError) {
      throw new ReviewRejectedError(
        err.code === 'SCOPE_TOO_LARGE' ? 'SCOPE_TOO_LARGE' : 'SCOPE_INVALID',
        err.message,
        err.selectedChars !== undefined
          ? { selectedChars: err.selectedChars, maxChars: limits.maxSelectedChars }
          : undefined,
        err.code === 'SCOPE_TOO_LARGE' ? 413 : 422,
      );
    }
    throw err;
  }
  return {
    documentId: document.documentId,
    inputKind: document.kind,
    schemaVersion: document.schemaVersion,
    document,
    scope,
    textSha256: document.textSha256,
    extractedTextSha256: document.extractedTextSha256,
    scopeSha256: computeSha256(scope.text),
    artifactVerification: document.provenance.artifact?.verification ?? 'NOT_AVAILABLE',
  };
}

/** Idempotency material: the draft's identity (content for pasted text) and its scope. */
export function reviewFingerprint(d: ReviewDraftInput): string {
  return `${d.inputKind === 'TEXT' ? 'text' : d.documentId}:${d.textSha256}:${d.scopeSha256}`;
}

// ---------------------------------------------------------------------------
// Draft integrity and the worker attempt
// ---------------------------------------------------------------------------

interface RebuiltDraft {
  document: NormalizedDocument;
  scope: InvestigationScope;
  record: ReviewDraftRecord;
}

/** Re-reads the stored draft; the rebuilt scope must reproduce the stored fingerprint. */
export function rebuildDraft(record: ReviewDraftRecord, maxChars: number): RebuiltDraft | null {
  const doc = NormalizedDocumentSchema.safeParse(record.document);
  if (!doc.success) return null;
  if (doc.data.textSha256 !== record.textSha256 || doc.data.documentId !== record.documentId)
    return null;
  if (computeSha256(doc.data.text) !== doc.data.textSha256) return null;
  const stored = record.scope as { selectedBlockIds?: unknown } | null;
  const ids = Array.isArray(stored?.selectedBlockIds) ? stored!.selectedBlockIds.map(String) : [];
  let scope: InvestigationScope;
  try {
    scope = buildInvestigationScope(doc.data, { blockIds: ids }, maxChars);
  } catch {
    return null;
  }
  if (computeSha256(scope.text) !== record.scopeSha256) return null;
  return { document: doc.data, scope, record };
}

function blocksFor(d: RebuiltDraft): ReviewBlockInput[] {
  const byId = new Map(d.document.blocks.map((b) => [b.id, b]));
  return d.scope.segments.map((seg) => {
    const b = byId.get(seg.blockId)!;
    return {
      blockId: b.id,
      scopeStart: seg.scopeStart,
      scopeEnd: seg.scopeEnd,
      ...(b.page ? { page: b.page } : {}),
      heading: b.kind === 'HEADING',
      lowConfidenceRanges: b.corrected
        ? []
        : (b.ocr?.lowConfidenceWords ?? []).map(
            (w) => [seg.scopeStart + w.start, seg.scopeStart + w.end] as [number, number],
          ),
    };
  });
}

export interface ReviewAttemptResult {
  kind: 'REVIEW';
  report: ReviewTriageReport;
  output: ReviewTriageOutput;
  observedModelRequests: number | null;
}

function errorAttempt(code: string, message: string, id: string): InvestigationAttemptResult {
  return {
    kind: 'ERROR',
    status: 500,
    errorCode: code,
    body: { error: code, message, requestId: `job-${id}` },
  };
}

/** Loads and re-verifies the stored draft, then runs triage with a fresh budget. */
export async function runReviewAttempt(
  client: IDatabaseClient,
  job: ClaimedJob,
  ctx: { signal: AbortSignal; deadlineMs: number },
  options?: InvestigationExecutionOptions,
): Promise<ReviewAttemptResult | InvestigationAttemptResult> {
  const limits = readReviewLimits();
  const record = await new PgReviewRepository(client).findDraftForJob(job.investigationId);
  const draft = record ? rebuildDraft(record, limits.maxSelectedChars) : null;
  if (!draft) {
    return errorAttempt(
      'REVIEW_DRAFT_INVALID',
      'The stored draft failed its integrity checks.',
      job.investigationId,
    );
  }
  const { pipeline } = createProductionPipeline(options ?? {}, {
    maxTotalBudget: reviewTriageReservation(limits),
    protectedComparisonBudget: 1,
    reservedForFraming: 0,
    framingReserveMs: 0,
    reservedFramingWindowSlots: 0,
  });
  const meta = draft.document.metadata;
  const output = await pipeline.runReviewTriage(
    {
      reviewId: job.investigationId,
      scopeText: draft.scope.text,
      blocks: blocksFor(draft),
      limits,
      draft: {
        kind: draft.document.kind,
        ...(meta.title ? { title: meta.title.slice(0, 300) } : {}),
        textSha256: draft.document.textSha256,
        scopeSha256: draft.record.scopeSha256,
        selectedChars: draft.scope.selectedChars,
        totalChars: draft.scope.totalChars,
        excludedBlockCount: draft.scope.excludedBlockCount,
        artifactVerification: draft.record.artifactVerification,
      },
    },
    { signal: ctx.signal, deadlineMs: ctx.deadlineMs },
  );
  return {
    kind: 'REVIEW',
    report: output.report,
    output,
    observedModelRequests: output.providerTelemetry
      ? output.providerTelemetry.physicalAttempts
      : null,
  };
}

export function reviewDigest(report: ReviewTriageReport): string {
  return crypto.createHash('sha256').update(canonicalJson(report)).digest('hex');
}

/** Writes the triage report and the suggested selection in the fenced completion transaction. */
export async function writeReviewBundle(
  session: IDatabaseSession,
  input: { reviewId: string; ownerId: string; attempt: ReviewAttemptResult; now: Date },
): Promise<void> {
  const report = input.attempt.report;
  await saveReviewResult(session, {
    reviewId: input.reviewId,
    ownerId: input.ownerId,
    status: report.status,
    analysisVersion: REVIEW_VERSION,
    document: report,
    digest: reviewDigest(report),
    suggestedClaimIds: report.claims.filter((c) => c.suggestedForCheck).map((c) => c.id),
    now: input.now,
  });
  await session.query(`UPDATE investigations SET status = $2, updated_at = $3 WHERE id = $1;`, [
    input.reviewId,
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

export type LoadedReview =
  | { kind: 'OK'; report: ReviewTriageReport; draft: RebuiltDraft }
  | { kind: 'MISSING' }
  | { kind: 'INTEGRITY_FAILED'; reason: 'DIGEST' | 'SCHEMA' | 'IDENTITY' | 'DRAFT' | 'SPAN' };

/** Loads a stored triage report and re-verifies digest, schema, identity, draft and every span. */
export async function loadVerifiedReview(
  client: IDatabaseClient,
  ownerId: string,
  reviewId: string,
): Promise<LoadedReview> {
  const repo = new PgReviewRepository(client);
  const record = await repo.findResultForOwner(ownerId, reviewId);
  if (!record) return { kind: 'MISSING' };
  const parsed = ReviewTriageReportSchema.safeParse(record.document);
  if (!parsed.success) return { kind: 'INTEGRITY_FAILED', reason: 'SCHEMA' };
  if (reviewDigest(record.document as ReviewTriageReport) !== record.digest) {
    return { kind: 'INTEGRITY_FAILED', reason: 'DIGEST' };
  }
  const report = parsed.data;
  if (report.reviewId !== reviewId) return { kind: 'INTEGRITY_FAILED', reason: 'IDENTITY' };
  const draftRecord = await repo.findDraftForOwner(ownerId, reviewId);
  const draft = draftRecord ? rebuildDraft(draftRecord, report.limits.maxSelectedChars) : null;
  if (
    !draft ||
    draft.record.scopeSha256 !== report.draft.scopeSha256 ||
    draft.document.textSha256 !== report.draft.textSha256
  ) {
    return { kind: 'INTEGRITY_FAILED', reason: 'DRAFT' };
  }
  for (const c of report.claims) {
    if (!c.span) continue;
    const slice = draft.scope.text.slice(c.span.scopeStart, c.span.scopeEnd);
    if (slice !== c.span.quote || computeSha256(slice) !== c.span.quoteSha256) {
      return { kind: 'INTEGRITY_FAILED', reason: 'SPAN' };
    }
  }
  return { kind: 'OK', report, draft };
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

/** The original wording of a claim for a check: whitespace runs collapsed, never cut. */
export function checkWording(claim: ReviewClaim): string {
  return claim.span!.quote.replace(/\s+/g, ' ').trim();
}

function sentenceAroundDraft(text: string, start: number, end: number): string {
  const safeStart = Math.max(0, Math.min(start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(end, text.length));
  const before = text.slice(0, safeStart);
  const after = text.slice(safeEnd);
  const bMatch = /(?:\n\n|[.!?]\s+)[^\n]*$/.exec(before);
  let sentStart = 0;
  if (bMatch) {
    const breakAt = /(?:\n\n|[.!?]\s+)/.exec(bMatch[0])!;
    sentStart = before.length - bMatch[0].length + breakAt[0].length;
  }
  const aMatch = /(?:\n\n|[.!?](?:\s|$))/.exec(after);
  const sentEnd = aMatch
    ? safeEnd + aMatch.index + (aMatch[0].startsWith('\n') ? 0 : 1)
    : text.length;
  return text.slice(sentStart, sentEnd).replace(/\s+/g, ' ').trim();
}

/**
 * Formats one check block: uses the claim's exact excerpt, and when it is a dependent fragment
 * inside a longer sentence of `draftScopeText`, appends the surrounding sentence on the same
 * paragraph line (`[Draft context: ...]`) so search and extraction never lose the sentence subject.
 */
export function checkBlockText(claim: ReviewClaim, draftScopeText?: string): string {
  const quote = checkWording(claim);
  if (!draftScopeText || !claim.span) return quote;
  const sentence = sentenceAroundDraft(draftScopeText, claim.span.scopeStart, claim.span.scopeEnd);
  if (sentence.length <= quote.length + 12) return quote;
  // Preserve surrounding sentence context when the quote is a fragment inside the sentence OR
  // when a fragmented percentage-point/relative/causal claim needs its sentence context.
  const needsContext =
    sentence.includes(quote) ||
    /\b(percentage[- ]?points?|percent|%|reduction|increase|decrease|proves?|responsible|therefore)\b/i.test(
      quote,
    );
  if (!needsContext) return quote;
  const room = MAX_INPUT_TEXT_LENGTH - quote.length - 20;
  if (sentence.length > room) return quote;
  return `${quote} [Draft context: ${sentence}]`;
}

/**
 * Groups selected, not-yet-checked claims into checks of at most `claimsPerCheck` claims whose
 * joined wording fits the investigation input limit. Order follows the draft.
 */
export function planChecks(
  claims: ReviewClaim[],
  selected: Set<string>,
  alreadyChecked: Set<string>,
  limits: ReviewLimits,
  draftScopeText?: string,
): ReviewClaim[][] {
  const pending = claims.filter(
    (c) => selected.has(c.id) && c.selectable && c.span && !alreadyChecked.has(c.id),
  );
  const out: ReviewClaim[][] = [];
  let current: ReviewClaim[] = [];
  let length = 0;
  for (const c of pending) {
    const w = checkBlockText(c, draftScopeText).length;
    const joined = length + (current.length > 0 ? 2 : 0) + w;
    if (
      current.length >= limits.claimsPerCheck ||
      (current.length > 0 && joined > MAX_INPUT_TEXT_LENGTH)
    ) {
      out.push(current);
      current = [];
      length = 0;
    }
    length += (current.length > 0 ? 2 : 0) + w;
    current.push(c);
  }
  if (current.length > 0) out.push(current);
  return out;
}

/** The document a check investigates: one paragraph block per claim, mapped back by block id. */
export async function checkDocument(
  claims: ReviewClaim[],
  draftScopeText?: string,
): Promise<{
  document: NormalizedDocument;
  scope: InvestigationScope;
  blockClaims: Record<string, string>;
} | null> {
  const text = claims.map((c) => checkBlockText(c, draftScopeText)).join('\n\n');
  const document = await textToDocument(text, crypto.randomUUID());
  if (document.blocks.length !== claims.length) return null;
  const scope = buildInvestigationScope(
    document,
    { blockIds: document.blocks.map((b) => b.id) },
    MAX_INPUT_TEXT_LENGTH,
  );
  const blockClaims: Record<string, string> = {};
  document.blocks.forEach((b, i) => {
    blockClaims[b.id] = claims[i]!.id;
  });
  return { document, scope, blockClaims };
}

// ---------------------------------------------------------------------------
// Derived review view
// ---------------------------------------------------------------------------

/** Builds the review from the verified triage report, the selection and the linked checks. */
export async function buildReviewView(
  client: IDatabaseClient,
  report: ReviewTriageReport,
  selection: { claimIds: string[]; confirmedAt: string | null } | null,
  links: ReviewCheckRecord[],
  states: Map<string, string>,
): Promise<ReviewView> {
  const selected = new Set(selection?.claimIds ?? []);
  const checks: ReviewCheck[] = [];
  const byClaim = new Map<string, ReviewClaimView>();
  const recommendations: ReviewRecommendation[] = [];
  const claimById = new Map(report.claims.map((c) => [c.id, c]));
  for (const c of report.claims) {
    byClaim.set(c.id, {
      claim: c,
      selected: selected.has(c.id),
      status: selected.has(c.id) ? 'SELECTED' : 'NOT_SELECTED',
      assessments: [],
    });
  }
  const orderedLinks = [...links].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const latestRecInputs = new Map<
    string,
    {
      claim: ReviewClaim;
      assessed: CheckedAssessment[];
      report: InvestigationResponse;
      lens: ReturnType<typeof lensForReport>['lens'];
    }
  >();
  for (const link of orderedLinks) {
    const state = link.job?.state;
    let checkState: ReviewCheck['state'];
    let reportStatus: string | undefined;
    const ids = link.claimIds.filter((id) => claimById.has(id)).slice(0, 3);
    if (state === 'QUEUED' || state === 'RUNNING') {
      checkState = state;
      for (const id of ids) {
        const v = byClaim.get(id)!;
        v.status = state === 'QUEUED' ? 'CHECK_QUEUED' : 'CHECK_RUNNING';
        v.checkInvestigationId = link.childInvestigationId;
        v.assessments = [];
        delete v.note;
        latestRecInputs.delete(id);
      }
    } else {
      const loaded = link.reportStatus
        ? await loadVerifiedReport(client, link.childInvestigationId)
        : null;
      if (!loaded || loaded.kind !== 'OK') {
        checkState = 'INCOMPLETE';
        for (const id of ids) {
          const v = byClaim.get(id)!;
          v.status = 'CHECK_INCOMPLETE';
          v.checkInvestigationId = link.childInvestigationId;
          v.assessments = [];
          v.note = 'The check did not finish with a verified report.';
          latestRecInputs.delete(id);
        }
      } else {
        const r = loaded.response;
        reportStatus = r.status;
        const incomplete =
          r.status === 'EVALUATION_INCOMPLETE' ||
          r.status === 'PARTIAL_FAILURE' ||
          r.status === 'FAILED';
        checkState = incomplete ? 'INCOMPLETE' : 'FINISHED';
        const lens = lensForReport(r).lens;
        for (const id of ids) {
          const v = byClaim.get(id)!;
          v.checkInvestigationId = link.childInvestigationId;
          const assessed = assessmentsFor(id, link.childInvestigationId, link.blockClaims, r, lens);
          v.assessments = assessed;
          if (assessed.length === 0) {
            v.status = 'CHECK_INCOMPLETE';
            v.note = 'The check produced no assessment located in this claim’s wording.';
            latestRecInputs.delete(id);
          } else {
            v.status = incomplete ? 'CHECK_INCOMPLETE' : 'CHECKED';
            if (incomplete) {
              v.note = 'The check was technically incomplete; its assessment may change.';
            } else {
              delete v.note;
            }
            latestRecInputs.set(id, { claim: v.claim, assessed, report: r, lens });
          }
        }
      }
    }
    checks.push({
      investigationId: link.childInvestigationId,
      claimIds: ids.length > 0 ? ids : link.claimIds.slice(0, 1),
      state: checkState,
      ...(reportStatus ? { reportStatus: reportStatus.slice(0, 40) } : {}),
      createdAt: link.createdAt,
    });
  }
  for (const item of latestRecInputs.values()) {
    recommendations.push(
      ...recommendationsFor(item.claim, item.assessed, item.report, item.lens, states),
    );
  }
  const order: Record<string, number> = {
    CORRECT_CONTRADICTED_ASSERTION: 0,
    CLARIFY_NUMERICAL_SCOPE: 1,
    ADD_QUALIFICATION_OR_CONTEXT: 2,
    INVESTIGATE_UNRESOLVED_ASSERTION: 3,
    RECONSIDER_UNSUPPORTED_CLAIM: 4,
    ADD_SUPPORTING_EVIDENCE: 5,
  };
  const position = new Map(report.claims.map((c, i) => [c.id, i]));
  recommendations.sort(
    (a, b) =>
      order[a.kind]! - order[b.kind]! ||
      (position.get(a.claimId) ?? 0) - (position.get(b.claimId) ?? 0),
  );
  const views = [...byClaim.values()];
  const count = (s: ReviewClaimStatus[]) => views.filter((v) => s.includes(v.status)).length;
  const counts = {
    extracted: report.coverage.claimsExtracted,
    listed: report.claims.length,
    selected: views.filter((v) => v.selected).length,
    checked: count(['CHECKED']),
    checkIncomplete: count(['CHECK_INCOMPLETE']),
    awaitingCheck: count(['SELECTED', 'CHECK_QUEUED', 'CHECK_RUNNING']),
    notSelected: count(['NOT_SELECTED']),
    unlocated: report.coverage.claimsUnlocated,
  };
  const pendingRecs = recommendations.filter((r) => r.state === 'PENDING').length;
  const allSelectedCheckedCleanly =
    counts.selected > 0 &&
    counts.checked === counts.selected &&
    counts.checkIncomplete === 0 &&
    counts.awaitingCheck === 0;
  const checklist = [
    { item: 'Claim selection confirmed and checks queued', done: Boolean(selection?.confirmedAt) },
    {
      item: 'Every selected claim has a finished check',
      done: allSelectedCheckedCleanly,
    },
    {
      item: 'Every recommendation accepted or dismissed',
      done: allSelectedCheckedCleanly && pendingRecs === 0,
    },
    {
      item: 'Contradicted assertions addressed',
      done:
        allSelectedCheckedCleanly &&
        recommendations
          .filter((r) => r.kind === 'CORRECT_CONTRADICTED_ASSERTION')
          .every((r) => r.state !== 'PENDING'),
    },
    {
      item: 'Unchecked content reviewed by the editor (not selected, not listed or not located)',
      done: false,
    },
  ];
  const coverageStatement = [
    `${counts.checked} of ${counts.listed} listed claim(s) were checked`,
    `(${counts.selected} selected, ${counts.notSelected} not selected, ${counts.checkIncomplete} with an incomplete check, ${counts.awaitingCheck} awaiting a check).`,
    report.coverage.claimsOmittedByLimit > 0
      ? `${report.coverage.claimsOmittedByLimit} further extracted claim(s) were beyond the listing limit.`
      : '',
    report.coverage.complete
      ? ''
      : 'Triage did not cover the whole selected draft; see its limitations.',
    'Content that is not a checked claim was not verified. Checked claims passing does not make the draft accurate or ready to publish.',
  ]
    .filter(Boolean)
    .join(' ');
  return { claims: views, checks, recommendations, counts, checklist, coverageStatement };
}

export function checksNeeded(selectedCount: number, limits: ReviewLimits): number {
  return reviewCheckCount(selectedCount, limits);
}
