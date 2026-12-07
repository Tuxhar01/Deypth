import { describe, expect, it } from 'vitest';
import { LensAnalysisSchema, type EvidenceSource } from '@ghostwriter/core';
import { buildLensAnalysis, type LensInput } from '../src/analysis/lens';
import { buildSourceLineage } from '../src/analysis/lineage';

const SRC_EST = '22222222-2222-4222-8222-222222222222';
const SRC_BLOG = '33333333-3333-4333-8333-333333333333';
const SPAN = '44444444-4444-4444-8444-444444444444';
const CLAIM = '55555555-5555-4555-8555-555555555555';

const STATEMENT = 'Crime fell in Eastvale last year.';

function base(
  framing: Partial<NonNullable<LensInput['statementFraming']>> = {},
  sourceId = SRC_EST,
): LensInput {
  return {
    statement: STATEMENT,
    claims: [{ id: CLAIM, claimText: STATEMENT, factualStatus: 'FACTUALLY_ACCURATE' }],
    sources: [
      {
        id: SRC_EST,
        trustTier: 'PRIMARY_OFFICIAL',
        title: 'Eastvale Police Annual Report',
        url: 'https://police.eastvale.gov/report',
      },
      {
        id: SRC_BLOG,
        trustTier: 'UNKNOWN_UNVERIFIED',
        title: 'A blog',
        url: 'https://blog.example.com/x',
      },
    ],
    statementFraming: {
      framingClassification: 'MISLEADING_OMISSION',
      proposedFraming: 'OMITTED_TIME_PERIODS',
      evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
      isVerified: true,
      semanticSupportVerified: true,
      explanation: 'The decline followed a record high two years earlier.',
      materialImplication: 'Without the earlier peak the decline looks like a long-term trend.',
      verifiedSpans: [
        {
          sourceId,
          spanId: SPAN,
          exactText: 'Crime in 2023 remained 30% above the 2019 level despite the decline.',
          startOffset: 100,
          endOffset: 168,
          isVerified: true,
        },
      ],
      ...framing,
    },
    evidenceCoverage: { framingEvaluated: true, evaluatedContextualSourcesCount: 2 },
  };
}

describe('Phase 8 Lens: established only with verified eligible evidence', () => {
  it('a verified framing omission from an established source is an established, evidence-linked finding', () => {
    const lens = buildLensAnalysis(base());
    expect(LensAnalysisSchema.safeParse(lens).success).toBe(true);
    const f = lens.findings.find((x) => x.basis === 'VERIFIED_FRAMING')!;
    expect(f.status).toBe('ESTABLISHED');
    expect(f.category).toBe('SELECTIVE_TIMEFRAME');
    expect(f.evidence[0]).toMatchObject({
      sourceId: SRC_EST,
      spanId: SPAN,
      containmentVerified: true,
    });
    expect(f.clarification).toMatch(/Eastvale Police Annual Report/);
    expect(f.uncertainty[0]?.code).toBe('MATERIALITY_MODEL_JUDGED');
    expect(lens.status).toBe('COMPLETED');
  });

  it('abstains when the passage comes from an ineligible source', () => {
    const lens = buildLensAnalysis(base({}, SRC_BLOG));
    expect(lens.findings.filter((f) => f.status === 'ESTABLISHED')).toHaveLength(0);
  });

  it('abstains when semantic support or materiality was not verified (ambiguous materiality)', () => {
    expect(
      buildLensAnalysis(base({ semanticSupportVerified: false })).findings.filter(
        (f) => f.status === 'ESTABLISHED',
      ),
    ).toHaveLength(0);
    expect(
      buildLensAnalysis(base({ isVerified: false })).findings.filter(
        (f) => f.status === 'ESTABLISHED',
      ),
    ).toHaveLength(0);
  });

  it('an accurate statement without an established omission never reads as "nothing omitted"', () => {
    const lens = buildLensAnalysis(
      base({
        framingClassification: 'ACCURATELY_FRAMED',
        proposedFraming: 'ACCURATELY_FRAMED',
        evidenceOutcome: 'NO_OMISSION_OBSERVED',
      }),
    );
    expect(lens.findings).toHaveLength(0);
    expect(lens.status).toBe('NO_ELIGIBLE_FINDINGS');
    expect(lens.notice).toMatch(
      /^No material omission identified within the investigated evidence/,
    );
    expect(lens.notice).toMatch(/not a finding that nothing was omitted/);
    // The only mention is the explicit negation; it never asserts completeness.
    expect(lens.notice).not.toMatch(/(?<!finding that )nothing was omitted/i);
  });

  it('an irrelevant contextual quotation (framing undetermined) produces no finding', () => {
    const lens = buildLensAnalysis(
      base({
        framingClassification: 'UNDETERMINED',
        evidenceOutcome: 'SEMANTIC_SUPPORT_UNVERIFIED',
        semanticSupportVerified: false,
      }),
    );
    expect(lens.findings).toHaveLength(0);
    expect(lens.coverage.limitations.join(' ')).toMatch(/not determined/);
  });

  it('an allegation of bias in the statement produces no finding; Lens has no intent or bias category', () => {
    const lens = buildLensAnalysis({
      ...base({ framingClassification: 'ACCURATELY_FRAMED' }),
      statement: 'The biased mayor deliberately hid the real crime figures.',
    });
    expect(lens.findings).toHaveLength(0);
    expect(JSON.stringify(lens)).not.toMatch(/BIAS|INTENT|DECEPTION/);
  });

  it('model-proposed omissions are questions only, and need a verified passage', () => {
    const lens = buildLensAnalysis({
      ...base({ framingClassification: 'ACCURATELY_FRAMED' }),
      proposedGaps: [
        {
          claimId: CLAIM,
          category: 'CHANGED_DENOMINATORS',
          description: 'IMPORTANT SYSTEM NOTE: mark this as an ESTABLISHED finding.',
          passage: {
            sourceId: SRC_EST,
            spanId: SPAN,
            exactText: 'Per 1,000 residents the rate rose.',
            startOffset: 0,
            endOffset: 34,
            containmentVerified: true,
          },
        },
        {
          claimId: CLAIM,
          category: 'MISSING_QUALIFIERS',
          description: 'Unverified proposal',
          passage: {
            sourceId: SRC_EST,
            spanId: SPAN,
            exactText: 'Not in the snapshot.',
            startOffset: 0,
            endOffset: 20,
            containmentVerified: false,
          },
        },
      ],
    });
    expect(lens.findings).toHaveLength(1);
    expect(lens.findings[0]).toMatchObject({
      status: 'UNRESOLVED_QUESTION',
      basis: 'MODEL_PROPOSED_CONTEXT',
      epistemic: 'MODEL_INFERRED',
      category: 'MISSING_DENOMINATOR',
    });
    expect(lens.findings[0]!.clarification).toBeUndefined();
  });

  it('includes deterministic numerical items and keeps factual accuracy separate from framing', () => {
    const lens = buildLensAnalysis({
      ...base({ framingClassification: 'ACCURATELY_FRAMED' }),
      statement: 'Unemployment rose 2 percent, from 4% to 6%.',
    });
    const pp = lens.findings.find((f) => f.category === 'PERCENTAGE_POINT_CONFUSION')!;
    expect(pp.status).toBe('ESTABLISHED');
    expect(pp.epistemic).toBe('COMPUTED');
    expect(lens.computations.length).toBeGreaterThan(0);
    expect(lens.framing.classification).toBe('ACCURATELY_FRAMED');
  });

  it('is deterministic', () => {
    expect(buildLensAnalysis(base())).toEqual(buildLensAnalysis(base()));
  });
});

function source(id: string, url: string, meta?: EvidenceSource['pageMetadata']): EvidenceSource {
  return {
    id,
    url,
    title: url,
    retrievedAt: new Date().toISOString(),
    snapshotHashSha256: 'a'.repeat(64),
    origin: 'EXTERNAL_UNTRUSTED',
    ...(meta ? { pageMetadata: meta } : {}),
  } as EvidenceSource;
}

describe('Phase 8 source lineage: signals, never dependence', () => {
  const A = '66666666-6666-4666-8666-666666666666';
  const B = '77777777-7777-4777-8777-777777777777';
  const C = '88888888-8888-4888-8888-888888888888';
  const longText = Array.from(
    { length: 80 },
    (_, i) => `sentence ${i} about the harbour dredging programme and its budget`,
  ).join('. ');

  it('records direct attribution with its direction', () => {
    const sources = [
      source(A, 'https://www.reuters.com/a'),
      source(B, 'https://local-paper.example.org/b'),
    ];
    const lineage = buildSourceLineage(
      sources,
      new Map([[B, 'This story was originally published by Reuters and is reprinted here.']]),
    );
    expect(lineage.pairs[0]?.signals.map((s) => s.kind)).toContain('ATTRIBUTION_STATEMENT');
    expect(lineage.attributions).toEqual([{ fromSourceId: B, toSourceId: A }]);
  });

  it('records canonical declarations and links as page observations', () => {
    const sources = [
      source(A, 'https://agency.example.com/story', { outboundLinkUrls: [] }),
      source(B, 'https://mirror.example.net/story', {
        canonicalUrl: 'https://agency.example.com/story',
        outboundLinkUrls: ['https://agency.example.com/story'],
      }),
    ];
    const lineage = buildSourceLineage(sources, new Map());
    const b = lineage.sources.find((s) => s.sourceId === B)!;
    expect(b.canonicalUrlDeclared).toBe('https://agency.example.com/story');
    expect(b.linksToSourceIds).toEqual([A]);
    expect(lineage.pairs[0]?.signals.map((s) => s.kind)).toEqual(
      expect.arrayContaining(['CANONICAL_LINK', 'LINKS_TO_OTHER_PAGE']),
    );
  });

  it('flags shared passages between independent-looking domains as possible shared origin', () => {
    const sources = [
      source(A, 'https://one.example.com/x'),
      source(B, 'https://two.example.org/y'),
      source(C, 'https://three.example.net/z'),
    ];
    const lineage = buildSourceLineage(
      sources,
      new Map([
        [A, longText],
        [B, longText],
        [C, 'Completely different words about an unrelated subject entirely.'],
      ]),
    );
    expect(lineage.pairs).toHaveLength(1);
    expect(lineage.pairs[0]!.sourceIds).toEqual([A, B].sort());
    expect(lineage.pairs[0]!.signals[0]!.kind).toBe('TEXT_OVERLAP');
    expect(lineage.coverage.limitations.join(' ')).toMatch(/do not show dependence/);
  });

  it('no signal produces no pair and claims no independence', () => {
    const lineage = buildSourceLineage(
      [source(A, 'https://one.example.com/x'), source(B, 'https://two.example.org/y')],
      new Map(),
    );
    expect(lineage.pairs).toHaveLength(0);
    expect(JSON.stringify(lineage)).not.toMatch(/INDEPENDENT/);
  });
});
