import { z } from 'zod';
import {
  FactualStatusSchema,
  FramingStatusSchema,
  SourceTrustTierSchema,
  VerificationStatusSchema,
  StatementFramingEvidenceOutcomeSchema,
  PerClaimComparisonMetricsSchema,
  ClaimUncertaintyReasonSchema,
  TechnicalNoticeSchema,
  CitationVerdictRoleSchema,
  RetrievalCoverageSchema,
  type PerClaimComparisonMetrics,
} from '@ghostwriter/core';

export const MAX_INPUT_TEXT_LENGTH = 5000;
export const MAX_RAW_BODY_BYTES = 32 * 1024; // 32 KB raw request body limit

/**
 * Incoming request schema for POST /api/investigations
 */
export const InvestigationRequestSchema = z.object({
  text: z
    .string({
      required_error: 'Field "text" is required.',
      invalid_type_error: 'Field "text" must be a string.',
    })
    .trim()
    .min(1, 'Field "text" cannot be empty or whitespace-only.')
    .max(
      MAX_INPUT_TEXT_LENGTH,
      `Field "text" exceeds maximum allowed length of ${MAX_INPUT_TEXT_LENGTH.toLocaleString()} characters.`,
    ),
});

export type InvestigationRequest = z.infer<typeof InvestigationRequestSchema>;

export const PerClaimSourceEvaluationStatusSchema = z.enum([
  'EVALUATED',
  'BUDGET_SKIPPED',
  'FAILED',
]);
export type PerClaimSourceEvaluationStatus = z.infer<typeof PerClaimSourceEvaluationStatusSchema>;

export const FrontendSourceEvaluationStatusSchema = z.enum([
  'EVALUATED',
  'PARTIALLY_EVALUATED',
  'BUDGET_SKIPPED',
  'FAILED',
  'UNATTEMPTED',
]);
export type FrontendSourceEvaluationStatus = z.infer<typeof FrontendSourceEvaluationStatusSchema>;

/**
 * Frontend-safe source summary (strictly excludes raw snapshot body).
 */
export const FrontendSourceSummarySchema = z.object({
  id: z.string().uuid(),
  url: z.string().url(),
  title: z.string(),
  trustTier: SourceTrustTierSchema,
  snapshotHashSha256: z.string().regex(/^[a-f0-9]{64}$/i),
  retrievedAt: z.string(),
  evaluationStatus: FrontendSourceEvaluationStatusSchema.optional(),
  perClaimStatus: z.record(z.string().uuid(), PerClaimSourceEvaluationStatusSchema).optional(),
});

export type FrontendSourceSummary = z.infer<typeof FrontendSourceSummarySchema>;

/**
 * Frontend-safe verified citation record.
 * Strictly requires deterministic verification status (EXACT_MATCH_VERIFIED or NORMALIZED_MATCH_VERIFIED).
 */
export const FrontendVerifiedCitationSchema = z.object({
  id: z.string().uuid(),
  claimId: z.string().uuid(),
  sourceId: z.string().uuid(),
  sourceUrl: z.string(),
  sourceTitle: z.string(),
  quotation: z.string(),
  offsets: z.object({
    startOffset: z.number().int().nonnegative(),
    endOffset: z.number().int().positive(),
  }),
  spanHashSha256: z.string().regex(/^[a-f0-9]{64}$/i),
  verificationStatus: VerificationStatusSchema,
  /** Stance of the comparison the quotation came from. */
  stance: z.enum(['SUPPORTS', 'CONTRADICTS']).optional(),
  /** What this citation did for the claim's verdict, assigned by the source policy. */
  verdictRole: CitationVerdictRoleSchema.optional(),
  evidenceClass: z.enum(['ESTABLISHED', 'VERIFIED_SECONDARY', 'UNVERIFIED']).optional(),
  isContextualSource: z.boolean().optional(),
});

export type FrontendVerifiedCitation = z.infer<typeof FrontendVerifiedCitationSchema>;

/**
 * Frontend-safe claim assessment.
 */
export const FrontendClaimResultSchema = z.object({
  id: z.string().uuid(),
  claimText: z.string(),
  factualStatus: FactualStatusSchema,
  framingStatus: FramingStatusSchema,
  contextNotes: z.string().optional(),
  /** Why this claim has no definitive conclusion. Belongs to this claim only. */
  uncertaintyReasons: z.array(ClaimUncertaintyReasonSchema).optional(),
  hasEvaluatedEvidence: z.boolean().optional(),
});

export type FrontendClaimResult = z.infer<typeof FrontendClaimResultSchema>;

/**
 * Model execution provenance.
 */
export const ModelProvenanceSchema = z.object({
  requestedModel: z.string(),
  actualModel: z.string(),
  /** Provider and model ids that served at least one successful call in this investigation. */
  providersUsed: z.array(z.string()).optional(),
});

export type ModelProvenance = z.infer<typeof ModelProvenanceSchema>;

export const EvidenceCoverageSchema = z.object({
  totalDiscoveredSources: z.number().int().nonnegative(),
  evaluatedSources: z.number().int().nonnegative(),
  skippedComparisons: z.number().int().nonnegative(),
  isBudgetExhausted: z.boolean(),
  atomicSourcesCount: z.number().int().nonnegative().optional(),
  contextualSourcesCount: z.number().int().nonnegative().optional(),
  totalEvaluatedSources: z.number().int().nonnegative().optional(),
  evaluatedContextualSourcesCount: z.number().int().nonnegative().optional(),
  deadlineSkippedComparisons: z.number().int().nonnegative().optional(),
  budgetSkippedComparisons: z.number().int().nonnegative().optional(),
  unevaluatedClaims: z.number().int().nonnegative().optional(),
  framingEvaluated: z.boolean().optional(),
  /** Retrieval counters. Counts only. */
  retrieval: RetrievalCoverageSchema.optional(),
  /** False when evaluation, search or retrieval was cut short or failed. */
  isComplete: z.boolean().optional(),
  perClaimMetrics: z.record(z.string().uuid(), PerClaimComparisonMetricsSchema).optional(),
});

export type EvidenceCoverage = z.infer<typeof EvidenceCoverageSchema>;
export type { PerClaimComparisonMetrics };

export const FrontendStatementFramingSchema = z.object({
  id: z.string().uuid(),
  statement: z.string(),
  proposedFraming: z.string(),
  materialImplication: z.string(),
  missingContext: z.string().optional(),
  evidenceOutcome: StatementFramingEvidenceOutcomeSchema,
  supportingSourceIds: z.array(z.string().uuid()),
  contextualSourceIds: z.array(z.string().uuid()),
  verifiedSpans: z.array(
    z.object({
      sourceId: z.string().uuid(),
      sourceUrl: z.string(),
      spanId: z.string().uuid(),
      exactText: z.string(),
      startOffset: z.number().int().nonnegative(),
      endOffset: z.number().int().positive(),
      isVerified: z.boolean(),
    }),
  ),
  framingClassification: z.string(),
  explanation: z.string(),
  uncertaintyNotes: z.string().optional(),
  isVerified: z.boolean(),
  semanticSupportVerified: z.boolean().optional(),
  contextualCoverageStatus: z.string().optional(),
  contextualConflictDetected: z.boolean().optional(),
  /** Evidence-linked narrative: each generated sentence with its kind and linked span ids. */
  narrativeSegments: z
    .array(
      z.object({
        field: z.enum(['explanation', 'missingContext', 'materialImplication']),
        kind: z.enum(['VERIFIED_CONTEXT', 'INTERPRETATION', 'CALCULATION', 'UNVERIFIED']),
        text: z.string(),
        spanIds: z.array(z.string()),
      }),
    )
    .optional(),
  /** Generated sentences removed because no verified evidence supports them. */
  unsupportedAssertionsRemoved: z.number().int().nonnegative().optional(),
});

export type FrontendStatementFraming = z.infer<typeof FrontendStatementFramingSchema>;

export const DemonstrationProvenanceTypeSchema = z.enum([
  'MANUAL_OFFLINE_FIXTURE',
  'DIAGNOSTIC_OFFLINE_FIXTURE',
  'AUTHENTIC_LIVE_RUN',
]);

export type DemonstrationProvenanceType = z.infer<typeof DemonstrationProvenanceTypeSchema>;

/**
 * Stable, versioned response contract for POST /api/investigations.
 */
export const InvestigationResponseSchema = z.object({
  schemaVersion: z.literal('2.0.0'),
  requestId: z.string(),
  investigationId: z.string().uuid(),
  accessToken: z.string().optional(),
  status: z.enum([
    'COMPLETED',
    'INSUFFICIENT_EVIDENCE',
    'EVALUATION_INCOMPLETE',
    'PARTIAL_FAILURE',
    'FAILED',
  ]),
  submittedText: z.string(),
  generatedAt: z.string(),
  durationMs: z.number().int().nonnegative(),
  modelProvenance: ModelProvenanceSchema,
  summary: z.string(),
  claims: z.array(FrontendClaimResultSchema),
  sources: z.array(FrontendSourceSummarySchema),
  citations: z.array(FrontendVerifiedCitationSchema),
  uncertaintyNotes: z.string().optional(),
  technicalNotices: z.array(TechnicalNoticeSchema).optional(),
  evidenceCoverage: EvidenceCoverageSchema.optional(),
  statementFraming: FrontendStatementFramingSchema.optional(),
  hasSufficientEvidence: z.boolean(),
  persisted: z.boolean(),
  persistenceStatus: z.string(),
  isDemoExample: z.boolean().optional(),
  demoProvenanceType: DemonstrationProvenanceTypeSchema.optional(),
  provenance: z.string().optional(),
  demoDisclaimer: z.string().optional(),
});

export type InvestigationResponse = z.infer<typeof InvestigationResponseSchema>;

/**
 * Standard error response schema.
 */
export const InvestigationErrorResponseSchema = z.object({
  error: z.string(),
  message: z.string(),
  requestId: z.string().optional(),
  details: z.unknown().optional(),
});

export type InvestigationErrorResponse = z.infer<typeof InvestigationErrorResponseSchema>;
