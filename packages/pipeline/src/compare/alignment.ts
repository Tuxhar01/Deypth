import { stableHash, type CompareCandidate } from '@ghostwriter/core';
import { containment, jaccard, type ClaimFeatures } from './features';

/** A claim as the Compare stage works with it: identity, document, features. */
export interface AlignableClaim {
  id: string;
  documentId: string;
  /** Document slot order, for deterministic ordering. */
  position: number;
  /** Order of the claim within its document. */
  index: number;
  located: boolean;
  features: ClaimFeatures;
}

/** Pairs below this score are not candidates. Chosen on the development split only. */
export const CANDIDATE_SCORE_FLOOR = 0.15;

export interface CandidateGeneration {
  /** Every cross-document pair of located claims that was scored. */
  scored: number;
  /** Pairs at or above the floor, ranked. */
  ranked: CompareCandidate[];
  /** The ranked pairs kept (at most the cap). */
  kept: CompareCandidate[];
  /** Ranked pairs dropped by the cap. Disclosed, and their cells are NOT_EVALUATED. */
  omitted: CompareCandidate[];
}

function overlap(a: string[], b: string[]): boolean {
  const s = new Set(a);
  return b.some((x) => s.has(x));
}

/**
 * Deterministic candidate scoring. Signals: content-word overlap after light stemming and
 * change-verb normalization (so "fell" and "decreased" agree), containment of one claim's words
 * in the other's, shared capitalized entities, shared metric words, shared years and shared
 * quantity dimensions. No embedding or model is used. Similar wording only makes a pair a
 * candidate; it never establishes agreement.
 */
export function scorePair(
  a: ClaimFeatures,
  b: ClaimFeatures,
): { score: number; signals: string[] } {
  const signals: string[] = [];
  const j = jaccard(a.tokens, b.tokens);
  let score = 0.6 * j;
  if (j > 0) signals.push(`WORD_OVERLAP_${Math.round(j * 100)}`);
  const c = Math.max(containment(a.tokens, b.tokens), containment(b.tokens, a.tokens));
  if (c >= 0.6) {
    score += 0.1;
    signals.push('CONTAINMENT');
  }
  if (a.entities.length > 0 && overlap(a.entities, b.entities)) {
    score += 0.15;
    signals.push('SHARED_ENTITY');
  }
  if (a.geography.length > 0 && overlap(a.geography, b.geography)) {
    score += 0.05;
    signals.push('SHARED_GEOGRAPHY');
  }
  const ma = a.scope.METRIC?.split('; ') ?? [];
  const mb = b.scope.METRIC?.split('; ') ?? [];
  if (ma.length > 0 && overlap(ma, mb)) {
    score += 0.1;
    signals.push('SHARED_METRIC');
  }
  if (a.years.length > 0 && overlap(a.years.map(String), b.years.map(String))) {
    const compatiblePeriod =
      !a.scope.TIME_PERIOD || !b.scope.TIME_PERIOD || a.scope.TIME_PERIOD === b.scope.TIME_PERIOD;
    score += compatiblePeriod ? 0.05 : 0.01;
    signals.push('SHARED_YEAR');
  }
  const da = a.quantities.map((q) => q.dimension);
  const db = b.quantities.map((q) => q.dimension);
  if (da.length > 0 && overlap(da, db)) {
    score += da.some((d) => d !== 'count' && db.includes(d)) ? 0.1 : 0.05;
    signals.push('SHARED_QUANTITY_DIMENSION');
  }
  if (
    a.assertionKind === b.assertionKind &&
    (a.assertionKind === 'POINT_IN_TIME' || a.assertionKind === 'CHANGE_OVER_TIME')
  ) {
    score += 0.08;
    signals.push(`SAME_ASSERTION_KIND_${a.assertionKind}`);
  } else if (
    (a.assertionKind === 'POINT_IN_TIME' && b.assertionKind === 'CHANGE_OVER_TIME') ||
    (a.assertionKind === 'CHANGE_OVER_TIME' && b.assertionKind === 'POINT_IN_TIME')
  ) {
    // Keep point-in-time claims aligned with point-in-time claims ahead of multi-period changes.
    score = Math.max(0, score - 0.18);
    signals.push('ASSERTION_KIND_MISMATCH');
  }
  return { score: Math.min(1, Math.round(score * 1000) / 1000), signals };
}

export function candidateId(a: string, b: string): string {
  return `cp-${stableHash([a, b].sort(), 16)}`;
}

/** Scores every cross-document pair of located claims and keeps the best `cap`, deterministically. */
export function generateCandidates(claims: AlignableClaim[], cap: number): CandidateGeneration {
  const located = claims.filter((c) => c.located);
  const ranked: Array<CompareCandidate & { order: string }> = [];
  let scored = 0;
  for (let i = 0; i < located.length; i++) {
    for (let k = i + 1; k < located.length; k++) {
      const a = located[i]!;
      const b = located[k]!;
      if (a.documentId === b.documentId) continue;
      scored++;
      const [first, second] =
        a.position < b.position || (a.position === b.position && a.index <= b.index)
          ? [a, b]
          : [b, a];
      const { score, signals } = scorePair(first.features, second.features);
      if (score < CANDIDATE_SCORE_FLOOR) continue;
      ranked.push({
        id: candidateId(first.id, second.id),
        claimIds: [first.id, second.id],
        score,
        signals: signals.slice(0, 10),
        order: `${first.position}.${String(first.index).padStart(3, '0')}.${second.position}.${String(second.index).padStart(3, '0')}`,
      });
    }
  }
  ranked.sort((x, y) => y.score - x.score || x.order.localeCompare(y.order));
  const clean = ranked.map(({ order: _o, ...rest }) => {
    void _o;
    return rest;
  });
  return { scored, ranked: clean, kept: clean.slice(0, cap), omitted: clean.slice(cap) };
}
