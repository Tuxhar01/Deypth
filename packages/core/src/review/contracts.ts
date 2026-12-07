import { z } from 'zod';

/**
 * Phase 10 Editorial Review contracts (`review/1`).
 *
 * A review triages a draft into claims, lets the author select which to check, checks them
 * through ordinary linked investigations and derives evidence-linked editorial recommendations.
 * It never rewrites the draft, never infers intent, never scores the draft and never says a
 * draft is accurate or ready to publish: only the selected claims are checked.
 */

export const REVIEW_VERSION = 'review/1' as const;

const Id = z.string().min(1).max(100);
const Uuid = z.string().uuid();
const Sha = z.string().regex(/^[a-f0-9]{64}$/);

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export const ReviewLimitsSchema = z.object({
  /** Selected draft characters. Refused above this, never truncated. */
  maxSelectedChars: z.number().int().min(1000).max(20000),
  /** One extraction request per segment; the existing extraction contract is 5,000 characters. */
  segmentChars: z.number().int().min(1000).max(5000),
  maxClaims: z.number().int().min(1).max(40),
  maxSelectedClaims: z.number().int().min(1).max(12),
  /** Selected claims checked together in one linked investigation. */
  claimsPerCheck: z.number().int().min(1).max(3),
});
export type ReviewLimits = z.infer<typeof ReviewLimitsSchema>;

export const DEFAULT_REVIEW_LIMITS: ReviewLimits = {
  maxSelectedChars: 20000,
  segmentChars: 5000,
  maxClaims: 40,
  maxSelectedClaims: 12,
  claimsPerCheck: 3,
};

/** Segments a draft of the maximum size can need: one extraction request each. */
export function reviewMaxSegments(limits: ReviewLimits): number {
  return Math.ceil(limits.maxSelectedChars / limits.segmentChars);
}

/** Triage dispatch reservation: one extraction per segment plus one retry of margin. */
export function reviewTriageReservation(limits: ReviewLimits): number {
  return reviewMaxSegments(limits) + 1;
}

/** Linked investigations needed to check `selected` claims. */
export function reviewCheckCount(selected: number, limits: ReviewLimits): number {
  return Math.ceil(Math.min(selected, limits.maxSelectedClaims) / limits.claimsPerCheck);
}

// ---------------------------------------------------------------------------
// Triage report (immutable, digest-protected)
// ---------------------------------------------------------------------------

export const ReviewSegmentSchema = z.object({
  index: z.number().int().nonnegative(),
  scopeStart: z.number().int().nonnegative(),
  scopeEnd: z.number().int().nonnegative(),
  blockIds: z.array(z.string().max(64)).max(400),
  extraction: z.enum(['COMPLETE', 'FAILED', 'NOT_RUN']),
  failureCategory: z.string().max(60).optional(),
  claimsExtracted: z.number().int().nonnegative(),
});
export type ReviewSegment = z.infer<typeof ReviewSegmentSchema>;

export const ReviewSpanSchema = z.object({
  scopeStart: z.number().int().nonnegative(),
  scopeEnd: z.number().int().nonnegative(),
  quote: z.string().min(1).max(2000),
  quoteSha256: Sha,
});
export type ReviewSpan = z.infer<typeof ReviewSpanSchema>;

export const PriorityReasonSchema = z.enum([
  'STATISTIC',
  'CAUSAL_CLAIM',
  'COMPARATIVE_OR_SUPERLATIVE',
  'ABSOLUTE_WORDING',
  'NAMED_ENTITY_OR_DATE',
  'ATTRIBUTED_STATEMENT',
  'NOT_A_FACTUAL_ASSERTION',
  'WORDING_NOT_LOCATED',
  'LOW_CONFIDENCE_OCR',
]);
export type PriorityReason = z.infer<typeof PriorityReasonSchema>;

export const ReviewClaimSchema = z.object({
  id: Id,
  segmentIndex: z.number().int().nonnegative(),
  /** Extractor's wording (a reading of the draft, not the draft itself). */
  text: z.string().min(1).max(1000),
  /** The original draft wording, verified verbatim at its UTF-16 offsets. */
  span: ReviewSpanSchema.optional(),
  regions: z
    .array(
      z.object({
        blockId: z.string().max(64),
        page: z.number().int().positive().optional(),
        heading: z.boolean(),
      }),
    )
    .max(10),
  modality: z.string().max(30),
  priority: z.object({
    score: z.number().int().min(0).max(20),
    reasons: z.array(PriorityReasonSchema).max(9),
  }),
  /** Only located claims can be checked: the check uses the original wording. */
  selectable: z.boolean(),
  suggestedForCheck: z.boolean(),
});
export type ReviewClaim = z.infer<typeof ReviewClaimSchema>;

export const ReviewTriageReportSchema = z.object({
  version: z.literal(REVIEW_VERSION),
  reviewId: Uuid,
  status: z.enum(['COMPLETED', 'PARTIAL', 'FAILED']),
  limits: ReviewLimitsSchema,
  draft: z.object({
    kind: z.enum(['TEXT', 'URL', 'PDF', 'IMAGE']),
    title: z.string().max(300).optional(),
    textSha256: Sha,
    scopeSha256: Sha,
    selectedChars: z.number().int().nonnegative(),
    totalChars: z.number().int().nonnegative(),
    excludedBlockCount: z.number().int().nonnegative(),
    artifactVerification: z.string().max(30),
  }),
  segments: z.array(ReviewSegmentSchema).max(20),
  claims: z.array(ReviewClaimSchema).max(40),
  coverage: z.object({
    charactersSelected: z.number().int().nonnegative(),
    charactersNotSelected: z.number().int().nonnegative(),
    segmentsTotal: z.number().int().nonnegative(),
    segmentsExtracted: z.number().int().nonnegative(),
    claimsExtracted: z.number().int().nonnegative(),
    claimsKept: z.number().int().nonnegative(),
    claimsOmittedByLimit: z.number().int().nonnegative(),
    claimsUnlocated: z.number().int().nonnegative(),
    complete: z.boolean(),
    limitations: z.array(z.string().max(400)).max(16),
  }),
  resources: z.object({
    modelRequests: z.number().int().nonnegative(),
    reservedModelRequests: z.number().int().nonnegative(),
    searchRequests: z.literal(0),
    durationMs: z.number().int().nonnegative(),
  }),
  notices: z.array(z.string().max(400)).max(12),
  generatedAt: z.string(),
});
export type ReviewTriageReport = z.infer<typeof ReviewTriageReportSchema>;

// ---------------------------------------------------------------------------
// Derived review (built on read from the triage report, the selection and linked checks)
// ---------------------------------------------------------------------------

export const ReviewClaimStatusSchema = z.enum([
  /** Extracted, not selected: not checked. */
  'NOT_SELECTED',
  /** Selected, not yet sent for checking. */
  'SELECTED',
  'CHECK_QUEUED',
  'CHECK_RUNNING',
  /** A linked investigation finished and produced an assessment of this claim. */
  'CHECKED',
  /** The linked investigation finished but did not assess this claim completely. */
  'CHECK_INCOMPLETE',
]);
export type ReviewClaimStatus = z.infer<typeof ReviewClaimStatusSchema>;

export const RecommendationKindSchema = z.enum([
  'CORRECT_CONTRADICTED_ASSERTION',
  'ADD_QUALIFICATION_OR_CONTEXT',
  'CLARIFY_NUMERICAL_SCOPE',
  'ADD_SUPPORTING_EVIDENCE',
  'INVESTIGATE_UNRESOLVED_ASSERTION',
  'RECONSIDER_UNSUPPORTED_CLAIM',
]);
export type RecommendationKind = z.infer<typeof RecommendationKindSchema>;

export const RecommendationStateSchema = z.enum(['PENDING', 'ACCEPTED', 'DISMISSED']);
export type RecommendationState = z.infer<typeof RecommendationStateSchema>;

export const ReviewEvidenceRefSchema = z.object({
  /** Verified citation id of the linked investigation, or the evidence span id for a Lens passage. */
  evidenceId: Id,
  sourceId: Id,
  sourceUrl: z.string().max(2000),
  sourceTitle: z.string().max(500),
  quotation: z.string().max(2000),
  stance: z.enum(['SUPPORTS', 'CONTRADICTS']).optional(),
  evidenceClass: z.string().max(30).optional(),
});
export type ReviewEvidenceRef = z.infer<typeof ReviewEvidenceRefSchema>;

export const ReviewRecommendationSchema = z.object({
  /** Deterministic: kind, review claim and the evidence it rests on. */
  id: z.string().regex(/^rr-[a-f0-9]{16}$/),
  kind: RecommendationKindSchema,
  claimId: Id,
  /** The original draft passage. */
  passage: ReviewSpanSchema,
  investigationId: Uuid,
  investigationClaimId: Uuid,
  factualStatus: z.string().max(40),
  /** Deterministic editorial instruction. Always present. */
  instruction: z.string().min(1).max(800),
  /**
   * Suggested wording, only from an eligible grounded path (an established Lens clarification).
   * Absent otherwise; the draft is never rewritten.
   */
  suggestedWording: z.string().max(800).optional(),
  suggestionBasis: z.enum(['LENS_ESTABLISHED_CLARIFICATION', 'NONE']),
  evidence: z.array(ReviewEvidenceRefSchema).max(12),
  lensFindingIds: z.array(z.string()).max(10),
  uncertainty: z.array(z.string().max(400)).max(8),
  state: RecommendationStateSchema,
});
export type ReviewRecommendation = z.infer<typeof ReviewRecommendationSchema>;

export const ReviewCheckSchema = z.object({
  investigationId: Uuid,
  claimIds: z.array(Id).min(1).max(3),
  state: z.enum(['QUEUED', 'RUNNING', 'FINISHED', 'INCOMPLETE']),
  reportStatus: z.string().max(40).optional(),
  createdAt: z.string(),
});
export type ReviewCheck = z.infer<typeof ReviewCheckSchema>;
