import {
  lensCapabilities,
  type ChallengeResult,
  type CounterevidenceRelation,
  type EpistemicClass,
  type LensAnalysis,
  type LensCapabilities,
  type LensFinding,
  type SourceLineageAnalysis,
} from '@ghostwriter/core';

/** Labels shared by the UI and the clipboard text, so they cannot disagree. */

export const EPISTEMIC_LABEL: Record<EpistemicClass, string> = {
  OBSERVED: 'Observed',
  DOCUMENT_ASSERTED: 'Asserted by the document',
  SOURCE_ATTRIBUTED: 'Attributed to a source',
  COMPUTED: 'Computed',
  MODEL_INFERRED: 'Model-inferred',
  UNRESOLVED: 'Unresolved',
};

export const LENS_CATEGORY_LABEL: Record<LensFinding['category'], string> = {
  MISSING_DENOMINATOR: 'Missing denominator or base rate',
  MISSING_BASELINE: 'Missing comparison baseline',
  SELECTIVE_TIMEFRAME: 'Selective timeframe',
  SCOPE_MISMATCH: 'Population or geographic scope mismatch',
  ABSOLUTE_VS_RELATIVE: 'Absolute versus relative change',
  PERCENTAGE_POINT_CONFUSION: 'Percentage versus percentage-point confusion',
  NOMINAL_VS_REAL: 'Nominal versus inflation-adjusted values',
  CORRELATION_AS_CAUSATION: 'Correlation presented as causation',
  OMITTED_QUALIFICATION: 'Materially omitted qualification',
  SELECTIVE_EVIDENCE: 'Selective presentation of evidence',
  MISLEADING_QUOTATION_CONTEXT: 'Misleading quotation context',
  UNSUPPORTED_GENERALIZATION: 'Unsupported generalization',
  UNREPRESENTATIVE_EXAMPLE: 'Unrepresentative example',
  AMBIGUOUS_DEFINITION: 'Ambiguous definition or measurement',
};

export const CHALLENGE_OUTCOME_LABEL: Record<ChallengeResult['outcome'], string> = {
  MATERIAL_COUNTEREVIDENCE_IDENTIFIED: 'Material counterevidence identified',
  MATERIAL_QUALIFICATION_IDENTIFIED: 'Material qualification identified',
  CONFLICTING_ELIGIBLE_EVIDENCE: 'Conflicting eligible evidence',
  NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE:
    'No material counterevidence identified within the searched scope',
  INSUFFICIENT_EVIDENCE: 'Insufficient evidence',
  INCOMPLETE_EXECUTION: 'Incomplete execution',
};

export const RELATION_LABEL: Record<CounterevidenceRelation, string> = {
  GENUINE_CONTRADICTION: 'Contradicts the claim',
  SCOPE_MISMATCH: 'Different scope (not a contradiction)',
  METHODOLOGICAL_DISAGREEMENT: 'Different measurement method',
  DIFFERENT_PERIOD: 'Different period',
  MATERIAL_QUALIFICATION: 'Material qualification',
  UNRESOLVED_CONFLICT: 'Unresolved conflict',
  UNSUPPORTED_OBJECTION: 'Unsupported objection (no weight)',
  SUPPORTS_ORIGINAL: 'Supports the claim',
  NOT_RELEVANT: 'Not relevant',
  NOT_COMPARED: 'Not compared (limit)',
};

/**
 * Category support groups, shared by the UI and the clipboard. Uses the support stored with the
 * Lens, or the current support for a Lens built before it was recorded.
 */
export function lensCapabilityGroups(
  lens: LensAnalysis,
): Array<{ key: keyof LensCapabilities; heading: string; categories: string[] }> {
  const caps = lens.capabilities ?? lensCapabilities();
  return [
    {
      key: 'establishable',
      heading: 'Can be established (verified framing evidence or computation)',
      categories: caps.establishable.map((c) => LENS_CATEGORY_LABEL[c]),
    },
    {
      key: 'questionOnly',
      heading: 'Raised only as unresolved questions, never as findings',
      categories: caps.questionOnly.map((c) => LENS_CATEGORY_LABEL[c]),
    },
    {
      key: 'notAnalyzed',
      heading:
        'Not analyzed in this version (no detector; the absence of a finding says nothing about these)',
      categories: caps.notAnalyzed.map((c) => LENS_CATEGORY_LABEL[c]),
    },
  ];
}

export function lensLines(lens: LensAnalysis): string[] {
  const lines = [`Lens: ${lens.notice}`];
  for (const g of lensCapabilityGroups(lens)) {
    if (g.categories.length > 0)
      lines.push(`Lens Categories, ${g.heading}: ${g.categories.join('; ')}`);
  }
  for (const f of lens.findings) {
    const kind = f.status === 'ESTABLISHED' ? 'Finding' : 'Question (not a finding)';
    lines.push(
      `Lens ${kind} [${LENS_CATEGORY_LABEL[f.category]}; ${EPISTEMIC_LABEL[f.epistemic]}]: ${f.explanation}`,
    );
    for (const e of f.evidence.slice(0, 3)) {
      lines.push(`  Verified passage (containment only, not proof of support): "${e.quotation}"`);
    }
    if (f.status === 'ESTABLISHED' && f.clarification)
      lines.push(`  Suggested clarification: ${f.clarification}`);
  }
  for (const c of lens.computations) {
    lines.push(
      `Lens Computation (${c.method}): ${c.explanation} Assumes: ${c.assumptions.join(' ')}`,
    );
  }
  for (const l of lens.coverage.limitations) lines.push(`Lens Limitation: ${l}`);
  return lines;
}

export function lineageLines(
  lineage: SourceLineageAnalysis,
  titleOf: (id: string) => string,
): string[] {
  const lines: string[] = [];
  for (const p of lineage.pairs) {
    lines.push(
      `Possible shared origin (signal only, not established dependence): ${titleOf(p.sourceIds[0])} / ${titleOf(p.sourceIds[1])} [${p.signals.map((s) => s.kind).join(', ')}]`,
    );
  }
  return lines;
}

export function challengeLines(r: ChallengeResult): string[] {
  const lines = [
    `Challenge (${r.request.mode}) of claim: "${r.target.claimText}"`,
    `Challenge Outcome: ${CHALLENGE_OUTCOME_LABEL[r.outcome]}`,
    `Original Assessment (unchanged): ${r.originalAssessment.factualStatus}`,
    `Evidence Policy over all evidence: ${r.combinedPolicyOutcome} (${r.combinedPolicyReason})`,
  ];
  if (r.proposedAssessment) {
    lines.push(
      `Proposed Assessment (a proposal; the original result is unchanged): ${r.proposedAssessment.factualStatus}`,
    );
  }
  lines.push(`Summary: ${r.summary}`);
  for (const s of r.sources) {
    lines.push(
      `Source: ${s.title} (${s.trustTier}; ${s.eligible ? 'eligible' : 'not eligible'}): ${RELATION_LABEL[s.relation]}`,
    );
  }
  for (const p of r.passages.slice(0, 10)) {
    lines.push(`  Verified passage [${p.stance}]: "${p.quotation}"`);
  }
  for (const a of r.alternativeExplanations) {
    lines.push(`Alternative explanation (model-inferred, ${a.status}): ${a.text}`);
  }
  for (const q of r.unresolvedQuestions) lines.push(`Unresolved: ${q}`);
  lines.push(
    `Coverage: ${r.coverage.queriesRun} queries, ${r.coverage.snapshotsFetched} new and ${r.coverage.snapshotsReused} reused snapshots, ${r.coverage.comparisonsRun} comparisons; ${r.coverage.complete ? 'complete within limits' : 'incomplete'}.`,
  );
  lines.push(
    `Resources: ${r.resources.modelRequests} model request(s) of ${r.resources.reservedModelRequests} reserved, ${r.resources.searchRequests} search request(s).`,
  );
  return lines;
}
