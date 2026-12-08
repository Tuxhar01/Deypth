import type {
  CompareReport,
  CompareVerification,
  CrossDocRelationType,
  ExternalVerificationStatus,
  MatrixCellStatus,
  NarrativeObservation,
} from '@ghostwriter/core';
import { EPISTEMIC_LABEL } from './analysis-format';

/** Labels shared by the Compare UI and its clipboard text, so they cannot disagree. */

export const RELATION_TYPE_LABEL: Record<CrossDocRelationType, string> = {
  EQUIVALENT: 'Equivalent assertions',
  COMPATIBLE: 'Compatible assertions',
  DIRECT_CONTRADICTION: 'Direct contradiction',
  NUMERICAL_INCONSISTENCY: 'Numerical inconsistency',
  SCOPE_DIFFERENCE: 'Different scope (not a contradiction)',
  TEMPORAL_DIFFERENCE: 'Different period (not a contradiction)',
  DEFINITION_DIFFERENCE: 'Different definition or method (not a contradiction)',
  QUALIFICATION: 'Qualification (materiality not assessed)',
  ADDITIONAL_CONTEXT: 'Additional context',
  DIFFERENT_ATTRIBUTION: 'Different attribution (reporting is not endorsing)',
  DIFFERENT_MODALITY: 'Different modality (not compared as fact)',
  UNRESOLVED: 'Unresolved',
};

export const CELL_LABEL: Record<MatrixCellStatus, string> = {
  ASSERTED: 'Stated here',
  EQUIVALENT_OR_COMPATIBLE: 'Equivalent or compatible',
  CONTRADICTORY: 'Contradictory',
  QUALIFICATION: 'Qualification or added context',
  DIFFERENT_SCOPE: 'Different scope',
  NOT_IDENTIFIED_IN_SELECTED_CONTENT: 'Not identified in the selected content',
  UNRESOLVED: 'Unresolved',
  NOT_EVALUATED: 'Not evaluated',
};

export const VERIFICATION_LABEL: Record<ExternalVerificationStatus, string> = {
  NOT_EXTERNALLY_VERIFIED: 'Not externally verified',
  VERIFICATION_QUEUED: 'Verification queued',
  VERIFICATION_IN_PROGRESS: 'Verification in progress',
  VERIFIED_ASSESSMENT_AVAILABLE: 'Verified assessment available',
  INSUFFICIENT_EVIDENCE: 'Insufficient evidence',
  CONFLICTING_EVIDENCE: 'Conflicting evidence',
  INCOMPLETE_VERIFICATION: 'Incomplete verification',
};

export const NARRATIVE_LABEL: Record<NarrativeObservation['kind'], string> = {
  RELATIVE_VS_ABSOLUTE_EMPHASIS: 'Relative versus absolute presentation',
  DIFFERENT_BASELINE: 'Different baseline',
  ADDITIONAL_QUALIFICATION: 'Additional qualification',
  DIFFERENT_TIME_WINDOW: 'Different time window',
  DIFFERENT_POPULATION: 'Different population or place',
  HEADLINE_VS_BODY: 'Heading differs from body',
  ATTRIBUTION_DIFFERENCE: 'Attribution difference',
  CONSEQUENCE_EMPHASIS: 'Cause or consequence wording on one side',
  CONTEXT_PRESENT_IN_ONE: 'Present in one selection, not identified in another',
};

export const DISAGREEMENT_TYPES: ReadonlySet<CrossDocRelationType> = new Set([
  'DIRECT_CONTRADICTION',
  'NUMERICAL_INCONSISTENCY',
  'SCOPE_DIFFERENCE',
  'TEMPORAL_DIFFERENCE',
  'DEFINITION_DIFFERENCE',
  'QUALIFICATION',
  'DIFFERENT_ATTRIBUTION',
  'DIFFERENT_MODALITY',
  'UNRESOLVED',
]);

/** Verification status of a claim: the newest linked verification that includes it. */
export function claimVerificationStatus(
  claimId: string,
  verifications: CompareVerification[],
): ExternalVerificationStatus {
  return (
    verifications.find((v) => v.claimIds.includes(claimId))?.status ?? 'NOT_EXTERNALLY_VERIFIED'
  );
}

export function compareLines(
  report: CompareReport,
  verifications: CompareVerification[] = [],
): string[] {
  const label = (id: string) =>
    report.documents.find((d) => d.documentId === id)?.label ?? 'Document';
  const claim = (id: string) => report.claims.find((c) => c.id === id);
  const lines = [
    `Deypth Narrative Compare (${report.version}), ${report.status}`,
    `Summary: ${report.summary}`,
    ...report.documents.map(
      (d, i) =>
        `Document ${i + 1}: ${d.label} (${d.kind}; ${d.provenance.artifactVerification.toLowerCase().replace(/_/g, ' ')}; ${d.selectedChars} of ${d.totalChars} characters selected; extraction ${d.extraction.status.toLowerCase()}, ${d.extraction.claimsKept} claims)`,
    ),
  ];
  for (const r of report.relationships) {
    const [a, b] = r.claimIds.map(claim);
    lines.push(
      `Relationship [${RELATION_TYPE_LABEL[r.type]}; ${EPISTEMIC_LABEL[r.epistemic]}]: ${label(r.documentIds[0])} "${a?.span?.quote ?? a?.text ?? ''}" / ${label(r.documentIds[1])} "${b?.span?.quote ?? b?.text ?? ''}". ${r.explanation}`,
    );
    if (r.numerical) {
      lines.push(
        `  Computation (${r.numerical.method}, ${r.numerical.status}): ${r.numerical.formula} = ${r.numerical.result.replace(/\.$/, '')}. Assumes: ${r.numerical.assumptions.join(' ')}`,
      );
    }
    const status = r.claimIds.map((id) => claimVerificationStatus(id, verifications));
    lines.push(
      `  External verification: ${[...new Set(status.map((s) => VERIFICATION_LABEL[s]))].join('; ')}`,
    );
  }
  for (const n of report.narrative) {
    lines.push(`Narrative [${NARRATIVE_LABEL[n.kind]}]: ${n.explanation}`);
  }
  for (const p of report.lineage.pairs) {
    lines.push(
      `Possible shared origin (signal only, not established dependence): ${label(p.documentIds[0])} / ${label(p.documentIds[1])} [${p.signals.map((s) => s.kind).join(', ')}]`,
    );
  }
  for (const entry of report.lens) {
    for (const k of entry.lens.computations) {
      lines.push(
        `Document calculation (${label(entry.documentId)}, ${k.method}): ${k.explanation}${k.displayResult ? ` [${k.displayResult}]` : ''}. Assumptions: ${k.assumptions.join(' ') || 'none recorded'}`,
      );
    }
  }
  const c = report.coverage;
  lines.push(
    `Coverage: ${c.documentsProcessed} of ${c.documentsSubmitted} documents processed; ${c.claimsKept} claims compared (${c.claimsOmittedByLimit} beyond limits, ${c.claimsUnlocated} not located); ${c.candidatesEvaluated} of ${c.candidatesGenerated} candidate pairs evaluated; ${c.unresolvedRelationships} unresolved; ${c.complete ? 'complete' : 'incomplete'}.`,
  );
  lines.push(
    `Semantic adjudication: ${c.capabilities.semanticAdjudication === 'QUALIFICATION_BLOCKED' ? 'unavailable (qualification-blocked)' : c.capabilities.semanticAdjudication.toLowerCase()}.`,
  );
  for (const l of c.limitations) lines.push(`Limitation: ${l}`);
  for (const nt of report.notices) lines.push(`Notice: ${nt}`);
  lines.push(
    'Agreement between documents does not establish truth. This comparison does not establish which document is correct.',
  );
  return lines;
}
