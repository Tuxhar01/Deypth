import type { LensAnalysis } from '@ghostwriter/core';
import type { InvestigationResponse } from './api-types';

/**
 * Phase 11: differences between an original investigation and a manual rerun of the same input.
 * Claims are matched only when their normalized wording is identical and unique on both sides;
 * every other claim stays unmatched (unresolved). A difference shows that the evaluated evidence
 * or the assessment changed between runs. It never shows that a real-world fact changed: search
 * results, available sources and provider behaviour vary between runs.
 */

export const VERSION_DIFF_NOTICE =
  'Differences reflect what each run retrieved and evaluated. Changed search results, sources or provider behaviour can change an assessment; a difference does not establish that any real-world fact changed.';

export interface ClaimChange {
  claimText: string;
  before: string;
  after: string;
  changed: boolean;
  citationsAdded: Array<{ sourceUrl: string; quotation: string }>;
  citationsRemoved: Array<{ sourceUrl: string; quotation: string }>;
}

export interface VersionDiff {
  matchedClaims: ClaimChange[];
  /** Claims that could not be matched one-to-one by identical wording. Not compared. */
  unmatchedOriginal: string[];
  unmatchedRerun: string[];
  lens: { added: string[]; removed: string[] };
  coverage: {
    before: { evaluatedSources: number; discoveredSources: number; complete: boolean | null };
    after: { evaluatedSources: number; discoveredSources: number; complete: boolean | null };
  };
  status: { before: string; after: string };
  notice: string;
}

const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim();

function unique(
  report: InvestigationResponse,
): Map<string, InvestigationResponse['claims'][number]> {
  const counts = new Map<string, number>();
  for (const c of report.claims)
    counts.set(norm(c.claimText), (counts.get(norm(c.claimText)) ?? 0) + 1);
  return new Map(
    report.claims
      .filter((c) => counts.get(norm(c.claimText)) === 1)
      .map((c) => [norm(c.claimText), c]),
  );
}

const citeKey = (c: { sourceUrl: string; quotation: string }) =>
  `${c.sourceUrl}\u0000${c.quotation}`;

function coverage(r: InvestigationResponse) {
  return {
    evaluatedSources: r.evidenceCoverage?.evaluatedSources ?? 0,
    discoveredSources: r.evidenceCoverage?.totalDiscoveredSources ?? 0,
    complete: r.evidenceCoverage?.isComplete ?? null,
  };
}

const lensKeys = (l: LensAnalysis | null) =>
  (l?.findings ?? []).map(
    (f) => `${f.category} (${f.status.toLowerCase()}): ${f.explanation.slice(0, 200)}`,
  );

export function diffVersions(
  original: InvestigationResponse,
  rerun: InvestigationResponse,
  originalLens: LensAnalysis | null,
  rerunLens: LensAnalysis | null,
): VersionDiff {
  const a = unique(original);
  const b = unique(rerun);
  const matchedClaims: ClaimChange[] = [];
  for (const [key, ca] of a) {
    const cb = b.get(key);
    if (!cb) continue;
    const before = original.citations
      .filter((x) => x.claimId === ca.id)
      .map((x) => ({ sourceUrl: x.sourceUrl, quotation: x.quotation }));
    const after = rerun.citations
      .filter((x) => x.claimId === cb.id)
      .map((x) => ({ sourceUrl: x.sourceUrl, quotation: x.quotation }));
    const beforeKeys = new Set(before.map(citeKey));
    const afterKeys = new Set(after.map(citeKey));
    matchedClaims.push({
      claimText: ca.claimText,
      before: ca.factualStatus,
      after: cb.factualStatus,
      changed: ca.factualStatus !== cb.factualStatus,
      citationsAdded: after.filter((x) => !beforeKeys.has(citeKey(x))),
      citationsRemoved: before.filter((x) => !afterKeys.has(citeKey(x))),
    });
  }
  const matchedA = new Set(matchedClaims.map((m) => norm(m.claimText)));
  const la = lensKeys(originalLens);
  const lb = lensKeys(rerunLens);
  return {
    matchedClaims,
    unmatchedOriginal: original.claims
      .filter((c) => !matchedA.has(norm(c.claimText)))
      .map((c) => c.claimText),
    unmatchedRerun: rerun.claims
      .filter((c) => !matchedA.has(norm(c.claimText)))
      .map((c) => c.claimText),
    lens: { added: lb.filter((k) => !la.includes(k)), removed: la.filter((k) => !lb.includes(k)) },
    coverage: { before: coverage(original), after: coverage(rerun) },
    status: { before: original.status, after: rerun.status },
    notice: VERSION_DIFF_NOTICE,
  };
}
