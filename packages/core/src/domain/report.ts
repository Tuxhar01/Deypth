import { z } from 'zod';
import { AtomicClaimSchema, ClaimRelationshipSchema } from './claim';
import { TimelineEventSchema } from './comparison';
import { ConfidenceAssessmentSchema } from './confidence';
import { MissingContextGapSchema } from './context-gap';
import { EvidenceSourceSchema } from './source';
import {
  CitationRecordSchema,
  DeterministicVerificationRecordSchema,
  EvidenceSpanSchema,
} from './verification';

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
  confidence: ConfidenceAssessmentSchema.optional(),
});

export type InvestigationReport = z.infer<typeof InvestigationReportSchema>;
