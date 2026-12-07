import { describe, expect, it } from 'vitest';
import type { InvestigationResponse } from '../src/lib/api-types';
import { diffVersions, VERSION_DIFF_NOTICE } from '../src/lib/version-diff';

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

function report(
  claims: Array<[string, string]>,
  cites: Array<[number, string]> = [],
): InvestigationResponse {
  const list = claims.map(([text, status]) => ({
    id: id(),
    claimText: text,
    factualStatus: status,
  }));
  return {
    status: 'COMPLETED',
    claims: list,
    citations: cites.map(([i, q]) => ({
      claimId: list[i]!.id,
      sourceUrl: 'https://a.example.org',
      quotation: q,
    })),
    evidenceCoverage: { evaluatedSources: 2, totalDiscoveredSources: 3, isComplete: true },
  } as unknown as InvestigationResponse;
}

describe('version differences', () => {
  it('matches identical wording one-to-one, reports changes, and leaves the rest unmatched', () => {
    const before = report(
      [
        ['Exports rose 4% in 2024.', 'FACTUALLY_ACCURATE'],
        ['The plant closed.', 'UNVERIFIABLE'],
        ['The plant closed.', 'UNVERIFIABLE'],
        ['Only in the original.', 'UNVERIFIABLE'],
      ],
      [[0, 'Exports rose by 4 percent.']],
    );
    const after = report(
      [
        ['exports  rose 4% in 2024.', 'UNVERIFIABLE'],
        ['The plant closed.', 'FACTUALLY_ACCURATE'],
        ['Reworded: the factory shut.', 'FACTUALLY_ACCURATE'],
      ],
      [],
    );
    const d = diffVersions(before, after, null, null);
    expect(d.matchedClaims).toHaveLength(1);
    expect(d.matchedClaims[0]).toMatchObject({
      before: 'FACTUALLY_ACCURATE',
      after: 'UNVERIFIABLE',
      changed: true,
    });
    expect(d.matchedClaims[0]!.citationsRemoved).toEqual([
      { sourceUrl: 'https://a.example.org', quotation: 'Exports rose by 4 percent.' },
    ]);
    // A duplicated claim is an uncertain match: it stays unmatched on both sides.
    expect(d.unmatchedOriginal).toEqual([
      'The plant closed.',
      'The plant closed.',
      'Only in the original.',
    ]);
    expect(d.unmatchedRerun).toEqual(['The plant closed.', 'Reworded: the factory shut.']);
    expect(d.notice).toBe(VERSION_DIFF_NOTICE);
    expect(d.notice).toMatch(/does not establish that any real-world fact changed/);
  });
});
