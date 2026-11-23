import { z } from 'zod';
import { ContextGapCategorySchema } from './context-gap';

export const InputTypeSchema = z.enum(['text', 'url', 'screenshot']);
export type InputType = z.infer<typeof InputTypeSchema>;

export const InvestigationInputSchema = z.object({
  id: z.string().uuid(),
  type: InputTypeSchema,
  rawContent: z.string().min(1),
  sourceUrl: z.string().url().optional(),
  receivedAt: z.string().datetime(),
});
export type InvestigationInput = z.infer<typeof InvestigationInputSchema>;

export const ExtractedClaimSchema = z.object({
  id: z.string().uuid(),
  inputId: z.string().uuid(),
  claimText: z.string().min(1),
  extractedOffsets: z
    .object({
      start: z.number().int().nonnegative(),
      end: z.number().int().positive(),
    })
    .optional(),
  contextNotes: z.string().optional(),
});
export type ExtractedClaim = z.infer<typeof ExtractedClaimSchema>;

export const ClaimRelationshipTypeSchema = z.enum([
  'SUPPORTS',
  'CONTRADICTS',
  'QUALIFIES',
  'REFINES',
  'CHRONOLOGICALLY_SUPERSEDES',
]);
export type ClaimRelationshipType = z.infer<typeof ClaimRelationshipTypeSchema>;

export const ClaimRelationshipSchema = z.object({
  id: z.string().uuid(),
  sourceClaimId: z.string().uuid(),
  targetClaimId: z.string().uuid(),
  type: ClaimRelationshipTypeSchema,
  rationale: z.string(),
});
export type ClaimRelationship = z.infer<typeof ClaimRelationshipSchema>;

export const SourceTrustTierSchema = z.enum([
  'PRIMARY_OFFICIAL',
  'PEER_REVIEWED_ACADEMIC',
  'REPUTABLE_NEWS_AGENCY',
  'SECONDARY_REPORTING',
  'SELF_PUBLISHED_OR_SOCIAL',
  'UNKNOWN_UNVERIFIED',
]);
export type SourceTrustTier = z.infer<typeof SourceTrustTierSchema>;

export const EvidenceSourceSchema = z.object({
  id: z.string().uuid(),
  url: z.string().url(),
  title: z.string(),
  publishedAt: z.string().datetime().optional(),
  retrievedAt: z.string().datetime(),
  snapshotHashSha256: z.string().regex(/^[a-f0-9]{64}$/i),
  lineageChain: z.array(z.string()).default([]),
  trustTier: SourceTrustTierSchema,
});
export type EvidenceSource = z.infer<typeof EvidenceSourceSchema>;

export const EvidenceSpanSchema = z.object({
  id: z.string().uuid(),
  sourceId: z.string().uuid(),
  exactText: z.string().min(1),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
  spanHashSha256: z.string().regex(/^[a-f0-9]{64}$/i),
});
export type EvidenceSpan = z.infer<typeof EvidenceSpanSchema>;

export const MissingContextGapSchema = z.object({
  id: z.string().uuid(),
  claimId: z.string().uuid(),
  category: ContextGapCategorySchema,
  gapDescription: z.string().min(1),
  omittedEvidenceSpanId: z.string().uuid().optional(),
  missingOriginalContext: z.string(),
  circulatingMisleadingContext: z.string(),
  severity: z.enum(['CRITICAL', 'HIGH', 'MODERATE', 'LOW']),
});
export type MissingContextGap = z.infer<typeof MissingContextGapSchema>;

export const VerificationStatusSchema = z.enum([
  'EXACT_MATCH_VERIFIED',
  'OFFSET_MISMATCH',
  'HASH_MISMATCH',
  'SOURCE_UNREACHABLE',
  'UNVERIFIED',
]);
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

export const DeterministicVerificationRecordSchema = z.object({
  id: z.string().uuid(),
  spanId: z.string().uuid(),
  status: VerificationStatusSchema,
  calculatedHashSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
  expectedHashSha256: z.string().regex(/^[a-f0-9]{64}$/i),
  verifiedAt: z.string().datetime(),
  auditLog: z.string(),
});
export type DeterministicVerificationRecord = z.infer<typeof DeterministicVerificationRecordSchema>;

export const InvestigationReportSchema = z.object({
  id: z.string().uuid(),
  inputId: z.string().uuid(),
  generatedAt: z.string().datetime(),
  executiveSummary: z.string(),
  claims: z.array(ExtractedClaimSchema),
  relationships: z.array(ClaimRelationshipSchema),
  sources: z.array(EvidenceSourceSchema),
  evidenceSpans: z.array(EvidenceSpanSchema),
  contextGaps: z.array(MissingContextGapSchema),
  verifications: z.array(DeterministicVerificationRecordSchema),
  hasSufficientEvidence: z.boolean(),
  uncertaintyNotes: z.string().optional(),
});
export type InvestigationReport = z.infer<typeof InvestigationReportSchema>;
