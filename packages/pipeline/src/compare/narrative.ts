import {
  stableHash,
  type CompareClaim,
  type CompareSpan,
  type CrossDocRelationship,
  type NarrativeObservation,
} from '@ghostwriter/core';
import { hasConsequenceWording } from './features';

/**
 * Narrative observations: differences in how documents present information, each linked to the
 * spans it was drawn from. They are deterministic readings of the stated wording and of the
 * relationships already classified. There is no intent, bias, ideology or manipulation category,
 * no score and no percentage. A document not mentioning something is reported only as "present
 * in one selection, not identified in another", with the limits of that reading, never as an
 * omission.
 */

export interface NarrativeInput {
  claims: CompareClaim[];
  relationships: CrossDocRelationship[];
  /** Relationships between a heading claim and a body claim of the same document. */
  headlineRelationships: CrossDocRelationship[];
  /** Document ids whose extraction completed. */
  completeDocuments: Set<string>;
  /** Claim id pairs dropped by the candidate cap (unordered key "a|b"). */
  omittedPairs: Set<string>;
  /** Claim ids that took part in any candidate pair. */
  candidateClaimIds: Map<string, Set<string>>;
  documentLabel: (documentId: string) => string;
  maxAbsenceObservations: number;
}

const key = (a: string, b: string) => [a, b].sort().join('|');

function observation(
  kind: NarrativeObservation['kind'],
  fields: Omit<NarrativeObservation, 'id' | 'kind'>,
): NarrativeObservation {
  return {
    id: `cn-${stableHash([kind, ...fields.claimIds, ...fields.relationshipIds], 16)}`,
    kind,
    ...fields,
  };
}

export const MAX_NARRATIVE_OBSERVATIONS = 60;

export interface NarrativeResult {
  observations: NarrativeObservation[];
  /** Eligible observations not reported because a cap was reached. Disclosed, never silent. */
  omitted: number;
}

export function buildNarrativeObservations(input: NarrativeInput): NarrativeResult {
  const out: NarrativeObservation[] = [];
  let omittedAbsences = 0;
  const claimById = new Map(input.claims.map((c) => [c.id, c]));
  const spansOf = (r: CrossDocRelationship): CompareSpan[] => r.spans.slice(0, 4);

  const docPeriods = new Map<string, Set<string>>();
  for (const c of input.claims) {
    if (c.scope.TIME_PERIOD) {
      const set = docPeriods.get(c.documentId) ?? new Set<string>();
      set.add(c.scope.TIME_PERIOD);
      docPeriods.set(c.documentId, set);
    }
  }
  const seenPresentation = new Set<string>();

  for (const r of input.relationships) {
    if (r.spans.length < 2) continue;
    const [a, b] = r.claimIds.map((id) => claimById.get(id));
    if (!a || !b) continue;
    const label = (c: CompareClaim) => input.documentLabel(c.documentId);
    const base = {
      documentIds: [...r.documentIds],
      claimIds: [...r.claimIds],
      spans: spansOf(r),
      relationshipIds: [r.id],
    };
    if (
      (r.type === 'COMPATIBLE' || r.type === 'EQUIVALENT') &&
      r.numerical &&
      (r.numerical.method === 'RELATIVE_CHANGE' || r.numerical.method === 'PERCENTAGE_POINT_CHANGE')
    ) {
      const relClaimId = r.numerical.operands[r.numerical.operands.length - 1]!.claimId;
      const rel = claimById.get(relClaimId)!;
      const lvl = rel.id === a.id ? b : a;
      out.push(
        observation('RELATIVE_VS_ABSOLUTE_EMPHASIS', {
          ...base,
          explanation: `${label(rel)} states the change as a ${r.numerical.method === 'RELATIVE_CHANGE' ? 'relative percentage' : 'change in percentage points'}; ${label(lvl)} states the levels. The figures are compatible (${r.numerical.result}); the presentation differs.`,
          epistemic: 'COMPUTED',
          level: 'PRESENTATION_DIFFERENCE',
          uncertainty: r.uncertainty.slice(0, 3),
        }),
      );
    }
    if (r.type === 'TEMPORAL_DIFFERENCE') {
      const pa = a.scope.TIME_PERIOD;
      const pb = b.scope.TIME_PERIOD;
      // Suppress document-level time-window warning when both documents already cover both periods.
      if (
        pa &&
        pb &&
        docPeriods.get(b.documentId)?.has(pa) &&
        docPeriods.get(a.documentId)?.has(pb)
      ) {
        continue;
      }
      const changeBoth =
        /\bfrom\b/i.test(a.span?.quote ?? '') && /\bfrom\b/i.test(b.span?.quote ?? '');
      const kind = changeBoth ? 'DIFFERENT_BASELINE' : 'DIFFERENT_TIME_WINDOW';
      const dedupKey = `${kind}:${[...r.documentIds].sort().join('|')}:${[pa ?? '', pb ?? ''].sort().join('|')}`;
      if (seenPresentation.has(dedupKey)) continue;
      seenPresentation.add(dedupKey);
      out.push(
        observation(kind, {
          ...base,
          explanation: `${label(a)} refers to ${pa ?? 'an unstated period'}; ${label(b)} refers to ${pb ?? 'an unstated period'}. ${changeBoth ? 'The changes are measured from different starting points.' : 'They describe different time windows.'}`,
          epistemic: 'OBSERVED',
          level: 'PRESENTATION_DIFFERENCE',
          uncertainty: [],
        }),
      );
    }
    if (
      r.type === 'SCOPE_DIFFERENCE' &&
      (r.scopeComparison.POPULATION === 'DIFFERENT' || r.scopeComparison.GEOGRAPHY === 'DIFFERENT')
    ) {
      out.push(
        observation('DIFFERENT_POPULATION', {
          ...base,
          explanation: `The documents describe different ${r.scopeComparison.POPULATION === 'DIFFERENT' ? 'populations' : 'places'} (${a.scope.POPULATION ?? a.scope.GEOGRAPHY ?? '?'} / ${b.scope.POPULATION ?? b.scope.GEOGRAPHY ?? '?'}).`,
          epistemic: 'OBSERVED',
          level: 'PRESENTATION_DIFFERENCE',
          uncertainty: [],
        }),
      );
    }
    if (r.type === 'QUALIFICATION') {
      out.push(
        observation('ADDITIONAL_QUALIFICATION', {
          ...base,
          explanation: `One document qualifies an assertion the other states without that qualification. Its materiality is not assessed here; a material omission can only be established through eligible external evidence.`,
          epistemic: 'OBSERVED',
          level: 'PRESENTATION_DIFFERENCE',
          uncertainty: [],
        }),
      );
    }
    if (r.type === 'DIFFERENT_ATTRIBUTION') {
      out.push(
        observation('ATTRIBUTION_DIFFERENCE', {
          ...base,
          explanation: r.explanation,
          epistemic: 'OBSERVED',
          level: 'PRESENTATION_DIFFERENCE',
          uncertainty: r.uncertainty.slice(0, 2),
        }),
      );
    }
    if (r.type === 'EQUIVALENT' || r.type === 'COMPATIBLE') {
      const ca = hasConsequenceWording(a.span?.quote ?? a.text);
      const cb = hasConsequenceWording(b.span?.quote ?? b.text);
      if (ca !== cb) {
        const withIt = ca ? a : b;
        const without = ca ? b : a;
        out.push(
          observation('CONSEQUENCE_EMPHASIS', {
            ...base,
            explanation: `${label(withIt)} presents the shared assertion with cause or consequence wording; ${label(without)} does not. Causation is not evaluated.`,
            epistemic: 'OBSERVED',
            level: 'PRESENTATION_DIFFERENCE',
            uncertainty: [
              {
                code: 'CAUSATION_NOT_EVALUATED',
                message: 'Whether the stated cause or consequence holds is not assessed.',
              },
            ],
          }),
        );
      }
    }
  }

  for (const r of input.headlineRelationships) {
    if (r.spans.length < 2) continue;
    out.push(
      observation('HEADLINE_VS_BODY', {
        documentIds: [r.documentIds[0]],
        claimIds: [...r.claimIds],
        spans: r.spans.slice(0, 2),
        relationshipIds: [r.id],
        explanation:
          `Within ${input.documentLabel(r.documentIds[0])}, a heading and the body differ: ${r.type.replace(/_/g, ' ').toLowerCase()}. ${r.explanation}`.slice(
            0,
            800,
          ),
        epistemic: r.epistemic,
        level: 'PRESENTATION_DIFFERENCE',
        uncertainty: r.uncertainty.slice(0, 3),
      }),
    );
  }

  // Context present in one selection, not identified in another.
  let absences = 0;
  const related = new Map<string, Set<string>>();

  for (const r of input.relationships) {
    for (const [x, y] of [r.claimIds, [r.claimIds[1], r.claimIds[0]]] as const) {
      const other = claimById.get(y);
      if (!other) continue;
      const set = related.get(x) ?? new Set<string>();
      set.add(other.documentId);
      related.set(x, set);
    }
  }
  const documents = [...new Set(input.claims.map((c) => c.documentId))];
  for (const c of input.claims) {
    if (!c.located || !c.span || c.modality !== 'FACTUAL') continue;
    const missingIn = documents.filter(
      (d) =>
        d !== c.documentId &&
        input.completeDocuments.has(d) &&
        !(related.get(c.id)?.has(d) ?? false) &&
        !(input.candidateClaimIds.get(c.id)?.has(d) ?? false) &&
        !input.claims.some((o) => o.documentId === d && input.omittedPairs.has(key(c.id, o.id))),
    );
    if (missingIn.length === 0) continue;
    if (absences >= input.maxAbsenceObservations) {
      omittedAbsences++;
      continue;
    }
    absences++;
    out.push(
      observation('CONTEXT_PRESENT_IN_ONE', {
        documentIds: [c.documentId, ...missingIn].slice(0, 4),
        claimIds: [c.id],
        spans: [c.span],
        relationshipIds: [],
        explanation: `${input.documentLabel(c.documentId)} states this; no corresponding claim was identified in the selected content of ${missingIn.map(input.documentLabel).join(', ')}.`,
        epistemic: 'OBSERVED',
        level: 'PRESENT_NOT_IDENTIFIED',
        uncertainty: [
          {
            code: 'NOT_AN_OMISSION_FINDING',
            message:
              'Only the selected content was read, claims were matched by deterministic wording overlap that can miss paraphrases, and unselected parts were not examined. This is not a finding that anything was omitted or that the omission is misleading.',
          },
        ],
      }),
    );
  }
  const unique = [...new Map(out.map((o) => [o.id, o])).values()];
  return {
    observations: unique.slice(0, MAX_NARRATIVE_OBSERVATIONS),
    omitted: omittedAbsences + Math.max(0, unique.length - MAX_NARRATIVE_OBSERVATIONS),
  };
}
