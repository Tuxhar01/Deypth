import { describe, expect, it } from 'vitest';
import {
  analyzeStatementNumbers,
  assessChangeComparability,
  checkStatementNumericalIntegrity,
  extractStatedQuantities,
  findStatedChanges,
} from '../src';

/**
 * Shared numerical compatibility policy for "from X to Y" changes. The factual
 * internal-contradiction pathway (`checkStatementNumericalIntegrity`) and Lens
 * (`analyzeStatementNumbers`) must read the figures the same way: incompatible or ambiguous
 * quantities never produce a definitive contradiction, and valid contradictions are preserved.
 */

function integrity(text: string) {
  const r = checkStatementNumericalIntegrity(text);
  return { contradiction: !r.isInternallyConsistent, d: r.directionalAssertion };
}

function lensComputes(text: string): string[] {
  return analyzeStatementNumbers(text).computations.map((c) => c.method);
}

function expectNoContradiction(text: string, reason?: string) {
  const { contradiction, d } = integrity(text);
  expect(contradiction, text).toBe(false);
  if (d) expect(d.actualDirection, text).toBe('AMBIGUOUS');
  if (reason) expect(d?.comparabilityReason, text).toBe(reason);
  // Lens never computes a difference or reports an inconsistency across these figures.
  const lens = lensComputes(text);
  expect(lens, text).not.toContain('INTERNAL_CONSISTENCY');
  expect(lens, text).not.toContain('ABSOLUTE_DIFFERENCE');
}

describe('change compatibility: incompatible units and dimensions', () => {
  it('does not carry a unit across "from 300 metres to 5 people" (reported defect)', () => {
    expectNoContradiction('The span grew from 300 metres to 5 people.', 'DIFFERENT_DIMENSIONS');
    expectNoContradiction('The span fell from 300 metres to 5 people.', 'DIFFERENT_DIMENSIONS');
    const d = integrity('The span grew from 300 metres to 5 people.').d!;
    expect(d.startQuantity?.unit).toBe('length');
    expect(d.endQuantity?.unit).toBe('people');
    expect(d.incompatibleUnits).toBe(true);
  });

  it('does not carry a start-only unit to a bare end figure', () => {
    expectNoContradiction('The span grew from 300 metres to 5.', 'UNIT_ON_START_FIGURE_ONLY');
  });

  it('refuses different dimensions, currencies and counted nouns', () => {
    expectNoContradiction('Prices rose from 5 kg to 3 litres.', 'DIFFERENT_DIMENSIONS');
    expectNoContradiction('Revenue fell from $3 million to €5 million.', 'DIFFERENT_CURRENCIES');
    expectNoContradiction(
      'The count fell from 120 patients to 150 beds.',
      'DIFFERENT_COUNTED_NOUNS',
    );
  });
});

describe('change compatibility: compatible unit conversions', () => {
  it('converts within a dimension before deciding the direction', () => {
    const rose = integrity('Distance increased from 2 km to 1,500 m.');
    expect(rose.contradiction).toBe(true);
    expect(rose.d?.actualDirection).toBe('DECREASE');
    expect(rose.d?.startQuantity?.canonicalValue).toBe(2000);
    expect(rose.d?.endQuantity?.canonicalValue).toBe(1500);
    expect(rose.d?.comparabilityReason).toBe('CONVERTED_UNITS');
    expect(integrity('Distance fell from 2 kilometres to 1500 metres.').contradiction).toBe(false);
  });

  it('reads a unit written only on the end figure as shared', () => {
    const d = integrity('Distance rose from 2 to 3 km.').d!;
    expect(d.comparabilityReason).toBe('SHARED_UNIT_ON_END_FIGURE');
    expect(d.startQuantity?.canonicalValue).toBe(2000);
    expect(integrity('Distance fell from 2 to 3 km.').contradiction).toBe(true);
  });

  it('Lens computes the converted difference with the same policy', () => {
    const c = analyzeStatementNumbers('Distance increased from 2 km to 1,500 m.').computations;
    const abs = c.find((x) => x.method === 'ABSOLUTE_DIFFERENCE')!;
    expect(abs.result).toBe(-500);
    expect(abs.unit).toBe('length');
    expect(abs.inputs.map((i) => i.value)).toEqual([2000, 1500]);
    expect(c.find((x) => x.method === 'INTERNAL_CONSISTENCY')).toBeDefined();
  });
});

describe('change compatibility: exact integer counts', () => {
  it('compares exact counts as stated', () => {
    const d = integrity('Passengers fell from 1,204 to 1,207.');
    expect(d.contradiction).toBe(true);
    expect(d.d?.actualDirection).toBe('INCREASE');
    expect(integrity('Passengers fell from exactly 1,204 to exactly 1,207.').contradiction).toBe(
      true,
    );
  });

  it('does not invent a rounding interval from trailing zeros', () => {
    // No approximation marker: "300" is read as written, so the increase to 301 is decidable.
    expect(integrity('Attendance fell from 300 people to 301 people.').contradiction).toBe(true);
  });
});

describe('change compatibility: explicit approximations', () => {
  it('abstains when explicitly approximate figures overlap at their stated precision', () => {
    const { contradiction, d } = integrity(
      'The estimated population decreased from approximately 1,000 to about 1,010.',
    );
    expect(contradiction).toBe(false);
    expect(d?.actualDirection).toBe('AMBIGUOUS');
    expect(d?.comparabilityReason).toBe('APPROXIMATION_OVERLAP');
  });

  it('still decides when approximate figures are clearly separated', () => {
    expect(integrity('Membership fell from about 100 to 120 people.').contradiction).toBe(true);
  });

  it('abstains when a range overlaps the other figure', () => {
    const d = integrity('Sales fell from between 10 and 20 units to 15 units.').d!;
    expect(d.actualDirection).toBe('AMBIGUOUS');
    expect(d.comparabilityReason).toBe('INTERVAL_OVERLAP');
  });
});

describe('change compatibility: ambiguous numerical scope', () => {
  it('abstains when the sentence names two different scopes', () => {
    expectNoContradiction(
      'The metropolitan population fell from 5 million to 6 million in the city proper.',
      'DIFFERENT_SCOPE',
    );
  });

  it('abstains when the direction depends on whether a scale applies to both figures', () => {
    const { contradiction, d } = integrity('Imports fell from 900 to 1.2 million tonnes.');
    expect(contradiction).toBe(false);
    expect(d?.comparabilityReason).toBe('SCALE_READING_AMBIGUOUS');
  });

  it('decides when every scale reading gives the same direction', () => {
    expect(integrity('Imports fell from 3 to 5 million tonnes.').contradiction).toBe(true);
  });
});

describe('change compatibility: percentages versus percentage points', () => {
  it('never compares a percentage with percentage points', () => {
    expectNoContradiction(
      'Unemployment fell from 5% to 7 percentage points.',
      'PERCENT_VS_PERCENTAGE_POINTS',
    );
  });

  it('compares two percentages', () => {
    expect(integrity('Unemployment fell from 5% to 7%.').contradiction).toBe(true);
  });

  it('keeps the Lens percentage-point confusion finding for comparable percentages', () => {
    const items = analyzeStatementNumbers(
      'The unemployment rate rose 2 percent, from 4% to 6% between 2022 and 2024.',
    ).items;
    expect(items.find((i) => i.category === 'PERCENTAGE_POINT_CONFUSION')?.status).toBe(
      'ESTABLISHED',
    );
  });

  it('Lens computes nothing between percentages of different populations', () => {
    const a = analyzeStatementNumbers(
      'Support rose 2 percent, from 4% of voters to 6% of members.',
    );
    expect(a.computations).toHaveLength(0);
    expect(a.items.find((i) => i.category === 'PERCENTAGE_POINT_CONFUSION')).toBeUndefined();
  });
});

describe('change compatibility: different populations and measurement periods', () => {
  it('abstains across different populations or places', () => {
    expectNoContradiction(
      'Turnout fell from 60% of voters to 70% of members.',
      'DIFFERENT_POPULATIONS',
    );
    expectNoContradiction(
      'Sales dropped from 10 units in Europe to 12 units in Asia.',
      'DIFFERENT_POPULATIONS',
    );
  });

  it('abstains across different rate bases or periods', () => {
    expectNoContradiction(
      'Deaths fell from 40 deaths per year to 45 deaths per month.',
      'DIFFERENT_MEASUREMENT_BASIS',
    );
    expectNoContradiction('Deaths fell from 40 per year to 45.', 'BASIS_ON_START_FIGURE_ONLY');
  });

  it('compares rates with the same basis', () => {
    expect(integrity('Deaths fell from 40 per 100,000 to 45 per 100,000.').contradiction).toBe(
      true,
    );
    expect(integrity('Deaths rose from 40 a year to 45 a year.').contradiction).toBe(false);
  });

  it('treats different years in a change as the series it describes, not a mismatch', () => {
    expect(
      integrity('Company revenue increased from $50 million in 2020 to $30 million in 2022.')
        .contradiction,
    ).toBe(true);
  });
});

describe('change compatibility: preserved deterministic contradictions', () => {
  it('India population case', () => {
    const { contradiction, d } = integrity(
      "India's population decreased from approximately 1.21 billion in 2011 to 1.4 billion in 2023.",
    );
    expect(contradiction).toBe(true);
    expect(d?.actualDirection).toBe('INCREASE');
    expect(d?.startQuantity?.canonicalValue).toBe(1_210_000_000);
    expect(d?.endQuantity?.canonicalValue).toBe(1_400_000_000);
    expect(d?.inconsistencyExplanation).toContain(
      'Asserted DECREASE contradicts calculated INCREASE',
    );
  });

  it('negation and negative values', () => {
    expect(integrity('The population did not decrease from 100 to 120.').contradiction).toBe(false);
    expect(integrity('The population did not increase from 100 to 120.').contradiction).toBe(true);
    expect(integrity('Temperatures rose from -5 C to -8 C.').contradiction).toBe(true);
  });

  it('a year before "to" does not open a range with the next figure', () => {
    const qs = extractStatedQuantities('from 1.21 billion in 2011 to 1.43 billion in 2023');
    expect(qs.map((q) => q.kind)).toEqual(['POINT', 'POINT']);
    const change = findStatedChanges(
      'It fell from 1.21 billion in 2011 to 1.43 billion in 2023.',
    )[0]!;
    expect(assessChangeComparability(change).direction).toBe('INCREASE');
  });
});
