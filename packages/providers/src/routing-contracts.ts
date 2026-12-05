import { z } from 'zod';
import type { ProviderFailureCategory } from './failure-classification';
import type { RequestPriority } from './budget-coordinator';

/**
 * Contracts prepared for the Phase 5B provider router.
 *
 * Phase 5A deliberately ships types and validation schemas only. There is no router, no
 * additional runtime provider and no failover here. Activation of any provider for an
 * evidence-bearing task requires a passing qualification record (see `isActivationPermitted`).
 */

/** Capability classes a provider chain is configured for. */
export const LlmTaskClassSchema = z.enum([
  'CLAIM_EXTRACTION',
  'QUERY_GENERATION',
  'COMPARISON',
  'FRAMING',
  'ALIGNMENT',
]);
export type LlmTaskClass = z.infer<typeof LlmTaskClassSchema>;

/** Tasks whose output can influence a verdict or finding. Exact quotation containment is not enough. */
export const EVIDENCE_BEARING_TASKS: ReadonlySet<LlmTaskClass> = new Set([
  'COMPARISON',
  'FRAMING',
  'ALIGNMENT',
]);

/**
 * Verified data-handling posture of a provider endpoint.
 * `UNVERIFIED` is the default and is treated as unsuitable for confidential content.
 */
export const DataPolicySchema = z.enum([
  'ZERO_RETENTION_NO_TRAIN',
  'RETAINED_NO_TRAIN',
  'MAY_TRAIN_OR_REVIEW',
  'UNVERIFIED',
]);
export type DataPolicy = z.infer<typeof DataPolicySchema>;

export const ConfidentialityLevelSchema = z.enum(['PUBLIC_CONTENT', 'CONFIDENTIAL']);
export type ConfidentialityLevel = z.infer<typeof ConfidentialityLevelSchema>;

/**
 * Qualification state of a specific model and prompt version for a task.
 * Free-tier providers must be qualified before activation.
 */
export const QualificationStatusSchema = z.enum([
  'UNQUALIFIED',
  'QUERY_ONLY',
  'COMPARISON_QUALIFIED',
  'FRAMING_QUALIFIED',
]);
export type QualificationStatus = z.infer<typeof QualificationStatusSchema>;

/**
 * Where a provider's quota is accounted. Several models can draw on one account-level quota
 * (for example Cloudflare Workers AI neurons), so per-model limits alone are not sufficient.
 */
export const QuotaScopeSchema = z.object({
  /** Identifier shared by every model that draws on the same quota. */
  accountQuotaKey: z.string().min(1),
  unit: z.enum(['REQUESTS', 'TOKENS', 'NEURONS']),
  perMinute: z.number().int().positive().optional(),
  perDay: z.number().int().positive().optional(),
});
export type QuotaScope = z.infer<typeof QuotaScopeSchema>;

export const ProviderCapabilityProfileSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  promptVersion: z.string().min(1),
  structuredOutput: z.enum(['NATIVE_STRICT', 'JSON_SCHEMA_BEST_EFFORT', 'JSON_OBJECT', 'NONE']),
  contextWindowTokens: z.number().int().positive().optional(),
  quota: QuotaScopeSchema.optional(),
  dataPolicy: DataPolicySchema.default('UNVERIFIED'),
  /** Policies must be verified from the provider's current documentation, with a date. */
  dataPolicyVerifiedOn: z.string().optional(),
  qualification: QualificationStatusSchema.default('UNQUALIFIED'),
});
export type ProviderCapabilityProfile = z.infer<typeof ProviderCapabilityProfileSchema>;

/**
 * Whether a model may serve a task. Confidential content additionally requires a verified
 * zero-retention, no-training policy on every external service involved.
 */
export function isActivationPermitted(
  profile: ProviderCapabilityProfile,
  task: LlmTaskClass,
  confidentiality: ConfidentialityLevel = 'PUBLIC_CONTENT',
): boolean {
  if (confidentiality === 'CONFIDENTIAL') {
    if (profile.dataPolicy !== 'ZERO_RETENTION_NO_TRAIN' || !profile.dataPolicyVerifiedOn) {
      return false;
    }
  }
  switch (task) {
    case 'CLAIM_EXTRACTION':
    case 'QUERY_GENERATION':
      return profile.qualification !== 'UNQUALIFIED';
    case 'COMPARISON':
    case 'ALIGNMENT':
      return (
        profile.qualification === 'COMPARISON_QUALIFIED' ||
        profile.qualification === 'FRAMING_QUALIFIED'
      );
    case 'FRAMING':
      return profile.qualification === 'FRAMING_QUALIFIED';
  }
}

/**
 * Provenance recorded for every model call so mixed-provider investigations can be reported
 * accurately. Contains no prompt, response or user text.
 */
export interface ProviderCallProvenance {
  providerId: string;
  modelId: string;
  promptVersion?: string;
  task?: LlmTaskClass;
  priority: RequestPriority;
}

/** One physical attempt. Free of prompts, responses and error messages by construction. */
export interface ProviderAttemptRecord {
  provenance: ProviderCallProvenance;
  attemptIndex: number;
  durationMs: number;
  outcome: 'SUCCESS' | ProviderFailureCategory;
}
