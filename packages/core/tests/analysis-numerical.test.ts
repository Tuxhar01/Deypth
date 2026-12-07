import { describe, expect, it } from 'vitest';
import {
  analyzeStatementNumbers,
  NumericalComputationSchema,
  NumericalQuantitySchema,
} from '../src';

describe('Lens numerical insights: computed from stated figures only', () => {
  it('establishes a percentage-point change reported as a percent change, with its computation', () => {
    const text = 'The unemployment rate rose 2 percent, from 4% to 6% between 2022 and 2024.';
    const a = analyzeStatementNumbers(text);
    const item = a.items.find((i) => i.category === 'PERCENTAGE_POINT_CONFUSION');
    expect(item?.status).toBe('ESTABLISHED');
    expect(item?.basis).toBe('NUMERICAL_COMPUTATION');
    const pp = a.computations.find((c) => c.method === 'PERCENTAGE_POINT_DIFFERENCE')!;
    const rel = a.computations.find((c) => c.method === 'RELATIVE_CHANGE')!;
    expect(pp.result).toBe(2);
    expect(rel.result).toBe(50);
    expect(pp.inputs.map((i) => i.value)).toEqual([4, 6]);
    expect(pp.inputs.every((i) => i.provenance === 'SUBMITTED_TEXT')).toBe(true);
    expect(item?.computationIds).toEqual([pp.id, rel.id]);
    for (const c of a.computations)
      expect(NumericalComputationSchema.safeParse(c).success).toBe(true);
    expect(text.slice(item!.span.start, item!.span.end)).toBe(item!.span.text);
  });

  it('does not flag a correctly stated relative change or a stated point change', () => {
    expect(
      analyzeStatementNumbers('The rate rose 50 percent, from 4% to 6%.').items.filter(
        (i) => i.category === 'PERCENTAGE_POINT_CONFUSION',
      ),
    ).toHaveLength(0);
    expect(
      analyzeStatementNumbers('The rate rose 2 percentage points, from 4% to 6%.').items.filter(
        (i) => i.category === 'PERCENTAGE_POINT_CONFUSION',
      ),
    ).toHaveLength(0);
  });

  it('a relative change without its base is a question, never a finding', () => {
    const items = analyzeStatementNumbers('Burglaries rose 40% last year.').items;
    const q = items.find((i) => i.category === 'ABSOLUTE_VS_RELATIVE');
    expect(q?.status).toBe('UNRESOLVED_QUESTION');
    expect(q?.basis).toBe('TEXT_PATTERN');
    expect(
      analyzeStatementNumbers('Burglaries rose from 50 to 70 last year.').items.find(
        (i) => i.category === 'ABSOLUTE_VS_RELATIVE',
      ),
    ).toBeUndefined();
  });

  it('money across years without an inflation statement is a question; an adjusted one is not', () => {
    expect(
      analyzeStatementNumbers('Spending was $2 million in 1990 and $5 million in 2020.').items.find(
        (i) => i.category === 'NOMINAL_VS_REAL',
      )?.status,
    ).toBe('UNRESOLVED_QUESTION');
    expect(
      analyzeStatementNumbers(
        'In inflation-adjusted terms, spending was $2 million in 1990 and $5 million in 2020.',
      ).items.find((i) => i.category === 'NOMINAL_VS_REAL'),
    ).toBeUndefined();
  });

  it('causal language is a question about causation, never a finding', () => {
    const q = analyzeStatementNumbers('The new law caused crime to fall 20%.').items.find(
      (i) => i.category === 'CORRELATION_AS_CAUSATION',
    );
    expect(q?.status).toBe('UNRESOLVED_QUESTION');
    expect(q?.uncertainty[0]?.code).toBe('CAUSATION_NOT_EVALUATED');
  });

  it('keeps exact counts distinct from approximations and never infers uncertainty from trailing zeros alone', () => {
    const qs = analyzeStatementNumbers(
      'The ship carried 1,500 passengers, exactly 2,224 people were aboard, and about 700 survived.',
    ).quantities;
    for (const q of qs) expect(NumericalQuantitySchema.safeParse(q).success).toBe(true);
    const round = qs.find((q) => q.value === 1500)!;
    expect(round.precisionClass).toBe('ROUND_UNSPECIFIED');
    expect(round.precisionUnstated).toBe(true);
    expect(qs.find((q) => q.value === 2224)?.precisionClass).toBe('EXACT_STATED');
    expect(qs.find((q) => q.value === 700)?.precisionClass).toBe('APPROXIMATE_STATED');
    // A round number produces no Lens item on its own.
    expect(analyzeStatementNumbers('The ship carried 1,500 passengers.').items).toHaveLength(0);
  });

  it('computes changes between figures of the same dimension and refuses incompatible ones', () => {
    const a = analyzeStatementNumbers('Revenue grew from $2 million to $3 million.');
    expect(a.computations.find((c) => c.method === 'ABSOLUTE_DIFFERENCE')?.result).toBe(1e6);
    expect(a.computations.find((c) => c.method === 'RELATIVE_CHANGE')?.result).toBe(50);
    const b = analyzeStatementNumbers('The span grew from 300 metres to 5 people.');
    expect(b.computations).toHaveLength(0);
  });

  it('ids are deterministic', () => {
    const text = 'The rate rose 2 percent, from 4% to 6%.';
    expect(analyzeStatementNumbers(text)).toEqual(analyzeStatementNumbers(text));
  });
});
