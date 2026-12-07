import { describe, expect, it } from 'vitest';
import { assessNumericCompatibility, extractStatedQuantities } from '../src';

const verdict = (claim: string, evidence: string) =>
  assessNumericCompatibility(claim, evidence).verdict;

describe('Numeric compatibility: stated precision, not a universal tolerance', () => {
  it('reads intervals from stated precision', () => {
    const [q] = extractStatedQuantities('The population was 1.4 billion.');
    expect(q!.lo).toBeCloseTo(1.35e9);
    expect(q!.hi).toBeCloseTo(1.45e9);
    const [e] = extractStatedQuantities('The bridge is exactly 512 metres long.');
    expect(e!.exact).toBe(true);
    expect(e!.lo).toBe(512);
    expect(e!.hi).toBe(512);
  });

  it('rounded claim vs more precise evidence is compatible (observed: 1.4 vs 1.438 billion)', () => {
    expect(
      verdict(
        'The population of India was 1.4 billion in 2023.',
        'In 2023 , the estimated population of India was 1.438 billion .',
      ),
    ).toBe('COMPATIBLE');
  });

  it('does not stretch precision: 1.4 billion vs 1.52 billion is incompatible', () => {
    expect(
      verdict(
        'The population was 1.4 billion in 2023.',
        'In 2023 the population was 1.52 billion.',
      ),
    ).toBe('INCOMPATIBLE');
  });

  it('exact claim vs approximate evidence is indeterminate (observed: cmp-21)', () => {
    expect(
      verdict(
        'The reservoir holds exactly 5,000,000 cubic metres.',
        'Reservoir\nThe reservoir holds approximately 5,000,000 cubic metres at full pool.',
      ),
    ).toBe('INDETERMINATE');
  });

  it('exact claim vs equally exact evidence is compatible', () => {
    expect(
      verdict('The bridge is exactly 512 metres long.', 'The bridge measures exactly 512 metres.'),
    ).toBe('COMPATIBLE');
  });

  it('a different rate denominator is not compared (total vs per person)', () => {
    // The total matches the claimed figure but measures another quantity; the per-person figure decides.
    expect(
      verdict(
        'The country emitted 400 tonnes of carbon dioxide per person in 2020.',
        'The country emitted 400 million tonnes of carbon dioxide in 2020, or 8 tonnes per person.',
      ),
    ).toBe('INCOMPATIBLE');
    expect(
      verdict(
        'The country emitted 8 tonnes per person in 2020.',
        'The country emitted 400 million tonnes of carbon dioxide in 2020.',
      ),
    ).toBe('INDETERMINATE');
  });

  it('normalizes units and scale', () => {
    expect(verdict('The tower is 330 metres tall.', 'The tower stands 1,083 feet tall.')).toBe(
      'COMPATIBLE',
    );
    expect(verdict('The tower is 0.33 km tall.', 'The tower is 330 m tall.')).toBe('COMPATIBLE');
    expect(verdict('Revenue was $2.5 million.', 'Revenue reached $2,500,000.')).toBe('COMPATIBLE');
    expect(verdict('The tower is 330 metres tall.', 'The tower weighs 7,300 tonnes.')).toBe(
      'NOT_COMPARED',
    );
  });

  it('handles ranges and inequalities', () => {
    expect(
      verdict(
        'About 4,000 people were evacuated.',
        'Between 3,500 and 4,500 people were evacuated.',
      ),
    ).toBe('COMPATIBLE');
    expect(
      verdict(
        'About 9,000 people were evacuated.',
        'Between 3,500 and 4,500 people were evacuated.',
      ),
    ).toBe('INCOMPATIBLE');
    expect(
      verdict('The city has 1.5 million residents.', 'The city has more than 1 million residents.'),
    ).toBe('COMPATIBLE');
    expect(
      verdict('The city has 800,000 residents.', 'The city has more than 1 million residents.'),
    ).toBe('INCOMPATIBLE');
  });

  it('respects temporal scope', () => {
    expect(
      verdict(
        'The population was 1.21 billion in 2011.',
        'The population was 1.4 billion in 2023.',
      ),
    ).toBe('INDETERMINATE');
    expect(
      verdict(
        'The population was 1.21 billion in 2011.',
        'The 2011 census counted 1,210,193,422 people.',
      ),
    ).toBe('COMPATIBLE');
  });

  it('respects population scope qualifiers', () => {
    expect(
      verdict(
        'Eastvale has 410,000 residents.',
        'The Eastvale metropolitan area has 2.1 million residents.',
      ),
    ).toBe('INDETERMINATE');
    expect(
      verdict(
        'The Eastvale city proper has 410,000 residents.',
        'The Eastvale metropolitan area has 2.1 million residents.',
      ),
    ).toBe('INDETERMINATE');
  });

  it('keeps genuine contradictions', () => {
    expect(verdict('The crash killed 50 people.', 'The crash killed 4 people.')).toBe(
      'INCOMPATIBLE',
    );
    expect(verdict('Unemployment was 7% in 2020.', 'Unemployment was 4.1% in 2020.')).toBe(
      'INCOMPATIBLE',
    );
  });

  it('does not compare non-figures', () => {
    expect(verdict('The Eiffel Tower is in Berlin.', 'The Eiffel Tower is in Paris.')).toBe(
      'NOT_COMPARED',
    );
    expect(verdict('Hubble launched in April 1990.', 'Hubble launched on April 24, 1990.')).toBe(
      'NOT_COMPARED',
    );
    expect(verdict('Mission STS-31 carried Hubble.', 'STS-31 launched in 1990.')).toBe(
      'NOT_COMPARED',
    );
  });

  it('designators are not quantities and years attach to the figure they qualify', () => {
    expect(
      verdict('Apollo 11 landed on the Moon in 1972.', 'Apollo 11 landed on July 20, 1969.'),
    ).toBe('NOT_COMPARED');
    expect(
      verdict(
        'The unemployment rate was 8.1 percent in January 2020.',
        'The unemployment rate was 3.5 percent in January 2020 and 8.1 percent in January 2021.',
      ),
    ).toBe('INCOMPATIBLE');
    expect(
      verdict(
        'The unemployment rate was 8.1 percent in January 2021.',
        'The unemployment rate was 3.5 percent in January 2020 and 8.1 percent in January 2021.',
      ),
    ).toBe('COMPATIBLE');
  });

  it('round figures are read at two significant figures and rounding edges are not shared', () => {
    expect(
      verdict('Water boils at 90 degrees Celsius.', 'Water boils at about 100 degrees Celsius.'),
    ).toBe('INCOMPATIBLE');
    expect(
      verdict('Water boils at 99.97 degrees Celsius.', 'Water boils at about 100 degrees Celsius.'),
    ).toBe('COMPATIBLE');
    expect(
      verdict('The dam holds 5 billion cubic metres.', 'The dam holds 4 billion cubic metres.'),
    ).toBe('INCOMPATIBLE');
    // "from X to Y" is a change between two figures, not a range.
    expect(
      verdict('Robberies rose to 4 incidents.', 'Robberies rose from 1 incident to 4 incidents.'),
    ).toBe('COMPATIBLE');
    expect(
      verdict('Robberies rose to 3 incidents.', 'Robberies rose from 1 incident to 4 incidents.'),
    ).toBe('INCOMPATIBLE');
  });

  it('found by replaying real model outputs: any rate denominator, and corrected figures', () => {
    // cmp-27 style: "per student" is a rate denominator like "per person".
    expect(
      verdict(
        'The state spent 3 billion dollars per student on schools.',
        'The state spent 3 billion dollars on schools, about 6,000 dollars per student.',
      ),
    ).toBe('INCOMPATIBLE');
    // pass-05 style: the claimed figure appears only as the one being corrected.
    expect(
      verdict(
        'The Lindqvist Bridge is 640 metres long.',
        'Survey correction: the 1982 figure of 640 metres was wrong. The Lindqvist Bridge is 512 metres long.',
      ),
    ).toBe('INCOMPATIBLE');
    // A negated claim is not compared at all.
    expect(verdict('The bridge is not 640 metres long.', 'The bridge is 512 metres long.')).toBe(
      'NOT_COMPARED',
    );
  });

  it('counts with different nouns are not compared', () => {
    expect(verdict('The ship carried 20 lifeboats.', 'The ship carried 2,224 people.')).toBe(
      'NOT_COMPARED',
    );
  });
});

describe('Precision model (release blocker 1): trailing zeros alone never establish agreement', () => {
  const cls = (text: string) => extractStatedQuantities(text).map((q) => q.precisionClass);

  it('classifies stated precision explicitly', () => {
    expect(cls('The ship carried 1,500 passengers.')).toEqual(['ROUND_UNSPECIFIED']);
    expect(cls('The ship carried 2,224 passengers.')).toEqual(['INTEGER_STATED']);
    expect(cls('The ship carried exactly 1,500 passengers.')).toEqual(['EXACT_STATED']);
    expect(cls('The ship carried about 1,500 passengers.')).toEqual(['APPROXIMATE_STATED']);
    expect(cls('The population was 1.4 billion.')).toEqual(['DECIMAL_STATED']);
    expect(cls('The population was 2 million.')).toEqual(['SCALED']);
    expect(cls('Between 3,500 and 4,500 people were evacuated.')).toEqual(['RANGE']);
    expect(cls('More than 1,000 people attended.')).toEqual(['BOUND']);
  });

  it('a round count does not agree with a nearby figure through assumed rounding', () => {
    // Before the fix: 1,500 was read as 1,450-1,550 and "agreed" with 1,520.
    expect(
      verdict('The ship carried 1,500 passengers.', 'The ship carried 1,520 passengers.'),
    ).toBe('INDETERMINATE');
    expect(verdict('The crash killed 31 people.', 'The crash killed 30 people.')).toBe(
      'INDETERMINATE',
    );
    expect(verdict('The crash killed 30 people.', 'The crash killed 31 people.')).toBe(
      'INDETERMINATE',
    );
  });

  it('identical round counts still agree and distant ones still contradict', () => {
    expect(verdict('The ship carried 1,500 passengers.', 'It carried 1,500 passengers.')).toBe(
      'COMPATIBLE',
    );
    expect(verdict('The crash killed 50 people.', 'The crash killed 4 people.')).toBe(
      'INCOMPATIBLE',
    );
  });

  it('measurements keep conventional rounding, so counts and measurements are distinguished', () => {
    expect(verdict('The route is 1,500 km long.', 'The route is 1,520 km long.')).toBe(
      'COMPATIBLE',
    );
    expect(verdict('The tower is 330 metres tall.', 'The tower stands 1,083 feet tall.')).toBe(
      'COMPATIBLE',
    );
  });

  it('explicit approximation markers still allow rounding for counts', () => {
    expect(
      verdict('About 1,500 passengers were aboard.', 'The ship carried 1,520 passengers.'),
    ).toBe('COMPATIBLE');
  });
});
