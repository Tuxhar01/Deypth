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
