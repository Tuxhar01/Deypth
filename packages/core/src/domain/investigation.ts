import { z } from 'zod';
import { AtomicClaimSchema } from './claim';
import { ContentOriginSchema } from './provenance';

export const InputTypeSchema = z.enum(['text', 'url', 'screenshot']);
export type InputType = z.infer<typeof InputTypeSchema>;

/**
 * Raw input submitted for investigation.
 */
export const InvestigationInputSchema = z.object({
  id: z.string().uuid(),
  type: InputTypeSchema,
  rawContent: z.string().min(1),
  sourceUrl: z.string().url().optional(),
  origin: ContentOriginSchema.default('USER_INPUT'),
  receivedAt: z.string().datetime(),
});

export type InvestigationInput = z.infer<typeof InvestigationInputSchema>;

// Alias for Step 1 compatibility
export const ExtractedClaimSchema = AtomicClaimSchema;
export type ExtractedClaim = z.infer<typeof ExtractedClaimSchema>;

// Re-export all sub-domain schemas and types for centralized convenience
export * from './provenance';
export * from './confidence';
export * from './document';
export * from './claim';
export * from './source';
export * from './comparison';
export * from './verification';
export * from './report';
export * from './pipeline-run';
export * from './context-gap';
