import { z } from 'zod';
import { AtomicClaimSchema, ClaimRelationshipSchema } from '../domain/claim';
import { ClaimSourceComparisonSchema, TimelineEventSchema } from '../domain/comparison';
import { MissingContextGapSchema } from '../domain/context-gap';
import { DocumentRecordSchema } from '../domain/document';
import { StatementFramingAssessmentSchema } from '../domain/framing';
import { InvestigationInputSchema } from '../domain/investigation';
import { PipelineErrorSchema } from '../domain/pipeline-run';
import {
  EvidenceCoverageSchema,
  InvestigationReportSchema,
  PerClaimComparisonMetricsSchema,
  TechnicalNoticeSchema,
  type PerClaimComparisonMetrics,
} from '../domain/report';
import {
  DiscoveredSourceCandidateSchema,
  EvidenceSourceSchema,
  SourceLineageSchema,
  SourceQualityClassificationSchema,
} from '../domain/source';
import {
  CitationRecordSchema,
  DeterministicVerificationRecordSchema,
  EvidenceSpanSchema,
} from '../domain/verification';

// ============================================================================
// STAGE 1: INPUT INGESTION CONTRACT
// ============================================================================
export const InputIngestionInputSchema = z.object({
  input: InvestigationInputSchema,
});
export type InputIngestionInput = z.infer<typeof InputIngestionInputSchema>;

export const InputIngestionOutputSchema = z.object({
  document: DocumentRecordSchema,
});
export type InputIngestionOutput = z.infer<typeof InputIngestionOutputSchema>;

// ============================================================================
// STAGE 2: CLAIM EXTRACTION CONTRACT
// ============================================================================
export const ClaimExtractionInputSchema = z.object({
  documentId: z.string().uuid(),
  rawContent: z.string().min(1),
});
export type ClaimExtractionInput = z.infer<typeof ClaimExtractionInputSchema>;

export const ClaimExtractionOutputSchema = z.object({
  documentId: z.string().uuid(),
  claims: z.array(AtomicClaimSchema),
});
export type ClaimExtractionOutput = z.infer<typeof ClaimExtractionOutputSchema>;

// ============================================================================
// STAGE 3: CLAIM RELATIONSHIP ANALYSIS CONTRACT
// ============================================================================
export const ClaimRelationshipAnalysisInputSchema = z.object({
  documentId: z.string().uuid(),
  claims: z.array(AtomicClaimSchema),
});
export type ClaimRelationshipAnalysisInput = z.infer<typeof ClaimRelationshipAnalysisInputSchema>;

export const ClaimRelationshipAnalysisOutputSchema = z.object({
  documentId: z.string().uuid(),
  relationships: z.array(ClaimRelationshipSchema),
});
export type ClaimRelationshipAnalysisOutput = z.infer<typeof ClaimRelationshipAnalysisOutputSchema>;

// ============================================================================
// STAGE 4: SOURCE DISCOVERY CONTRACT
// ============================================================================
export const SourceDiscoveryInputSchema = z.object({
  claimIds: z.array(z.string().uuid()),
  claims: z.array(AtomicClaimSchema),
  statement: z.string().optional(),
  maxCandidatesPerClaim: z.number().int().positive().default(5),
  maxContextualQueries: z.number().int().positive().default(2).optional(),
});
export type SourceDiscoveryInput = z.infer<typeof SourceDiscoveryInputSchema>;

/**
 * Counts describing discovery. Contains no query text, URLs or user content.
 */
export const SourceDiscoveryMetricsSchema = z.object({
  searchesAttempted: z.number().int().nonnegative(),
  searchesSucceeded: z.number().int().nonnegative(),
  searchesFailed: z.number().int().nonnegative(),
  searchesSkippedForDeadline: z.number().int().nonnegative(),
  searchesCancelled: z.number().int().nonnegative(),
  queryGenerationFailures: z.number().int().nonnegative(),
  recoveryQueriesAttempted: z.number().int().nonnegative(),
  recoveryQueriesSucceeded: z.number().int().nonnegative(),
  recoveryCandidatesAdded: z.number().int().nonnegative(),
  recoverySuppressedForDeadline: z.number().int().nonnegative(),
  candidatesDiscovered: z.number().int().nonnegative(),
  /** Candidates held in reserve after authority-aware scheduling. */
  reserveCandidatesHeld: z.number().int().nonnegative().optional(),
});
export type SourceDiscoveryMetrics = z.infer<typeof SourceDiscoveryMetricsSchema>;

export const SourceDiscoveryOutputSchema = z.object({
  candidates: z.array(DiscoveredSourceCandidateSchema),
  /** Lower-priority candidates kept for bounded recovery when a scheduled fetch fails. */
  reserveCandidates: z.array(DiscoveredSourceCandidateSchema).optional(),
  metrics: SourceDiscoveryMetricsSchema.optional(),
});
export type SourceDiscoveryOutput = z.infer<typeof SourceDiscoveryOutputSchema>;

// ============================================================================
// STAGE 5: EVIDENCE COLLECTION CONTRACT
// ============================================================================
export const EvidenceCollectionInputSchema = z.object({
  candidateUrls: z.array(z.string().url()),
  timeoutMs: z.number().int().positive().default(15000),
  candidates: z.array(DiscoveredSourceCandidateSchema).optional(),
});
export type EvidenceCollectionInput = z.infer<typeof EvidenceCollectionInputSchema>;

export const EvidenceCollectionMetricsSchema = z.object({
  fetchesAttempted: z.number().int().nonnegative(),
  fetchesSucceeded: z.number().int().nonnegative(),
  fetchesFailed: z.number().int().nonnegative(),
  fetchesTimedOut: z.number().int().nonnegative(),
  fetchesCancelled: z.number().int().nonnegative(),
  fetchesBlockedBySsrf: z.number().int().nonnegative(),
});
export type EvidenceCollectionMetrics = z.infer<typeof EvidenceCollectionMetricsSchema>;

export const EvidenceCollectionOutputSchema = z.object({
  sources: z.array(EvidenceSourceSchema),
  errors: z.array(PipelineErrorSchema).default([]),
  metrics: EvidenceCollectionMetricsSchema.optional(),
});
export type EvidenceCollectionOutput = z.infer<typeof EvidenceCollectionOutputSchema>;

// ============================================================================
// STAGE 6: SOURCE QUALITY & LINEAGE ANALYSIS CONTRACT
// ============================================================================
export const SourceQualityAnalysisInputSchema = z.object({
  sources: z.array(EvidenceSourceSchema),
});
export type SourceQualityAnalysisInput = z.infer<typeof SourceQualityAnalysisInputSchema>;

export const SourceQualityAnalysisOutputSchema = z.object({
  lineageRecords: z.array(SourceLineageSchema),
  qualityClassifications: z.array(SourceQualityClassificationSchema),
});
export type SourceQualityAnalysisOutput = z.infer<typeof SourceQualityAnalysisOutputSchema>;

// ============================================================================
// STAGE 7: CLAIM-SOURCE COMPARISON CONTRACT
// ============================================================================
export const ComparisonFailureRecordSchema = z.object({
  sourceId: z.string(),
  sourceUrl: z.string(),
  error: z.string(),
  isTimeout: z.boolean(),
  isRateLimit: z.boolean(),
  isDemandSpike: z.boolean(),
  /** Cause category (for example RATE_LIMITED, REQUEST_TIMEOUT, PROVIDER_UNAVAILABLE). */
  category: z.string().optional(),
});
export type ComparisonFailureRecord = z.infer<typeof ComparisonFailureRecordSchema>;

export const ClaimSourceComparisonMetricsSchema = z.object({
  totalSources: z.number(),
  attemptedComparisons: z.number(),
  successfulComparisons: z.number(),
  failedComparisons: z.number(),
  skippedComparisons: z.number().default(0),
  unevaluatedCandidateCount: z.number().default(0),
  earlyStoppingCount: z.number().default(0).optional(),
  budgetReservedCount: z.number().default(0).optional(),
  isBudgetExhausted: z.boolean().default(false),
  /** Comparisons skipped because the framing wall-clock reserve or the deadline was reached. */
  deadlineSkippedCount: z.number().default(0).optional(),
  /** Subset of deadlineSkippedCount skipped to protect the framing time reserve (not the hard deadline). */
  timeReservedSkippedCount: z.number().default(0).optional(),
  /** Comparisons not run because the provider rate window could not be waited out before the deadline. */
  rateWindowSkippedCount: z.number().default(0).optional(),
  /** Comparisons whose excerpt came from bounded passage selection. */
  boundedPassageCalls: z.number().default(0).optional(),
  /** Bounded comparisons that did not show the whole snapshot to the model. */
  truncatedPassageCalls: z.number().default(0).optional(),
  /** Characters of snapshots not shown to the model across bounded comparisons. */
  passageOmittedChars: z.number().default(0).optional(),
  /** Claims settled by internal numerical contradiction, whose atomic comparisons were skipped. */
  deterministicallyResolvedClaims: z.number().default(0).optional(),
  /** Comparisons skipped or not retried because protected request capacity was reached. */
  budgetSkippedCount: z.number().default(0).optional(),
  /** Comparisons that ended with no result because the investigation was cancelled. */
  cancelledCount: z.number().default(0).optional(),
  failureReasons: z.array(ComparisonFailureRecordSchema),
  perClaimMetrics: z.record(z.string().uuid(), PerClaimComparisonMetricsSchema).optional(),
});
export type ClaimSourceComparisonMetrics = z.infer<typeof ClaimSourceComparisonMetricsSchema>;
export { PerClaimComparisonMetricsSchema, type PerClaimComparisonMetrics };

export const ClaimSourceComparisonInputSchema = z.object({
  claims: z.array(AtomicClaimSchema),
  sources: z.array(EvidenceSourceSchema),
  candidates: z.array(DiscoveredSourceCandidateSchema).optional(),
});
export type ClaimSourceComparisonInput = z.infer<typeof ClaimSourceComparisonInputSchema>;

export const ClaimSourceComparisonOutputSchema = z.object({
  comparisons: z.array(ClaimSourceComparisonSchema),
  metrics: ClaimSourceComparisonMetricsSchema.optional(),
});
export type ClaimSourceComparisonOutput = z.infer<typeof ClaimSourceComparisonOutputSchema>;

// ============================================================================
// STAGE 8: MISSING CONTEXT DETECTION CONTRACT
// ============================================================================
export const MissingContextDetectionInputSchema = z.object({
  claims: z.array(AtomicClaimSchema),
  comparisons: z.array(ClaimSourceComparisonSchema),
  sources: z.array(EvidenceSourceSchema),
});
export type MissingContextDetectionInput = z.infer<typeof MissingContextDetectionInputSchema>;

export const MissingContextDetectionOutputSchema = z.object({
  contextGaps: z.array(MissingContextGapSchema),
});
export type MissingContextDetectionOutput = z.infer<typeof MissingContextDetectionOutputSchema>;

// ============================================================================
// STAGE 9: DETERMINISTIC VERIFICATION CONTRACT
// ============================================================================
export const DeterministicVerificationInputSchema = z.object({
  spans: z.array(EvidenceSpanSchema),
  snapshotsBySourceId: z.record(z.string().uuid(), z.string()),
});
export type DeterministicVerificationInput = z.infer<typeof DeterministicVerificationInputSchema>;

export const DeterministicVerificationOutputSchema = z.object({
  verifications: z.array(DeterministicVerificationRecordSchema),
  citations: z.array(CitationRecordSchema),
});
export type DeterministicVerificationOutput = z.infer<typeof DeterministicVerificationOutputSchema>;

// ============================================================================
// STAGE 9B: STATEMENT FRAMING CONTRACT
// ============================================================================
export const StatementFramingInputSchema = z.object({
  statement: z.string().min(1),
  documentId: z.string().uuid().optional(),
  claims: z.array(AtomicClaimSchema),
  sources: z.array(EvidenceSourceSchema),
  comparisons: z.array(ClaimSourceComparisonSchema),
  verifications: z.array(DeterministicVerificationRecordSchema),
});
export type StatementFramingInput = z.infer<typeof StatementFramingInputSchema>;

export const StatementFramingOutputSchema = z.object({
  assessment: StatementFramingAssessmentSchema,
});
export type StatementFramingOutput = z.infer<typeof StatementFramingOutputSchema>;

// ============================================================================
// STAGE 10: REPORT RECONSTRUCTION CONTRACT
// ============================================================================
export const ReportReconstructionInputSchema = z.object({
  inputId: z.string().uuid(),
  documentId: z.string().uuid(),
  claims: z.array(AtomicClaimSchema),
  relationships: z.array(ClaimRelationshipSchema),
  sources: z.array(EvidenceSourceSchema),
  evidenceSpans: z.array(EvidenceSpanSchema),
  contextGaps: z.array(MissingContextGapSchema),
  verifications: z.array(DeterministicVerificationRecordSchema),
  citations: z.array(CitationRecordSchema),
  timelineEvents: z.array(TimelineEventSchema).default([]),
  hasSufficientEvidence: z.boolean(),
  uncertaintyNotes: z.string().optional(),
  technicalNotices: z.array(TechnicalNoticeSchema).optional(),
  evidenceCoverage: EvidenceCoverageSchema.optional(),
  statementFraming: StatementFramingAssessmentSchema.optional(),
});
export type ReportReconstructionInput = z.infer<typeof ReportReconstructionInputSchema>;

export const ReportReconstructionOutputSchema = z.object({
  report: InvestigationReportSchema,
});
export type ReportReconstructionOutput = z.infer<typeof ReportReconstructionOutputSchema>;
