import { describe, expect, it } from 'vitest';
import { EvaluationBenchmarkCaseSchema } from '../src/index';

describe('Evaluation Benchmark Schema', () => {
  it('validates a benchmark case covering missing qualifiers and time periods', () => {
    const benchmarkCase = {
      id: 'e1eebc99-9c0b-4ef8-bb6d-6bb9bd380a99',
      title: 'GDP Growth Benchmark Test Case',
      circulatingContent: 'Economy plunges into negative territory according to latest stats.',
      originalSourceContent:
        'Quarterly annualized GDP adjusted for seasonal revisions showed a 0.2% decline in Q2 after 3.1% surge in Q1, with year-to-date trend remaining strongly positive at +2.8%.',
      sourceUrl: 'https://bea.gov/data/gdp/q2-2024',
      expectedCategories: ['MISSING_QUALIFIERS', 'OMITTED_TIME_PERIODS'],
      groundTruthMissingContext:
        'Full year trend remained strongly positive at +2.8%; decline was restricted to preliminary seasonal adjustment in a single quarter.',
      expectedEvidenceSpans: [
        {
          exactText: 'with year-to-date trend remaining strongly positive at +2.8%',
          startOffset: 104,
          endOffset: 164,
        },
      ],
    };

    const validated = EvaluationBenchmarkCaseSchema.parse(benchmarkCase);
    expect(validated.expectedCategories).toContain('MISSING_QUALIFIERS');
    expect(validated.expectedCategories).toContain('OMITTED_TIME_PERIODS');
    expect(validated.expectedEvidenceSpans).toHaveLength(1);
  });
});
