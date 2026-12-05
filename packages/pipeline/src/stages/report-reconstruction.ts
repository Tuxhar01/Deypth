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
    const partiallyAccurateClaimCount = input.claims.filter(
      (c) => c.factualStatus === 'PARTIALLY_ACCURATE',
    ).length;
    const unverifiableClaimCount = input.claims.filter(
      (c) => c.factualStatus === 'UNVERIFIABLE',
    ).length;

    let executiveSummary: string;
    if (input.claims.length === 0) {
      executiveSummary = 'No claims were extracted for this investigation.';
    } else if (!input.hasSufficientEvidence) {
      if (input.sources.length === 0) {
        executiveSummary = `Investigation extracted ${input.claims.length} claim(s), but no accessible evidence sources could be discovered. ${unverifiableClaimCount} claim(s) remain unverifiable.`;
      } else if (
        input.evidenceCoverage &&
        input.evidenceCoverage.evaluatedSources === 0 &&
        input.sources.length > 0
      ) {
        executiveSummary = `Investigation identified ${input.claims.length} claim(s) across ${input.sources.length} retrieved source(s), but evidence evaluation could not be completed within the allocated provider budget. Claims remain unverified.`;
      } else {
        const evaluatedCount = input.evidenceCoverage
          ? input.evidenceCoverage.evaluatedSources
          : input.sources.length;
        executiveSummary = `Investigation evaluated evidence for ${evaluatedCount} source(s) across ${input.claims.length} claim(s). Insufficient corroborating evidence was found; ${unverifiableClaimCount} claim(s) remain unverifiable.`;
      }
    } else {
      const breakdown = [
        `${accurateClaimCount} confirmed accurate`,
        `${inaccurateClaimCount} confirmed inaccurate`,
      ];
      if (partiallyAccurateClaimCount > 0) {
        breakdown.push(`${partiallyAccurateClaimCount} partially accurate (conflicting evidence)`);
      }
      breakdown.push(`${unverifiableClaimCount} unverifiable`);

      executiveSummary = `Investigation concluded across ${input.claims.length} claim(s) with ${verifiedCitationCount} deterministically verified evidence citation(s). Findings: ${breakdown.join(', ')}.`;
    }

    if (
      input.statementFraming &&
      input.statementFraming.isVerified &&
      input.statementFraming.semanticSupportVerified &&
      input.statementFraming.framingClassification !== 'ACCURATELY_FRAMED' &&
      input.statementFraming.framingClassification !== 'UNDETERMINED'
    ) {
      executiveSummary += ` Statement framing finding: ${input.statementFraming.framingClassification} (${input.statementFraming.explanation})`;
    }

    if (input.technicalNotices && input.technicalNotices.length > 0) {
      executiveSummary +=
        ' This investigation was technically incomplete; findings reflect only the evidence that could be evaluated (see technical notices).';
    }

    // Assemble any supplemental uncertainty notes from sources or claims
    const uncertaintyParts: string[] = [];
    if (input.uncertaintyNotes) {
      uncertaintyParts.push(input.uncertaintyNotes);
    }
    const hasUndatedSource = input.sources.some((s) => !s.publishedAt);
    if (
      hasUndatedSource &&
      !uncertaintyParts.some(
        (n) => n.includes('publication date') || n.includes('Temporal uncertainty'),
      )
    ) {
      uncertaintyParts.push(
        'Temporal uncertainty: One or more evidence sources lack publication dates, which may affect timeliness.',
      );
    }

    const combinedUncertainty =
      uncertaintyParts.length > 0 ? Array.from(new Set(uncertaintyParts)).join(' ') : undefined;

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
      uncertaintyNotes: combinedUncertainty,
      technicalNotices: input.technicalNotices,
      evidenceCoverage: input.evidenceCoverage,
      statementFraming: input.statementFraming,
      confidence: {
        calibrationStatus: 'UNCALIBRATED',
        auditRationale:
          'Platform statistical confidence calibration has not been performed on live evidence.',
      },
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
