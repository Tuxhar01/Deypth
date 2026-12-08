import type {
  RecommendationKind,
  ReviewCheck,
  ReviewClaim,
  ReviewClaimStatus,
  ReviewRecommendation,
  ReviewTriageReport,
} from '@ghostwriter/core';
import type { CheckedAssessment } from './review-recommendations';

/** Phase 10 review view and labels, shared by the API, the interface and the clipboard text. */

export interface ReviewClaimView {
  claim: ReviewClaim;
  selected: boolean;
  status: ReviewClaimStatus;
  checkInvestigationId?: string;
  assessments: CheckedAssessment[];
  note?: string;
}

export interface ReviewView {
  claims: ReviewClaimView[];
  checks: ReviewCheck[];
  recommendations: ReviewRecommendation[];
  counts: {
    extracted: number;
    listed: number;
    selected: number;
    checked: number;
    checkIncomplete: number;
    awaitingCheck: number;
    notSelected: number;
    unlocated: number;
  };
  checklist: Array<{ item: string; done: boolean }>;
  /** Plain statement of what this review did and did not cover. Never a safety verdict. */
  coverageStatement: string;
}

export const CLAIM_STATUS_LABEL: Record<ReviewClaimStatus, string> = {
  NOT_SELECTED: 'Extracted, not selected (unchecked)',
  SELECTED: 'Selected, not yet checked',
  CHECK_QUEUED: 'Check queued',
  CHECK_RUNNING: 'Check running',
  CHECKED: 'Checked',
  CHECK_INCOMPLETE: 'Check incomplete',
};

export const RECOMMENDATION_LABEL: Record<RecommendationKind, string> = {
  CORRECT_CONTRADICTED_ASSERTION: 'Correct a contradicted assertion',
  ADD_QUALIFICATION_OR_CONTEXT: 'Add a qualification or context',
  CLARIFY_NUMERICAL_SCOPE: 'Clarify numerical scope or definition',
  ADD_SUPPORTING_EVIDENCE: 'Add supporting evidence',
  INVESTIGATE_UNRESOLVED_ASSERTION: 'Investigate an unresolved assertion',
  RECONSIDER_UNSUPPORTED_CLAIM: 'Reconsider an unsupported claim',
};

export const PRIORITY_REASON_LABEL: Record<string, string> = {
  STATISTIC: 'statistic',
  CAUSAL_CLAIM: 'causal claim',
  COMPARATIVE_OR_SUPERLATIVE: 'comparative or superlative',
  ABSOLUTE_WORDING: 'absolute wording',
  NAMED_ENTITY_OR_DATE: 'named entity or date',
  ATTRIBUTED_STATEMENT: 'attributed statement',
  NOT_A_FACTUAL_ASSERTION: 'not a factual assertion',
  WORDING_NOT_LOCATED: 'wording not located (cannot be checked)',
  LOW_CONFIDENCE_OCR: 'low-confidence OCR',
};

/** Plain-text summary for the clipboard; the same distinctions as the interface. */
export function reviewSummaryLines(report: ReviewTriageReport, view: ReviewView): string[] {
  const lines = [
    'Deypth editorial review',
    view.coverageStatement,
    `Draft: ${report.coverage.charactersSelected} characters selected in ${report.coverage.segmentsTotal} segment(s).`,
    '',
    'Claims:',
  ];
  for (const v of view.claims) {
    lines.push(
      `- [${CLAIM_STATUS_LABEL[v.status]}] "${(v.claim.span?.quote ?? v.claim.text).slice(0, 200)}"`,
    );
    if (v.note) lines.push(`  Note: ${v.note}`);
    for (const a of v.assessments) {
      lines.push(
        `  Assessment: ${a.factualStatus} (checked claim: "${a.claimText.slice(0, 200)}")`,
      );
      for (const u of a.uncertainty.slice(0, 2)) lines.push(`  Uncertainty: ${u.message}`);
      for (const comp of a.computations.slice(0, 2)) lines.push(`  Calculation: ${comp}`);
    }
  }
  lines.push('', 'Recommendations:');
  for (const r of view.recommendations) {
    lines.push(
      `- [${r.state}] ${RECOMMENDATION_LABEL[r.kind]}: "${r.passage.quote.slice(0, 200)}"`,
    );
    lines.push(`  ${r.instruction}`);
    if (r.suggestedWording)
      lines.push(`  Suggested (established Lens clarification): ${r.suggestedWording}`);
    for (const e of r.evidence.slice(0, 3)) {
      lines.push(
        `  Evidence [${e.evidenceId}]: ${e.sourceTitle} (${e.sourceUrl}) "${e.quotation.slice(0, 200)}"`,
      );
    }
    for (const u of r.uncertainty.slice(0, 2)) lines.push(`  Uncertainty: ${u}`);
  }
  if (view.recommendations.length === 0) lines.push('- None yet.');
  lines.push(
    '',
    'Checklist:',
    ...view.checklist.map((c) => `- [${c.done ? 'done' : 'pending'}] ${c.item}`),
  );
  lines.push('', 'Limitations:', ...report.coverage.limitations.map((l) => `- ${l}`));
  return lines;
}
