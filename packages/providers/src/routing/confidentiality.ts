import { z } from 'zod';

/**
 * Verified data-handling facts for one external service (model endpoint or search vendor).
 * Every field defaults to the unsafe reading. A route is confidential-eligible only if all of the
 * facts below are verified, because zero retention alone does not rule out training use or human
 * review, and a policy that is true for a paid account may not be true for the account in use.
 */
export const ConfidentialityMetadataSchema = z.object({
  retention: z.enum(['NONE', 'LIMITED_OPERATIONAL', 'RETAINED', 'UNKNOWN']).default('UNKNOWN'),
  training: z.enum(['NEVER', 'POSSIBLE', 'UNKNOWN']).default('UNKNOWN'),
  humanReview: z.enum(['NEVER', 'POSSIBLE', 'UNKNOWN']).default('UNKNOWN'),
  /** True only when the account in use has the controls that make the policy apply (for example ZDR enabled). */
  accountControlsVerified: z.boolean().default(false),
  /** Date the facts were verified against current provider documentation (ISO date). */
  verifiedOn: z.string().optional(),
});
export type ConfidentialityMetadata = z.infer<typeof ConfidentialityMetadataSchema>;

/** The unsafe default. Nothing is assumed. */
export const UNKNOWN_CONFIDENTIALITY: ConfidentialityMetadata = {
  retention: 'UNKNOWN',
  training: 'UNKNOWN',
  humanReview: 'UNKNOWN',
  accountControlsVerified: false,
};

/** Unpaid Gemini: submitted content may be used to improve products and reviewed by humans. */
export const GEMINI_UNPAID_CONFIDENTIALITY: ConfidentialityMetadata = {
  retention: 'RETAINED',
  training: 'POSSIBLE',
  humanReview: 'POSSIBLE',
  accountControlsVerified: false,
};

/**
 * Whether a route may receive confidential content. Unknown policy fails closed. `limited
 * operational` retention (for example abuse logs) is not accepted: the requirement is none.
 */
export function isConfidentialRouteEligible(
  meta: ConfidentialityMetadata | undefined,
  confidentialRoutingEnabled: boolean,
): boolean {
  if (!confidentialRoutingEnabled || !meta) return false;
  return (
    meta.retention === 'NONE' &&
    meta.training === 'NEVER' &&
    meta.humanReview === 'NEVER' &&
    meta.accountControlsVerified === true &&
    typeof meta.verifiedOn === 'string' &&
    meta.verifiedOn.length > 0
  );
}

/**
 * Global switch. Confidential routing is not advertised or enabled until it has been validated
 * end to end (model, search, embeddings, caches, logs and storage). Defaults to off.
 */
export function isConfidentialRoutingEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env['CONFIDENTIAL_ROUTING_ENABLED'] === 'true';
}
