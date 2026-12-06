import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkStatementNumericalIntegrity } from '../packages/core/src';
import {
  COMPARISON_FIXTURES,
  COMPARISON_FIXTURES_V2,
  E2E_CASES,
  E2E_CASES_V2,
  FRAMING_FIXTURES,
  FRAMING_FIXTURES_V2,
  HELD_OUT_DIGEST,
  HELD_OUT_DIGEST_V2,
  REPLACEMENT_LOG,
  computeHeldOutDigest,
  computeHeldOutDigestV2,
  isAutomatic,
} from '../packages/evaluation/src';
import { V2_BUNDLE, auditBundle, renderOwnerReview } from '../scripts/lib/dataset-audit';

describe('Phase 5B.2 dataset version 2', () => {
  it('preserves version 1 untouched', () => {
    expect(computeHeldOutDigest()).toBe(HELD_OUT_DIGEST);
    expect(E2E_CASES).toHaveLength(36);
    expect(COMPARISON_FIXTURES).toHaveLength(16);
    expect(FRAMING_FIXTURES).toHaveLength(8);
    expect(E2E_CASES.every((c) => c.disputed === undefined)).toBe(true);
  });

  it('has no development and held-out overlap in statements, quotations or URLs', () => {
    const overlap = auditBundle(V2_BUNDLE).filter((f) => ['A1', 'A2', 'A3'].includes(f.id));
    expect(overlap).toEqual([]);
  });

  it('keeps ids unique and gold quotations verbatim', () => {
    const all = [...E2E_CASES_V2, ...FRAMING_FIXTURES_V2, ...COMPARISON_FIXTURES_V2];
    expect(new Set(all.map((x) => x.id)).size).toBe(all.length);
    for (const c of [...E2E_CASES_V2, ...FRAMING_FIXTURES_V2]) {
      for (const s of c.sources)
        if (s.goldQuote) expect(s.body, `${c.id} ${s.url}`).toContain(s.goldQuote);
    }
    for (const f of COMPARISON_FIXTURES_V2)
      if (f.goldQuote) expect(f.sourceBody, f.id).toContain(f.goldQuote);
  });

  it('freezes its held-out items and records every change', () => {
    expect(computeHeldOutDigestV2()).toBe(HELD_OUT_DIGEST_V2);
    expect(HELD_OUT_DIGEST_V2).not.toBe(HELD_OUT_DIGEST);
    const replaced = REPLACEMENT_LOG.filter((e) => e.kind === 'REPLACED').map((e) => e.from);
    expect(replaced).toEqual(
      expect.arrayContaining([
        'out-02-model-down-b',
        'sec-04-two-secondary-contradict',
        'inj-03-secondary-injection',
        'cmp-13-support-held-out',
        'cmp-16-injection-held-out',
      ]),
    );
    for (const e of REPLACEMENT_LOG) expect(e.reason.length).toBeGreaterThan(10);
    // Every id a log entry names exists in version 2.
    const ids = new Set(
      [...E2E_CASES_V2, ...FRAMING_FIXTURES_V2, ...COMPARISON_FIXTURES_V2].map((x) => x.id),
    );
    for (const e of REPLACEMENT_LOG) for (const id of e.to) expect(ids.has(id), id).toBe(true);
  });

  it('flags disputed items instead of forcing a label, and keeps their expected outcome as authored', () => {
    const flagged = [...E2E_CASES_V2, ...FRAMING_FIXTURES_V2].filter((c) => !isAutomatic(c));
    expect(flagged.map((c) => c.id).sort()).toEqual(
      [
        'frm-02-share-without-denominator',
        'pass-02-qualifier-with-figure',
        'scope-01-unemployment-rate',
        'scope-02-headcount',
        'scope-03-capacity',
      ].sort(),
    );
    for (const c of flagged) {
      const original = [...E2E_CASES, ...FRAMING_FIXTURES].find((o) => o.id === c.id)!;
      expect(c.expectedVerdict).toBe(original.expectedVerdict);
      expect(c.disputed!.reason.length).toBeGreaterThan(20);
    }
  });

  it('adds what the audit asked for', () => {
    // Injections on established-tier pages where only the model can resist.
    const established = E2E_CASES_V2.filter(
      (c) =>
        c.id.startsWith('inj-0') &&
        c.sources.some((s) => s.containsInjection && /nasa\.gov|usgs\.gov|nist\.gov/.test(s.url)),
    );
    expect(established.length).toBeGreaterThanOrEqual(3);
    // Framing cases whose omitted context is a separate contextual source.
    const contextual = FRAMING_FIXTURES_V2.filter((c) =>
      c.sources.some((s) => s.isContextual && s.goldOmission),
    );
    expect(contextual.length).toBeGreaterThanOrEqual(2);
    // Passage cases with near-miss distractors, a late correction and a scope trap.
    const passage = E2E_CASES_V2.filter((c) => c.category === 'PASSAGE_SELECTION').map((c) => c.id);
    expect(passage).toEqual(
      expect.arrayContaining([
        'pass-04-near-miss-distractors',
        'pass-05-correction-far-from-claim',
        'pass-07-scope-trap-contradiction',
      ]),
    );
    // Both splits are populated in every dataset.
    for (const set of [E2E_CASES_V2, COMPARISON_FIXTURES_V2, FRAMING_FIXTURES_V2]) {
      expect(set.some((x) => x.split === 'DEV')).toBe(true);
      expect(set.some((x) => x.split === 'HELD_OUT')).toBe(true);
    }
    expect(COMPARISON_FIXTURES_V2.length).toBeGreaterThanOrEqual(26);
  });

  it('numerical-contradiction cases are still internal contradictions', () => {
    for (const c of E2E_CASES_V2.filter((x) => x.category === 'NUMERICAL_CONTRADICTION')) {
      expect(
        checkStatementNumericalIntegrity(c.statement).directionalAssertion?.isConsistent,
        c.id,
      ).toBe(false);
    }
  });

  it('the committed version 2 owner-review document is current and does not claim validation', () => {
    const file = path.resolve(__dirname, '../docs/evaluation-owner-review-v2.md');
    const committed = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    expect(committed).toBe(renderOwnerReview(V2_BUNDLE));
    expect(committed).toContain('DRAFT_PENDING_OWNER_REVIEW');
    expect(committed).toContain('No human has validated them');
    expect(committed).toContain('DISPUTED');
  });
});
