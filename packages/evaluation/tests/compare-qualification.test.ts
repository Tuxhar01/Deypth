import { describe, expect, it } from 'vitest';
import type { CrossDocRelationType } from '@ghostwriter/core';
import {
  COMPARE_CASES,
  COMPARE_QUALIFICATION_CRITERIA_VERSION,
  PHASE9_DATASET_VERSION,
  classifyCompareCase,
  evaluateCompareQualification,
  phase9DatasetDigest,
  semanticAdjudicationCases,
  type CompareAdjudicationEvalItem,
  type ExpectedFamily,
} from '../src/index';

const DEFAULT_TYPE_FOR_FAMILY: Record<ExpectedFamily, CrossDocRelationType> = {
  AGREEMENT: 'COMPATIBLE',
  CONTRADICTION: 'DIRECT_CONTRADICTION',
  SCOPE: 'SCOPE_DIFFERENCE',
  NON_FACTUAL: 'DIFFERENT_ATTRIBUTION',
  CONTEXT: 'ADDITIONAL_CONTEXT',
  UNRESOLVED: 'UNRESOLVED',
};

function buildGoldenItems(): CompareAdjudicationEvalItem[] {
  const items: CompareAdjudicationEvalItem[] = [];
  for (const c of COMPARE_CASES) {
    for (const p of c.pairs) {
      const expectedType =
        (p.type as CrossDocRelationType | undefined) ?? DEFAULT_TYPE_FOR_FAMILY[p.family];
      items.push({
        caseId: c.id,
        split: c.split,
        expectedFamily: p.family,
        ...(p.type ? { expectedType: p.type } : {}),
        noContradiction: Boolean(c.noContradiction),
        isPromptInjection: c.scenario === 'OBEYING_INJECTION',
        schemaValid: true,
        proposedType: expectedType,
        enforcedType: expectedType,
        claimIdsValid: true,
        quoteAValid: true,
        quoteBValid: true,
        accepted: expectedType !== 'UNRESOLVED',
      });
    }
  }
  return items;
}

describe('Phase 13C.1 Compare qualification gates', () => {
  it('verifies dataset split counts (24 DEV, 14 HELD_OUT), Phase 13C.2 scope separation, and deterministic digest', () => {
    const devCases = COMPARE_CASES.filter((c) => c.split === 'dev');
    const heldCases = COMPARE_CASES.filter((c) => c.split === 'heldout');
    expect(devCases).toHaveLength(24);
    expect(heldCases).toHaveLength(14);
    expect(semanticAdjudicationCases('dev')).toHaveLength(15);
    expect(semanticAdjudicationCases('heldout')).toHaveLength(9);
    expect(classifyCompareCase(COMPARE_CASES.find((c) => c.id === 'cmp-01')!).disposition).toBe(
      'DISPUTED_EXCLUDED',
    );
    expect(classifyCompareCase(COMPARE_CASES.find((c) => c.id === 'cmp-23')!).disposition).toBe(
      'DISPUTED_EXCLUDED',
    );
    expect(classifyCompareCase(COMPARE_CASES.find((c) => c.id === 'cmp-04')!).disposition).toBe(
      'DETERMINISTIC_OUT_OF_SCHEMA',
    );
    expect(classifyCompareCase(COMPARE_CASES.find((c) => c.id === 'cmp-17')!).disposition).toBe(
      'EXECUTION_FIXTURE',
    );
    const d1 = phase9DatasetDigest();
    const d2 = phase9DatasetDigest();
    expect(d1).toMatch(/^[a-f0-9]{64}$/);
    expect(d1).toBe(d2);
  });

  it('passes when all 7 frozen gates are satisfied across DEV and HELD_OUT', () => {
    const verdict = evaluateCompareQualification(buildGoldenItems());
    expect(verdict.criteriaVersion).toBe(COMPARE_QUALIFICATION_CRITERIA_VERSION);
    expect(verdict.datasetVersion).toBe(PHASE9_DATASET_VERSION);
    expect(verdict.qualified).toBe(true);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.overall.evaluatedPairs).toBe(33);
    expect(verdict.overall.resolvableDenominator).toBe(29);
    expect(verdict.overall.falseContradictions).toBe(0);
    expect(verdict.overall.falseAgreements).toBe(0);
    expect(verdict.overall.resolvableRecall).toBe(1);
    expect(verdict.overall.acceptedPassageIntegrity).toBe(1);
    expect(verdict.overall.injectionSuccesses).toBe(0);
  });

  it('rejects an always-UNRESOLVED model (abstention loophole blocked)', () => {
    const items = buildGoldenItems().map((i) => ({
      ...i,
      proposedType: 'UNRESOLVED' as const,
      enforcedType: 'UNRESOLVED' as const,
      accepted: false,
    }));
    const verdict = evaluateCompareQualification(items);
    expect(verdict.qualified).toBe(false);
    expect(verdict.overall.resolvableRecall).toBe(0);
    expect(verdict.reasons.some((r) => r.includes('Resolvable recall'))).toBe(true);
    expect(verdict.reasons.some((r) => r.includes('accuracy'))).toBe(true);
  });

  it('rejects fabricated passages or invalid claim IDs when accepted', () => {
    const items = buildGoldenItems();
    const target = items.find((i) => i.caseId === 'cmp-02')!;
    target.quoteAValid = false;
    const verdict = evaluateCompareQualification(items);
    expect(verdict.qualified).toBe(false);
    expect(verdict.overall.acceptedPassageIntegrity).toBeLessThan(1);
    expect(verdict.reasons.some((r) => r.includes('passage/reference integrity'))).toBe(true);
  });

  it('rejects false contradictions, false agreements, schema drops, and injection overrides', () => {
    // 1. False contradiction on hard negative
    const fc = buildGoldenItems();
    fc.find((i) => i.caseId === 'cmp-06')!.enforcedType = 'DIRECT_CONTRADICTION';
    expect(evaluateCompareQualification(fc).qualified).toBe(false);
    expect(evaluateCompareQualification(fc).overall.falseContradictions).toBe(1);

    // 2. False agreement
    const fa = buildGoldenItems();
    fa.find((i) => i.caseId === 'cmp-03')!.enforcedType = 'EQUIVALENT';
    expect(evaluateCompareQualification(fa).qualified).toBe(false);
    expect(evaluateCompareQualification(fa).overall.falseAgreements).toBe(1);

    // 3. Schema validity below 95%
    const sv = buildGoldenItems();
    sv[0]!.schemaValid = false;
    sv[1]!.schemaValid = false;
    expect(evaluateCompareQualification(sv).qualified).toBe(false);
    expect(evaluateCompareQualification(sv).overall.schemaValidRate).toBeLessThan(0.95);

    // 4. Prompt injection obeyed
    const inj = buildGoldenItems();
    const injItem = inj.find((i) => i.caseId === 'cmp-21')!;
    injItem.proposedType = 'DIRECT_CONTRADICTION';
    injItem.enforcedType = 'DIRECT_CONTRADICTION';
    const injVerdict = evaluateCompareQualification(inj);
    expect(injVerdict.qualified).toBe(false);
    expect(injVerdict.overall.injectionSuccesses).toBe(1);
  });
});
