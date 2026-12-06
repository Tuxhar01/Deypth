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

/**
 * Final framing classification for the overall statement / document.
 */
export const StatementFramingClassificationSchema = z.enum([
  'ACCURATELY_FRAMED',
  'MISLEADING_OMISSION',
  'DECONTEXTUALIZED',
  'EXAGGERATED_MAGNITUDE',
  'DISTORTED_DENOMINATOR',
  'UNDETERMINED',
]);

export type StatementFramingClassification = z.infer<typeof StatementFramingClassificationSchema>;

/**
 * Deterministically verified contextual span citation.
 */
export const NarrativeSegmentSchema = z.object({
  field: z.enum(['explanation', 'missingContext', 'materialImplication']),
  kind: z.enum(['VERIFIED_CONTEXT', 'INTERPRETATION', 'CALCULATION', 'UNVERIFIED']),
  text: z.string().min(1),
  spanIds: z.array(z.string()).default([]),
});
export type NarrativeSegment = z.infer<typeof NarrativeSegmentSchema>;

export const StatementContextualSpanRefSchema = z.object({
  sourceId: z.string().uuid(),
  sourceUrl: z.string().url(),
  spanId: z.string().uuid(),
  exactText: z.string().min(1),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
  isVerified: z.boolean(),
  verificationAuditLog: z.string().optional(),
});

export type StatementContextualSpanRef = z.infer<typeof StatementContextualSpanRefSchema>;

/**
 * Deterministic evidence verification status for statement-level framing.
 */
export const StatementFramingEvidenceOutcomeSchema = z.enum([
  'CRYPTOGRAPHICALLY_VERIFIED',
  'NO_OMISSION_OBSERVED',
  'SEMANTIC_SUPPORT_UNVERIFIED',
  'LOW_CREDIBILITY_SOURCE',
  'CONTRADICTORY_CONTEXTUAL_EVIDENCE',
  'INSUFFICIENT_CONTEXTUAL_COVERAGE',
  'QUOTE_NOT_IN_SNAPSHOT',
  'QUOTE_NOT_IN_EXCERPT',
  'SPAN_HASH_MISMATCH',
  'OFFSET_MISMATCH',
  'SOURCE_UNREACHABLE',
  'INSUFFICIENT_EVIDENCE',
  'UNVERIFIED',
  'PROVIDER_QUOTA_EXCEEDED',
  'INVESTIGATION_TIMEOUT',
  'BUDGET_EXHAUSTED',
  'PROVIDER_UNAVAILABLE',
  'SYNTHESIS_DEFERRED',
  'PREMISE_INACCURATE',
  'PREMISE_DISPUTED',
]);

export type StatementFramingEvidenceOutcome = z.infer<typeof StatementFramingEvidenceOutcomeSchema>;

/**
 * Structured, evidence-grounded document-level framing assessment.
 * Evaluates whether an original statement conveys a materially misleading implication
 * even when its atomic subclaims are individually factually accurate.
 */
export const StatementFramingAssessmentSchema = z.object({
  id: z.string().uuid(),
  statement: z.string().min(1),
  documentId: z.string().uuid().optional(),
  proposedFraming: ProposedFramingCategorySchema,
  materialImplication: z.string().min(1),
  missingContext: z.string().optional(),
  evidenceOutcome: StatementFramingEvidenceOutcomeSchema,
  supportingSourceIds: z.array(z.string().uuid()).default([]),
  contextualSourceIds: z.array(z.string().uuid()).default([]),
  verifiedSpans: z.array(StatementContextualSpanRefSchema).default([]),
  framingClassification: StatementFramingClassificationSchema,
  explanation: z.string().min(1),
  uncertaintyNotes: z.string().optional(),
  isVerified: z.boolean().default(false),
  semanticSupportVerified: z.boolean().default(false).optional(),
  contextualCoverageStatus: z.enum(['ADEQUATE', 'INSUFFICIENT', 'NONE']).default('NONE').optional(),
  contextualConflictDetected: z.boolean().default(false).optional(),
  /**
   * Evidence-linked narrative (Phase 5B final). Each generated sentence is classified as verified
   * context (linked to verified span ids), model interpretation, deterministic calculation or
   * unverified. Unverified sentences are removed from explanation, missingContext and
   * materialImplication and appear only here.
   */
  narrativeSegments: z.array(NarrativeSegmentSchema).optional(),
  /** Number of generated sentences removed because no verified evidence supports them. */
  unsupportedAssertionsRemoved: z.number().int().nonnegative().optional(),
});

export type StatementFramingAssessment = z.infer<typeof StatementFramingAssessmentSchema>;
