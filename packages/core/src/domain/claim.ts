import { z } from 'zod';
import { ConfidenceAssessmentSchema } from './confidence';
import { ContentOriginSchema } from './provenance';

/**
 * Factual accuracy assessment (evaluating atomic assertions against reality).
 */
export const FactualStatusSchema = z.enum([
  'FACTUALLY_ACCURATE',
  'FACTUALLY_INACCURATE',
  'PARTIALLY_ACCURATE',
  'UNVERIFIABLE',
]);

export type FactualStatus = z.infer<typeof FactualStatusSchema>;

/**
 * Framing assessment (evaluating whether presentation distorts meaning through omission or emphasis).
 * Critical principle: A statement can be factually accurate while misleadingly framed.
 */
export const FramingStatusSchema = z.enum([
  'ACCURATELY_FRAMED',
  'MISLEADING_OMISSION',
  'DECONTEXTUALIZED',
  'EXAGGERATED_MAGNITUDE',
  'DISTORTED_DENOMINATOR',
  'UNDETERMINED',
]);

export type FramingStatus = z.infer<typeof FramingStatusSchema>;

/**
 * Byte/character span offset within a source document.
 * Enforces startOffset < endOffset.
 */
export const TextSpanOffsetSchema = z
  .object({
    startOffset: z.number().int().nonnegative(),
    endOffset: z.number().int().positive(),
  })
  .refine((span) => span.startOffset < span.endOffset, {
    message: 'startOffset must be strictly less than endOffset',
  });

export type TextSpanOffset = z.infer<typeof TextSpanOffsetSchema>;

/**
 * Why a claim could not receive a definitive factual conclusion. Reasons belong to the claim
 * they explain and must never be promoted to investigation-level statements.
 */
export const ClaimUncertaintyCodeSchema = z.enum([
  'INSUFFICIENT_EVIDENCE',
  'CONFLICTING_EVIDENCE',
  'UNCORROBORATED_SECONDARY_SOURCE',
  /** A bounded search for a second qualifying source ran and found none. */
  'CORROBORATION_NOT_FOUND',
  /** The search for a second qualifying source was not run (budget, time or cancellation). */
  'CORROBORATION_SEARCH_NOT_RUN',
  'INELIGIBLE_SOURCES_ONLY',
  'EVIDENCE_NOT_EVALUATED_BUDGET',
  'EVIDENCE_NOT_EVALUATED_DEADLINE',
  'EVIDENCE_NOT_EVALUATED_PROVIDER',
  'EVIDENCE_TANGENTIAL',
  'AMBIGUOUS_CLAIM',
  'TEMPORAL_UNCERTAINTY',
  /**
   * The claim's wording comes from submitted-document text recognized with low OCR confidence
   * that the user did not correct. Evidence was evaluated against the recognized wording, which
   * may differ from the original, so no definitive conclusion is drawn.
   */
  'INPUT_EXTRACTION_UNCERTAIN',
]);
export type ClaimUncertaintyCode = z.infer<typeof ClaimUncertaintyCodeSchema>;

export const ClaimUncertaintyReasonSchema = z.object({
  code: ClaimUncertaintyCodeSchema,
  message: z.string().min(1),
});
export type ClaimUncertaintyReason = z.infer<typeof ClaimUncertaintyReasonSchema>;

/**
 * Atomic claim extracted from an input document.
 * Separates factual truth value from contextual framing status.
 */
export const AtomicClaimSchema = z.object({
  id: z.string().uuid(),
  documentId: z.string().uuid().optional(),
  inputId: z.string().uuid().optional(),
  claimText: z.string().min(1),
  span: TextSpanOffsetSchema.optional(),
  factualStatus: FactualStatusSchema.default('UNVERIFIABLE').optional(),
  framingStatus: FramingStatusSchema.default('UNDETERMINED').optional(),
  confidence: ConfidenceAssessmentSchema.optional(),
  origin: ContentOriginSchema.default('MODEL_GENERATED').optional(),
  extractedAt: z.string().datetime().optional(),
  contextNotes: z.string().optional(),
  uncertaintyReasons: z.array(ClaimUncertaintyReasonSchema).optional(),
});

export type AtomicClaim = z.infer<typeof AtomicClaimSchema>;

/**
 * Semantic relationships between extracted claims.
 */
export const ClaimRelationshipTypeSchema = z.enum([
  'SUPPORTS',
  'CONTRADICTS',
  'QUALIFIES',
  'REFINES',
  'CHRONOLOGICALLY_SUPERSEDES',
]);

export type ClaimRelationshipType = z.infer<typeof ClaimRelationshipTypeSchema>;

/**
 * Directed edge representing a claim-to-claim relationship.
 * Enforces that a claim cannot relate to itself.
 */
export const ClaimRelationshipSchema = z
  .object({
    id: z.string().uuid(),
    sourceClaimId: z.string().uuid(),
    targetClaimId: z.string().uuid(),
    type: ClaimRelationshipTypeSchema,
    rationale: z.string().min(1),
    origin: ContentOriginSchema.default('MODEL_GENERATED').optional(),
  })
  .refine((rel) => rel.sourceClaimId !== rel.targetClaimId, {
    message:
      'Claim relationship cannot be self-referencing (sourceClaimId must differ from targetClaimId)',
  });

export type ClaimRelationship = z.infer<typeof ClaimRelationshipSchema>;
