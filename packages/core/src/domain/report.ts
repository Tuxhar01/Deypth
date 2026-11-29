import { z } from 'zod';
import { AtomicClaimSchema, ClaimRelationshipSchema } from './claim';
import { TimelineEventSchema } from './comparison';
import { ConfidenceAssessmentSchema } from './confidence';
import { MissingContextGapSchema } from './context-gap';
import { StatementFramingAssessmentSchema } from './framing';
import { EvidenceSourceSchema } from './source';
import {
  CitationRecordSchema,
  DeterministicVerificationRecordSchema,
  EvidenceSpanSchema,
} from './verification';

export const PerClaimComparisonMetricsSchema = z.object({
  claimId: z.string().uuid(),
  eligibleCandidates: z.number().int().nonnegative().optional(),
  scheduledComparisons: z.number().int().nonnegative(),
  completedComparisons: z.number().int().nonnegative(),
  failedComparisons: z.number().int().nonnegative(),
  skippedComparisons: z.number().int().nonnegative(),
  budgetExcludedComparisons: z.number().int().nonnegative().optional(),
  hasEvaluatedEvidence: z.boolean().optional(),
  earlyStoppingCount: z.number().int().nonnegative().optional(),
  budgetReservedCount: z.number().int().nonnegative().optional(),
});
export type PerClaimComparisonMetrics = z.infer<typeof PerClaimComparisonMetricsSchema>;

export const EvidenceCoverageSchema = z.object({
  totalDiscoveredSources: z.number().int().nonnegative(),
  evaluatedSources: z.number().int().nonnegative(),
  skippedComparisons: z.number().int().nonnegative(),
  isBudgetExhausted: z.boolean(),
  atomicSourcesCount: z.number().int().nonnegative().optional(),
  contextualSourcesCount: z.number().int().nonnegative().optional(),
  totalEvaluatedSources: z.number().int().nonnegative().optional(),
  evaluatedContextualSourcesCount: z.number().int().nonnegative().optional(),
  perClaimMetrics: z.record(z.string().uuid(), PerClaimComparisonMetricsSchema).optional(),
});
export type EvidenceCoverage = z.infer<typeof EvidenceCoverageSchema>;

/**
 * Reconstructed investigation report compiling claims, evidence, missing context gaps,
 * verified citations, and explicit uncertainty indicators.
 */
export const InvestigationReportSchema = z.object({
  id: z.string().uuid(),
  inputId: z.string().uuid(),
  documentId: z.string().uuid().optional(),
  generatedAt: z.string().datetime(),
  executiveSummary: z.string().min(1),
  claims: z.array(AtomicClaimSchema),
  relationships: z.array(ClaimRelationshipSchema),
  sources: z.array(EvidenceSourceSchema),
  evidenceSpans: z.array(EvidenceSpanSchema),
  contextGaps: z.array(MissingContextGapSchema),
  verifications: z.array(DeterministicVerificationRecordSchema),
  citations: z.array(CitationRecordSchema).default([]),
  timelineEvents: z.array(TimelineEventSchema).default([]),
  hasSufficientEvidence: z.boolean(),
  uncertaintyNotes: z.string().optional(),
  evidenceCoverage: EvidenceCoverageSchema.optional(),
  statementFraming: StatementFramingAssessmentSchema.optional(),
  confidence: ConfidenceAssessmentSchema.optional(),
});

export type InvestigationReport = z.infer<typeof InvestigationReportSchema>;
