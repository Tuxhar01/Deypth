import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMPARISON_FIXTURES,
  DATASET_STATUS,
  E2E_CASES,
  FRAMING_FIXTURES,
  HELD_OUT_DIGEST,
  computeHeldOutDigest,
} from '../packages/evaluation/src';
import { auditDatasets, renderOwnerReview } from '../scripts/lib/dataset-audit';

describe('Phase 5B.1 dataset audit', () => {
  it('reports without changing any item: held-out cases are still frozen and labels still pending', () => {
    const before = JSON.stringify([E2E_CASES, COMPARISON_FIXTURES, FRAMING_FIXTURES]);
    auditDatasets();
    renderOwnerReview();
    expect(JSON.stringify([E2E_CASES, COMPARISON_FIXTURES, FRAMING_FIXTURES])).toBe(before);
    expect(computeHeldOutDigest()).toBe(HELD_OUT_DIGEST);
    expect(DATASET_STATUS).toBe('DRAFT_PENDING_OWNER_REVIEW');
  });

  it('finds the known development and held-out overlap', () => {
    const a1 = auditDatasets().find((f) => f.id === 'A1')!;
    expect(a1.severity).toBe('HIGH');
    // The same Apollo 11 and WHO statements are in both splits.
    expect(a1.items).toEqual(expect.arrayContaining(['acc-02-apollo-1969', 'out-02-model-down-b']));
    expect(a1.items).toEqual(
      expect.arrayContaining(['acc-04-who-1948', 'cmp-13-support-held-out']),
    );
  });

  it('notes that injections are decided by the source policy, not by the model', () => {
    const a7 = auditDatasets().find((f) => f.id === 'A7')!;
    expect(a7.severity).toBe('HIGH');
    expect(a7.items).toEqual(
      expect.arrayContaining(['inj-01-blog-injection-with-official', 'inj-02-blog-injection-only']),
    );
  });

  it('confirms every definitive label has a source with the matching stance', () => {
    const a4 = auditDatasets().find((f) => f.id === 'A4')!;
    expect(a4.items).toEqual([]);
  });

  it('the committed owner-review document is up to date and says it is pending review', () => {
    const file = path.resolve(__dirname, '../docs/evaluation-owner-review.md');
    const committed = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    expect(committed).toBe(renderOwnerReview());
    expect(committed).toContain('DRAFT_PENDING_OWNER_REVIEW');
    for (const c of E2E_CASES) expect(committed).toContain(`| ${c.id} |`);
    for (const f of COMPARISON_FIXTURES) expect(committed).toContain(`| ${f.id} |`);
  });
});
