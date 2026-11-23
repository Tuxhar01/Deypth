import type {
  AtomicClaim,
  ClaimRelationship,
  DeterministicVerificationRecord,
  EvidenceSource,
  EvidenceSpan,
  IReportGenerator,
  InvestigationReport,
  MissingContextGap,
  ReportReconstructionInput,
  ReportReconstructionOutput,
} from '@ghostwriter/core';
import {
  InvestigationReportSchema,
  validateInvestigationReferentialIntegrity,
} from '@ghostwriter/core';

export class ReportReconstructionStage implements IReportGenerator {
  async executeStage(input: ReportReconstructionInput): Promise<ReportReconstructionOutput> {
    const verifiedCitationCount = input.citations.length;
    const accurateClaimCount = input.claims.filter(
      (c) => c.factualStatus === 'FACTUALLY_ACCURATE',
    ).length;
    const inaccurateClaimCount = input.claims.filter(
      (c) => c.factualStatus === 'FACTUALLY_INACCURATE',
    ).length;
    const unverifiableClaimCount = input.claims.filter(
      (c) => c.factualStatus === 'UNVERIFIABLE',
    ).length;

    let executiveSummary: string;
    if (input.claims.length === 0) {
      executiveSummary = 'No claims were extracted for this investigation.';
    } else if (!input.hasSufficientEvidence) {
      executiveSummary = `Investigation evaluated ${input.claims.length} claim(s). Insufficient corroborating evidence was found; ${unverifiableClaimCount} claim(s) remain unverifiable.`;
    } else {
      executiveSummary = `Investigation concluded across ${input.claims.length} claim(s) with ${verifiedCitationCount} deterministically verified evidence citation(s). Findings: ${accurateClaimCount} confirmed accurate, ${inaccurateClaimCount} confirmed inaccurate, and ${unverifiableClaimCount} unverifiable.`;
    }

    const report: InvestigationReport = {
      id: crypto.randomUUID(),
      inputId: input.inputId,
      documentId: input.documentId,
      generatedAt: new Date().toISOString(),
      executiveSummary,
      claims: input.claims,
      relationships: input.relationships,
      sources: input.sources,
      evidenceSpans: input.evidenceSpans,
      contextGaps: input.contextGaps,
      verifications: input.verifications,
      citations: input.citations,
      timelineEvents: input.timelineEvents || [],
      hasSufficientEvidence: input.hasSufficientEvidence,
      uncertaintyNotes: input.uncertaintyNotes,
    };

    // Validate report against domain schema
    InvestigationReportSchema.parse(report);

    // Validate referential integrity across the state
    const integrityResult = validateInvestigationReferentialIntegrity({
      claims: input.claims,
      relationships: input.relationships,
      sources: input.sources,
      evidenceSpans: input.evidenceSpans,
      contextGaps: input.contextGaps,
      verifications: input.verifications,
      citations: input.citations,
      timelineEvents: input.timelineEvents,
    });

    if (!integrityResult.isValid) {
      const issues = integrityResult.violations.map((v) => `[${v.code}] ${v.message}`).join('; ');
      console.warn(`Referential integrity warnings in report: ${issues}`);
    }

    return { report };
  }

  async generateReport(params: {
    input: { id: string };
    claims: AtomicClaim[];
    relationships: ClaimRelationship[];
    sources: EvidenceSource[];
    spans: EvidenceSpan[];
    gaps: MissingContextGap[];
    verifications: DeterministicVerificationRecord[];
  }): Promise<InvestigationReport> {
    const res = await this.executeStage({
      inputId: params.input.id,
      documentId: params.input.id,
      claims: params.claims,
      relationships: params.relationships,
      sources: params.sources,
      evidenceSpans: params.spans,
      contextGaps: params.gaps,
      verifications: params.verifications,
      citations: [],
      timelineEvents: [],
      hasSufficientEvidence: params.spans.length > 0,
    });
    return res.report;
  }
}
