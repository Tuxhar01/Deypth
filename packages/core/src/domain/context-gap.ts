import { z } from 'zod';
import { ConfidenceAssessmentSchema } from './confidence';
import { ContentOriginSchema } from './provenance';

/**
 * The five signature context-gap categories recognized by Ghostwriter v2.
 * Ghostwriter reconstructs what was lost between original evidence
 * and circulating content.
 */
export const ContextGapCategorySchema = z.enum([
  'MISSING_QUALIFIERS',
  'OMITTED_TIME_PERIODS',
  'CHANGED_DENOMINATORS',
  'SELECTIVE_CROPPING',
  'MISSING_SURROUNDING_TEXT',
]);

export type ContextGapCategory = z.infer<typeof ContextGapCategorySchema>;

/**
 * Human-readable descriptions for each context-gap category.
 */
export const CONTEXT_GAP_DESCRIPTIONS: Record<ContextGapCategory, string> = {
  MISSING_QUALIFIERS:
    'Omits crucial conditional clauses, sample restrictions, margins of error, or scope limitations.',
  OMITTED_TIME_PERIODS:
    'Omits historical duration, specific baseline intervals, or presents outdated figures as current.',
  CHANGED_DENOMINATORS:
    'Alters the reference base, population scale, absolute vs. percentage counts, or currency adjustments.',
  SELECTIVE_CROPPING:
    'Truncates visual, tabular, or diagrammatic information to remove contradictory or clarifying data.',
  MISSING_SURROUNDING_TEXT:
    'Quotes a statement out of context by truncating immediate conversational or textual antecedents/consequents.',
};

/**
 * Structural missing context gap identified during cross-examination of
 * circulating claims against original evidence.
 */
export const MissingContextGapSchema = z.object({
  id: z.string().uuid(),
  claimId: z.string().uuid(),
  comparisonId: z.string().uuid().optional(),
  category: ContextGapCategorySchema,
  gapDescription: z.string().min(1),
  presentedContext: z.string().optional(),
  originalSourceContext: z.string().optional(),
  // Compatibility fields with Step 1
  missingOriginalContext: z.string().optional(),
  circulatingMisleadingContext: z.string().optional(),
  presentedSpanRef: z.string().uuid().optional(),
  originalEvidenceSpanId: z.string().uuid().optional(),
  omittedEvidenceSpanId: z.string().uuid().optional(),
  severity: z.enum(['CRITICAL', 'HIGH', 'MODERATE', 'LOW']),
  confidence: ConfidenceAssessmentSchema.optional(),
  isVerified: z.boolean().default(false).optional(),
  enforcementReason: z.string().optional(),
  origin: ContentOriginSchema.default('MODEL_GENERATED').optional(),
});

export type MissingContextGap = z.infer<typeof MissingContextGapSchema>;
