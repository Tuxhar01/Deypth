import { z } from 'zod';
import { EvidenceSpanSchema, type EvidenceSpan } from './verification';

/**
 * Deterministic outcome of verifying framing and omitted context claims.
 * Differentiates verified findings from unverified LLM hallucinations or tampering.
 */
export const FramingVerificationOutcomeSchema = z.enum([
  'VERIFIED_MATERIAL_OMISSION',
  'UNVERIFIED_NONEXISTENT_QUOTE',
  'UNVERIFIED_SPAN_HASH_MISMATCH',
  'UNVERIFIED_SPAN_OFFSET_MISMATCH',
  'UNVERIFIED_SOURCE_MISMATCH',
  'UNVERIFIED_INSUFFICIENT_EVIDENCE',
  'ACCURATELY_FRAMED',
  'NO_OMISSION_PROPOSED',
  'UNDETERMINED',
]);

export type FramingVerificationOutcome = z.infer<typeof FramingVerificationOutcomeSchema>;

/**
 * Proposed framing category from the comparison agent.
 * Captures both high-level framing assessments and specific contextual gap modes.
 */
export const ProposedFramingCategorySchema = z.enum([
  'ACCURATELY_FRAMED',
  'MISLEADING_OMISSION',
  'DECONTEXTUALIZED',
  'EXAGGERATED_MAGNITUDE',
  'DISTORTED_DENOMINATOR',
  'OMITTED_TIME_PERIODS',
  'CHANGED_DENOMINATORS',
  'SELECTIVE_CROPPING',
  'MISSING_SURROUNDING_TEXT',
  'UNDETERMINED',
]);

export type ProposedFramingCategory = z.infer<typeof ProposedFramingCategorySchema>;

/**
 * Strongly-typed, validated metadata describing framing analysis for a claim-source comparison.
 * Strictly separates model-proposed framing hypotheses from deterministically verified evidence.
 */
export const ComparisonFramingMetadataSchema = z.object({
  proposedFraming: ProposedFramingCategorySchema,
  hasMaterialOmission: z.boolean(),
  omissionExplanation: z.string().optional(),
  sourceId: z.string().uuid(),
  omittedQuotation: z.string().optional(),
  verifiedSpanId: z.string().uuid().optional(),
  verifiedSpan: EvidenceSpanSchema.optional(),
  verificationOutcome: FramingVerificationOutcomeSchema,
  isVerified: z.boolean().default(false),
});

export type ComparisonFramingMetadata = z.infer<typeof ComparisonFramingMetadataSchema>;

/**
 * Minimal interface to extract framing metadata backward-compatibly
 * from legacy ClaimSourceComparison instances that stored markers in divergenceNotes.
 */
export interface LegacyFramingSource {
  sourceId: string;
  divergenceNotes: string;
  omittedOriginalSpans?: EvidenceSpan[];
  framingMetadata?: ComparisonFramingMetadata;
}

/**
 * Extracts framing metadata with backward compatibility.
 * If typed framingMetadata is present, returns it directly as the single source of truth.
 * If absent, inspects legacy divergenceNotes markers. If no markers exist, returns undefined.
 */
export function extractFramingMetadata(
  comparison: LegacyFramingSource,
): ComparisonFramingMetadata | undefined {
  if (comparison.framingMetadata) {
    return comparison.framingMetadata;
  }

  const notes = comparison.divergenceNotes || '';
  const omitted = comparison.omittedOriginalSpans ?? [];

  const hasLegacyFramingMarker =
    notes.includes('[FRAMING:') || notes.includes('[MATERIAL_OMISSION:');

  if (!hasLegacyFramingMarker && omitted.length === 0) {
    // Missing framing metadata: do not invent framing
    return undefined;
  }

  const materialMatch = notes.match(/\[MATERIAL_OMISSION:\s*([^\]]+)\]/);
  const isMisleading =
    notes.includes('[FRAMING:MISLEADING_OMISSION]') ||
    materialMatch !== null ||
    notes.includes('[FRAMING:OMITTED_TIME_PERIODS]') ||
    notes.includes('[FRAMING:CHANGED_DENOMINATORS]') ||
    notes.includes('[FRAMING:DISTORTED_DENOMINATOR]') ||
    notes.includes('[FRAMING:SELECTIVE_CROPPING]') ||
    notes.includes('[FRAMING:DECONTEXTUALIZED]') ||
    notes.includes('[FRAMING:MISSING_SURROUNDING_TEXT]');

  const isAccurate = notes.includes('[FRAMING:ACCURATELY_FRAMED]') && !isMisleading;

  let proposedFraming: ProposedFramingCategory = 'UNDETERMINED';
  if (notes.includes('[FRAMING:ACCURATELY_FRAMED]')) {
    proposedFraming = 'ACCURATELY_FRAMED';
  } else if (notes.includes('[FRAMING:OMITTED_TIME_PERIODS]')) {
    proposedFraming = 'OMITTED_TIME_PERIODS';
  } else if (
    notes.includes('[FRAMING:CHANGED_DENOMINATORS]') ||
    notes.includes('[FRAMING:DISTORTED_DENOMINATOR]')
  ) {
    proposedFraming = 'CHANGED_DENOMINATORS';
  } else if (notes.includes('[FRAMING:SELECTIVE_CROPPING]')) {
    proposedFraming = 'SELECTIVE_CROPPING';
  } else if (
    notes.includes('[FRAMING:DECONTEXTUALIZED]') ||
    notes.includes('[FRAMING:MISSING_SURROUNDING_TEXT]')
  ) {
    proposedFraming = 'MISSING_SURROUNDING_TEXT';
  } else if (isMisleading) {
    proposedFraming = 'MISLEADING_OMISSION';
  }

  const hasMaterialOmission = isMisleading;
  const omissionExplanation = materialMatch ? materialMatch[1]!.trim() : undefined;
  const firstOmittedSpan = omitted.length > 0 ? omitted[0] : undefined;

  let verificationOutcome: FramingVerificationOutcome = 'UNDETERMINED';
  let isVerified = false;

  if (hasMaterialOmission) {
    if (firstOmittedSpan) {
      verificationOutcome = 'VERIFIED_MATERIAL_OMISSION';
      isVerified = true;
    } else {
      verificationOutcome = 'UNVERIFIED_NONEXISTENT_QUOTE';
      isVerified = false;
    }
  } else if (isAccurate) {
    verificationOutcome = 'ACCURATELY_FRAMED';
    isVerified = false;
  }

  return {
    proposedFraming,
    hasMaterialOmission,
    omissionExplanation,
    sourceId: comparison.sourceId,
    omittedQuotation: firstOmittedSpan?.exactText,
    verifiedSpanId: firstOmittedSpan?.id,
    verifiedSpan: firstOmittedSpan,
    verificationOutcome,
    isVerified,
  };
}
