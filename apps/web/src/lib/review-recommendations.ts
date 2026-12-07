import {
  stableHash,
  type LensAnalysis,
  type RecommendationKind,
  type RecommendationState,
  type ReviewClaim,
  type ReviewEvidenceRef,
  type ReviewRecommendation,
} from '@ghostwriter/core';
import type { FrontendVerifiedCitation, InvestigationResponse } from './api-types';

/**
 * Phase 10: deterministic, evidence-linked editorial recommendations, derived from a review
 * claim's original passage and the verified report of the linked check investigation.
 *
 * Every recommendation names the passage, the assessment it rests on, the evidence ids and the
 * uncertainty. Suggested wording appears only when the linked investigation's Lens established a
 * grounded clarification (verified framing evidence or a deterministic computation). There is no
 * model call here, no rewriting of the draft, no intent inference and no score.
 */

export interface CheckedAssessment {
  investigationId: string;
  investigationClaimId: string;
  claimText: string;
  factualStatus: string;
  uncertainty: Array<{ code: string; message: string }>;
  supporting: ReviewEvidenceRef[];
  contradicting: ReviewEvidenceRef[];
  /** Established Lens findings (computation or verified framing) for this claim. */
  lensFindings: Array<{ id: string; category: string; basis: string; explanation: string }>;
  /** Lens questions: worth checking, not findings. */
  questions: string[];
  /** Deterministic computations over figures in the checked wording. */
  computations: string[];
  coverageComplete: boolean;
}

export function toEvidenceRef(c: FrontendVerifiedCitation): ReviewEvidenceRef {
  return {
    evidenceId: c.id,
    sourceId: c.sourceId,
    sourceUrl: c.sourceUrl.slice(0, 2000),
    sourceTitle: c.sourceTitle.slice(0, 500),
    quotation: c.quotation.slice(0, 2000),
    ...(c.stance ? { stance: c.stance } : {}),
    ...(c.evidenceClass ? { evidenceClass: c.evidenceClass } : {}),
  };
}

/** Assessments of the investigation claims located in this review claim's check block. */
export function assessmentsFor(
  reviewClaimId: string,
  investigationId: string,
  blockClaims: Record<string, string>,
  report: InvestigationResponse,
  lens: LensAnalysis,
): CheckedAssessment[] {
  const coverageComplete = report.evidenceCoverage?.isComplete !== false;
  const out: CheckedAssessment[] = [];
  for (const c of report.claims) {
    const located = (c.inputRegions ?? []).some((r) => blockClaims[r.blockId] === reviewClaimId);
    if (!located) continue;
    const cites = report.citations.filter((x) => x.claimId === c.id);
    const findings = lens.findings.filter((f) => f.claimIds.includes(c.id));
    out.push({
      investigationId,
      investigationClaimId: c.id,
      claimText: c.claimText.slice(0, 1000),
      factualStatus: c.factualStatus,
      uncertainty: (c.uncertaintyReasons ?? []).map((u) => ({ code: u.code, message: u.message })),
      supporting: cites.filter((x) => x.stance === 'SUPPORTS').map(toEvidenceRef),
      contradicting: cites.filter((x) => x.stance === 'CONTRADICTS').map(toEvidenceRef),
      lensFindings: findings
        .filter((f) => f.status === 'ESTABLISHED')
        .map((f) => ({
          id: f.id,
          category: f.category,
          basis: f.basis,
          explanation: f.explanation.slice(0, 600),
        })),
      questions: findings
        .filter((f) => f.status === 'UNRESOLVED_QUESTION')
        .map((f) => f.explanation.slice(0, 400)),
      computations: lens.computations
        .filter((k) => findings.some((f) => f.computationIds.includes(k.id)))
        .map((k) => k.explanation.slice(0, 400)),
      coverageComplete,
    });
  }
  return out;
}

const INSTRUCTIONS: Record<RecommendationKind, string> = {
  CORRECT_CONTRADICTED_ASSERTION:
    'Eligible evidence contradicts this passage. Correct it to match what the cited sources state, or remove it. Review the cited passages before editing; no replacement wording is proposed for a contradicted claim.',
  ADD_QUALIFICATION_OR_CONTEXT:
    'Established evidence indicates a missing qualification or context. Consider adding it, as stated by the cited evidence.',
  CLARIFY_NUMERICAL_SCOPE:
    'A deterministic computation over the figures in this passage needs attention. State the measure, base, period or definition the figures refer to.',
  ADD_SUPPORTING_EVIDENCE:
    'Eligible sources support this passage. Consider citing them in the draft. Support from the evaluated sources is not proof the wording is complete or unambiguous.',
  INVESTIGATE_UNRESOLVED_ASSERTION:
    'No definitive conclusion was reached for this passage. Investigate further (for example with Challenge) or qualify the wording before publication.',
  RECONSIDER_UNSUPPORTED_CLAIM:
    'No eligible evidence supported or contradicted this passage among the evaluated sources. Reconsider it or add a source. This does not show that the claim is false.',
};

function recommendation(
  kind: RecommendationKind,
  claim: ReviewClaim,
  a: CheckedAssessment,
  evidence: ReviewEvidenceRef[],
  lensFindingIds: string[],
  extra: { suggestedWording?: string; uncertainty?: string[] },
  states: Map<string, string>,
): ReviewRecommendation {
  const id = `rr-${stableHash(
    [
      kind,
      claim.id,
      a.investigationClaimId,
      ...lensFindingIds,
      ...evidence.map((e) => e.evidenceId),
    ],
    16,
  )}`;
  const uncertainty = [
    ...a.uncertainty.map((u) => u.message.slice(0, 400)),
    ...(extra.uncertainty ?? []),
    ...(a.coverageComplete
      ? []
      : [
          'The linked investigation did not evaluate all of its evidence; the assessment may change.',
        ]),
  ].slice(0, 8);
  const state = (states.get(id) as RecommendationState | undefined) ?? 'PENDING';
  return {
    id,
    kind,
    claimId: claim.id,
    passage: claim.span!,
    investigationId: a.investigationId,
    investigationClaimId: a.investigationClaimId,
    factualStatus: a.factualStatus.slice(0, 40),
    instruction: INSTRUCTIONS[kind],
    ...(extra.suggestedWording ? { suggestedWording: extra.suggestedWording.slice(0, 800) } : {}),
    suggestionBasis: extra.suggestedWording ? 'LENS_ESTABLISHED_CLARIFICATION' : 'NONE',
    evidence: evidence.slice(0, 12),
    lensFindingIds: lensFindingIds.slice(0, 10),
    uncertainty,
    state,
  };
}

/** Recommendations for one checked review claim. Deterministic and evidence-linked. */
export function recommendationsFor(
  claim: ReviewClaim,
  assessments: CheckedAssessment[],
  report: InvestigationResponse,
  lens: LensAnalysis,
  states: Map<string, string>,
): ReviewRecommendation[] {
  if (!claim.span) return [];
  const out: ReviewRecommendation[] = [];
  const decisive = (role: string) => (x: FrontendVerifiedCitation) => x.verdictRole === role;
  for (const a of assessments) {
    const cites = report.citations.filter((x) => x.claimId === a.investigationClaimId);
    const conflicting = a.uncertainty.some((u) => u.code === 'CONFLICTING_EVIDENCE');
    if (a.factualStatus === 'FACTUALLY_INACCURATE') {
      const ev = cites.filter(decisive('ESTABLISHED_VERDICT')).map(toEvidenceRef);
      out.push(
        recommendation(
          'CORRECT_CONTRADICTED_ASSERTION',
          claim,
          a,
          ev,
          [],
          ev.length === 0
            ? {
                uncertainty: [
                  'The conclusion was not drawn from cited sources (internal numerical reasoning).',
                ],
              }
            : {},
          states,
        ),
      );
    } else if (a.factualStatus === 'PARTIALLY_ACCURATE' || conflicting) {
      out.push(
        recommendation(
          'INVESTIGATE_UNRESOLVED_ASSERTION',
          claim,
          a,
          cites.filter(decisive('CONFLICTING')).map(toEvidenceRef),
          [],
          {
            uncertainty: ['Eligible evidence points both ways; no definitive conclusion is drawn.'],
          },
          states,
        ),
      );
    } else if (a.factualStatus === 'FACTUALLY_ACCURATE') {
      out.push(
        recommendation(
          'ADD_SUPPORTING_EVIDENCE',
          claim,
          a,
          cites.filter(decisive('ESTABLISHED_VERDICT')).map(toEvidenceRef),
          [],
          {},
          states,
        ),
      );
    } else {
      // Unverifiable: reconsider only when the evaluation was complete and found nothing usable.
      const notEvaluated = a.uncertainty.some((u) =>
        [
          'EVIDENCE_NOT_EVALUATED_BUDGET',
          'EVIDENCE_NOT_EVALUATED_DEADLINE',
          'EVIDENCE_NOT_EVALUATED_PROVIDER',
          'CORROBORATION_SEARCH_NOT_RUN',
          'UNCORROBORATED_SECONDARY_SOURCE',
          'AMBIGUOUS_CLAIM',
          'INPUT_EXTRACTION_UNCERTAIN',
        ].includes(u.code),
      );
      out.push(
        recommendation(
          a.coverageComplete && !notEvaluated
            ? 'RECONSIDER_UNSUPPORTED_CLAIM'
            : 'INVESTIGATE_UNRESOLVED_ASSERTION',
          claim,
          a,
          [],
          [],
          {},
          states,
        ),
      );
    }
    // Lens: established findings only. Questions are shown with the claim, not as findings.
    for (const f of lens.findings) {
      if (f.status !== 'ESTABLISHED' || !f.claimIds.includes(a.investigationClaimId)) continue;
      const ev: ReviewEvidenceRef[] = f.evidence.map((e) => {
        const cite = e.citationId ? report.citations.find((x) => x.id === e.citationId) : undefined;
        const source = report.sources.find((s) => s.id === e.sourceId);
        return cite
          ? toEvidenceRef(cite)
          : {
              evidenceId: (e.spanId ?? e.sourceId).slice(0, 100),
              sourceId: e.sourceId.slice(0, 100),
              sourceUrl: (source?.url ?? '').slice(0, 2000),
              sourceTitle: (source?.title ?? '').slice(0, 500),
              quotation: e.quotation.slice(0, 2000),
            };
      });
      const numeric = f.basis === 'NUMERICAL_COMPUTATION';
      // A grounded clarification exists only for established findings with evidence or a
      // deterministic computation behind them.
      const grounded = numeric ? f.computationIds.length > 0 : ev.length > 0;
      out.push(
        recommendation(
          numeric ? 'CLARIFY_NUMERICAL_SCOPE' : 'ADD_QUALIFICATION_OR_CONTEXT',
          claim,
          a,
          ev,
          [f.id],
          {
            ...(grounded && f.clarification ? { suggestedWording: f.clarification } : {}),
            uncertainty: f.uncertainty.map((u) => u.message.slice(0, 400)),
          },
          states,
        ),
      );
    }
  }
  // One recommendation per id.
  return [...new Map(out.map((r) => [r.id, r])).values()];
}
