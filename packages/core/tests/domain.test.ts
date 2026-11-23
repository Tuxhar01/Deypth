import { describe, expect, it } from 'vitest';
import {
  ContextGapCategorySchema,
  CONTEXT_GAP_DESCRIPTIONS,
  EvidenceSpanSchema,
  InvestigationInputSchema,
  MissingContextGapSchema,
  validateCoreEnv,
} from '../src/index';

describe('@ghostwriter/core domain models', () => {
  it('validates all 5 primary context-gap categories', () => {
    const categories = [
      'MISSING_QUALIFIERS',
      'OMITTED_TIME_PERIODS',
      'CHANGED_DENOMINATORS',
      'SELECTIVE_CROPPING',
      'MISSING_SURROUNDING_TEXT',
    ] as const;

    for (const category of categories) {
      expect(ContextGapCategorySchema.parse(category)).toBe(category);
      expect(CONTEXT_GAP_DESCRIPTIONS[category]).toBeDefined();
    }
  });

  it('rejects invalid context-gap categories', () => {
    expect(() => ContextGapCategorySchema.parse('FABRICATED_CATEGORY')).toThrow();
  });

  it('validates a well-formed InvestigationInput', () => {
    const valid = {
      id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      type: 'text',
      rawContent: 'Sample circulating statement claiming unemployment rose by 50%.',
      receivedAt: new Date().toISOString(),
    };

    const parsed = InvestigationInputSchema.parse(valid);
    expect(parsed.id).toBe(valid.id);
    expect(parsed.type).toBe('text');
  });

  it('validates a verified evidence span schema', () => {
    const validSpan = {
      id: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      sourceId: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
      exactText: 'unemployment fell by 2% year-over-year in Q3',
      startOffset: 120,
      endOffset: 164,
      spanHashSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    };

    const parsed = EvidenceSpanSchema.parse(validSpan);
    expect(parsed.startOffset).toBe(120);
    expect(parsed.endOffset).toBe(164);
  });

  it('validates MissingContextGap schema', () => {
    const validGap = {
      id: 'd3eebc99-9c0b-4ef8-bb6d-6bb9bd380a44',
      claimId: 'e4eebc99-9c0b-4ef8-bb6d-6bb9bd380a55',
      category: 'CHANGED_DENOMINATORS',
      gapDescription:
        'Report omitted denominator shift from total labor force to seasonal workers.',
      missingOriginalContext: 'Percentage of seasonal agricultural workers only.',
      circulatingMisleadingContext: '50% of all national workers.',
      severity: 'CRITICAL',
    };

    const parsed = MissingContextGapSchema.parse(validGap);
    expect(parsed.category).toBe('CHANGED_DENOMINATORS');
  });

  it('validates default core environment variables', () => {
    const env = validateCoreEnv({});
    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
  });
});
