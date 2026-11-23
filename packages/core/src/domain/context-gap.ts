import { z } from 'zod';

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
