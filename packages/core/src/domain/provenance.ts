import { z } from 'zod';

/**
 * Distinguishes the trust tier and provenance origin of data across the pipeline.
 * Ensures untrusted web retrieval or speculative model outputs are never conflated
 * with deterministic verification records or authentic user inputs.
 */
export const ContentOriginSchema = z.enum([
  'USER_INPUT',
  'EXTERNAL_UNTRUSTED',
  'MODEL_GENERATED',
  'DETERMINISTICALLY_VERIFIED',
]);

export type ContentOrigin = z.infer<typeof ContentOriginSchema>;
