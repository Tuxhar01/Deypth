import { z } from 'zod';
import { ComparisonFramingMetadataSchema } from './framing';
import { ContentOriginSchema } from './provenance';
import { EvidenceSpanSchema } from './verification';

export const ComparisonStatusSchema = z.enum([
  'VERIFIED',
  'UNVERIFIABLE',
  'INSUFFICIENT_EVIDENCE',
  'REJECTED',
]);
export type ComparisonStatus = z.infer<typeof ComparisonStatusSchema>;

export const SemanticStanceSchema = z.enum(['SUPPORTS', 'CONTRADICTS', 'INSUFFICIENT']);
export type SemanticStance = z.infer<typeof SemanticStanceSchema>;

/**
 * Detailed comparison between an extracted claim and an evidence source document.
 */
export const ClaimSourceComparisonSchema = z.object({
  id: z.string().uuid(),
  claimId: z.string().uuid(),
  sourceId: z.string().uuid(),
  matchedSpans: z.array(EvidenceSpanSchema),
  omittedOriginalSpans: z.array(EvidenceSpanSchema),
  divergenceNotes: z.string().min(1),
  comparisonStatus: ComparisonStatusSchema.default('VERIFIED').optional(),
  semanticStance: SemanticStanceSchema.default('INSUFFICIENT').optional(),
  isEnforced: z.boolean().default(false).optional(),
  enforcementReason: z.string().optional(),
  framingMetadata: ComparisonFramingMetadataSchema.optional(),
  origin: ContentOriginSchema.default('MODEL_GENERATED').optional(),
  /** The stance the model proposed, before deterministic gating (model-inferred). Phase 8. */
  proposedStance: SemanticStanceSchema.optional(),
  /** Reasons the deterministic gate recorded when it withheld or adjusted the stance. Phase 8. */
  stanceGateReasons: z.array(z.string().max(500)).max(20).optional(),
});

export type ClaimSourceComparison = z.infer<typeof ClaimSourceComparisonSchema>;

/**
 * Chronological timeline event reconstructed during investigation.
 * Useful for exposing omitted historical periods or anachronistic framing.
 */
export const TimelineEventSchema = z.object({
  id: z.string().uuid(),
  eventDate: z.string().min(1), // ISO date, datetime, or normalized interval (e.g., '2024-Q2')
  isDateEstimated: z.boolean().default(false).optional(),
  eventDescription: z.string().min(1),
  relatedClaimIds: z.array(z.string().uuid()).default([]).optional(),
  evidenceSpanIds: z.array(z.string().uuid()).default([]).optional(),
  chronologicalOrderIndex: z.number().int().nonnegative(),
});

export type TimelineEvent = z.infer<typeof TimelineEventSchema>;
