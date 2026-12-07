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
  LensAnalysisSchema,
  SourceLineageAnalysisSchema,
  type PerClaimComparisonMetrics,
} from '@ghostwriter/core';
import {
  InputKindSchema,
  InputRegionSchema,
  VerificationLevelSchema,
} from '@ghostwriter/ingestion';

export const MAX_INPUT_TEXT_LENGTH = 5000;
export const MAX_RAW_BODY_BYTES = 32 * 1024; // 32 KB raw request body limit
/** Workspace submissions that carry a normalized document (up to 200,000 characters plus layout). */
export const MAX_INGESTION_BODY_BYTES = 2 * 1024 * 1024;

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
  /** Evidence span id (shared with statement framing spans). Additive (Phase 8). */
  evidenceSpanId: z.string().uuid().optional(),
  /** Stance of the comparison the quotation came from. */
  stance: z.enum(['SUPPORTS', 'CONTRADICTS']).optional(),
  /** What this citation did for the claim's verdict, assigned by the source policy. */
  verdictRole: CitationVerdictRoleSchema.optional(),
  evidenceClass: z.enum(['ESTABLISHED', 'VERIFIED_SECONDARY', 'UNVERIFIED']).optional(),
  isContextualSource: z.boolean().optional(),
});

export type FrontendVerifiedCitation = z.infer<typeof FrontendVerifiedCitationSchema>;

/**
 * Summary of a submitted document (URL, PDF, image or text) and the part of it investigated.
 * Distinguishes server-verified facts (URL fetches) from client-reported ones (files parsed in
 * the browser, which the server never received).
 */
export const InputDocumentSummarySchema = z.object({
  documentId: z.string().uuid(),
  kind: InputKindSchema,
  title: z.string().optional(),
  author: z.string().optional(),
  publishedAt: z.string().optional(),
  siteName: z.string().optional(),
  filename: z.string().optional(),
  requestedUrl: z.string().optional(),
  finalUrl: z.string().optional(),
  canonicalUrlDeclared: z.string().optional(),
  retrievedAt: z.string().optional(),
  extraction: z.object({
    location: z.enum(['SERVER', 'CLIENT']),
    method: z.string(),
    extractorVersion: z.string(),
    methodsUsed: z.array(z.string()),
  }),
  artifactSha256: z.string().optional(),
  artifactVerification: VerificationLevelSchema,
  metadataVerification: VerificationLevelSchema,
  textSha256: z.string(),
  extractedTextSha256: z.string(),
  correctedBlockCount: z.number().int().nonnegative(),
  lowConfidenceOcrBlockCount: z.number().int().nonnegative(),
  warnings: z.array(
    z.object({ code: z.string(), message: z.string(), page: z.number().optional() }),
  ),
  coverage: z.object({
    totalPages: z.number().int().nonnegative().optional(),
    processedPages: z.number().int().nonnegative().optional(),
    ocrPages: z.number().int().nonnegative().optional(),
    pagesNotProcessed: z.array(z.number().int()).optional(),
    extractionTruncated: z.boolean(),
    totalChars: z.number().int().nonnegative(),
    selectedChars: z.number().int().nonnegative(),
    totalBlocks: z.number().int().nonnegative(),
    selectedBlocks: z.number().int().nonnegative(),
    pagesInScope: z.array(z.number().int()),
    /** Claims whose wording could not be located in the scope text. */
    claimsWithoutRegion: z.number().int().nonnegative(),
  }),
  /** Plain statement of what was and was not checked. */
  scopeNotice: z.string(),
});
export type InputDocumentSummary = z.infer<typeof InputDocumentSummarySchema>;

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
  /**
   * Where the claim appears in the submitted document (page, block, box). Provenance of the
   * input only: a document stating a claim is not evidence that the claim is true.
   */
  inputRegions: z.array(InputRegionSchema).max(50).optional(),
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
  /** The submitted document and investigation scope (workspace ingestion only). Additive. */
  inputDocument: InputDocumentSummarySchema.optional(),
  /** Lens: contextual findings, numerical insights and questions (Phase 8). Additive. */
  lens: LensAnalysisSchema.optional(),
  /** Possible-shared-origin signals between sources (Phase 8). Additive. */
  sourceLineage: SourceLineageAnalysisSchema.optional(),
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
