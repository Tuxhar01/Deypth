import { describe, expect, it } from 'vitest';
import type { EvidenceSource, SourceTrustTier } from '@ghostwriter/core';
import {
  ELIGIBLE_FRAMING_TIERS,
  assessFactualEvidence,
  classifyEvidenceSource,
  detectDependenceSignals,
  isEligibleEvidenceSource,
  isFramingEligibleSource,
  isRecoveryTargetTier,
  type EvidenceItem,
  type EvidenceStance,
  type FactualEvidenceOutcome,
} from '../src';

let counter = 0;
function uuid(): string {
  counter++;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
}

function makeSource(
  url: string,
  tier: SourceTrustTier,
  options: { editorial?: boolean; verified?: boolean; meta?: EvidenceSource['pageMetadata'] } = {},
): EvidenceSource {
  const id = uuid();
  return {
    id,
    url,
    title: url,
    retrievedAt: new Date().toISOString(),
    snapshotHashSha256: 'a'.repeat(64),
    trustTier: tier,
    quality: {
      sourceId: id,
      trustTier: tier,
      domainVerification: options.verified ? 'VERIFIED_OUTLET' : 'UNVERIFIED_THIRD_PARTY',
      hasEditorialProcess: options.editorial ?? false,
      classificationRationale: 'test fixture',
    },
    ...(options.meta ? { pageMetadata: options.meta } : {}),
  };
}

const established = (url = 'https://www.nasa.gov/a') => makeSource(url, 'PRIMARY_OFFICIAL');
const secondary = (url: string, meta?: EvidenceSource['pageMetadata']) =>
  makeSource(url, 'SECONDARY_REPORTING', { editorial: true, verified: true, meta });
const unverified = (url = 'https://random-blog.example.net/post') =>
  makeSource(url, 'UNKNOWN_UNVERIFIED');
const social = (url = 'https://www.instagram.com/p/abc') =>
  makeSource(url, 'SELF_PUBLISHED_OR_SOCIAL');

const text = (seed: string, words = 60) =>
  Array.from({ length: words }, (_, i) => `${seed}${i}`).join(' ');

function items(
  stance: EvidenceStance,
  sources: Array<EvidenceSource | [EvidenceSource, EvidenceStance]>,
) {
  return sources.map((s): EvidenceItem => {
    const [source, st] = Array.isArray(s) ? s : [s, stance];
    return {
      stance: st,
      context: { source, snapshot: text(source.id.slice(-4)), quote: undefined },
    };
  });
}

function mirror(outcome: FactualEvidenceOutcome): FactualEvidenceOutcome {
  if (outcome === 'SUPPORTED') return 'CONTRADICTED';
  if (outcome === 'CONTRADICTED') return 'SUPPORTED';
  return outcome;
}

describe('Phase 5A: purpose-specific evidence predicates', () => {
  it('classifies source classes from tier and verified editorial status', () => {
    expect(classifyEvidenceSource(established())).toBe('ESTABLISHED');
    expect(classifyEvidenceSource(makeSource('https://x.org', 'PEER_REVIEWED_ACADEMIC'))).toBe(
      'ESTABLISHED',
    );
    expect(classifyEvidenceSource(secondary('https://en.wikipedia.org/wiki/X'))).toBe(
      'VERIFIED_SECONDARY',
    );
    // Secondary reporting without a verified outlet and editorial process is not verified secondary
    expect(
      classifyEvidenceSource(makeSource('https://blog.example.org', 'SECONDARY_REPORTING')),
    ).toBe('UNVERIFIED');
    expect(classifyEvidenceSource(unverified())).toBe('UNVERIFIED');
    expect(classifyEvidenceSource(social())).toBe('UNVERIFIED');
    expect(classifyEvidenceSource(undefined)).toBe('UNVERIFIED');
  });

  it('keeps framing and omission eligibility stricter than factual eligibility', () => {
    const wiki = secondary('https://en.wikipedia.org/wiki/X');
    expect(isEligibleEvidenceSource(wiki)).toBe(true); // may take part in corroboration
    expect(isFramingEligibleSource(wiki)).toBe(false); // may never substantiate an omission
    expect(isFramingEligibleSource(established())).toBe(true);
    expect(ELIGIBLE_FRAMING_TIERS.has('SECONDARY_REPORTING')).toBe(false);
    expect(ELIGIBLE_FRAMING_TIERS.has('PRIMARY_OFFICIAL')).toBe(true);
    expect(ELIGIBLE_FRAMING_TIERS.has('UNKNOWN_UNVERIFIED')).toBe(false);
  });

  it('only established tiers are authoritative targets for discovery recovery', () => {
    expect(isRecoveryTargetTier('PRIMARY_OFFICIAL')).toBe(true);
    expect(isRecoveryTargetTier('REPUTABLE_NEWS_AGENCY')).toBe(true);
    expect(isRecoveryTargetTier('SECONDARY_REPORTING')).toBe(false);
    expect(isRecoveryTargetTier('SELF_PUBLISHED_OR_SOCIAL')).toBe(false);
    expect(isRecoveryTargetTier(undefined)).toBe(false);
  });
});

describe('Phase 5A: factual evidence assessment is symmetrical for support and contradiction', () => {
  const scenarios: Array<{
    name: string;
    build: (s: EvidenceStance) => EvidenceItem[];
    expected: FactualEvidenceOutcome;
    reason: string;
  }> = [
    {
      name: 'one established source establishes the conclusion',
      build: (s) => items(s, [established()]),
      expected: 'SUPPORTED',
      reason: 'ESTABLISHED_SOURCE',
    },
    {
      name: 'a single verified secondary source cannot establish it',
      build: (s) => items(s, [secondary('https://en.wikipedia.org/wiki/X')]),
      expected: 'INSUFFICIENT',
      reason: 'UNCORROBORATED_SECONDARY_SOURCE',
    },
    {
      name: 'two verified secondary sources on different domains corroborate',
      build: (s) =>
        items(s, [
          secondary('https://en.wikipedia.org/wiki/X'),
          secondary('https://www.britannica.com/topic/X'),
        ]),
      expected: 'SUPPORTED',
      reason: 'CORROBORATED_SECONDARY',
    },
    {
      name: 'two pages of the same registered domain are not independent',
      build: (s) =>
        items(s, [
          secondary('https://en.wikipedia.org/wiki/X'),
          secondary('https://simple.wikipedia.org/wiki/X'),
        ]),
      expected: 'INSUFFICIENT',
      reason: 'UNCORROBORATED_SECONDARY_SOURCE',
    },
    {
      name: 'a verified secondary source is not corroborated by an unverified source',
      build: (s) => items(s, [secondary('https://en.wikipedia.org/wiki/X'), unverified()]),
      expected: 'INSUFFICIENT',
      reason: 'UNCORROBORATED_SECONDARY_SOURCE',
    },
    {
      name: 'an unknown source alone establishes nothing',
      build: (s) => items(s, [unverified()]),
      expected: 'INSUFFICIENT',
      reason: 'INELIGIBLE_SOURCES_ONLY',
    },
    {
      name: 'many low-quality sources cannot collectively establish a conclusion',
      build: (s) =>
        items(s, [
          unverified('https://a.example.net/1'),
          unverified('https://b.example.net/2'),
          social('https://www.instagram.com/p/1'),
          social('https://twitter.com/x/status/1'),
        ]),
      expected: 'INSUFFICIENT',
      reason: 'INELIGIBLE_SOURCES_ONLY',
    },
    {
      name: 'an established source decides despite unverified opposing sources',
      build: (s) => {
        const opposite: EvidenceStance = s === 'SUPPORTS' ? 'CONTRADICTS' : 'SUPPORTS';
        return items(s, [established(), [social(), opposite], [unverified(), opposite]]);
      },
      expected: 'SUPPORTED',
      reason: 'ESTABLISHED_SOURCE',
    },
    {
      name: 'eligible evidence on both sides is conflicting and prevents a conclusion',
      build: (s) => {
        const opposite: EvidenceStance = s === 'SUPPORTS' ? 'CONTRADICTS' : 'SUPPORTS';
        return items(s, [
          established('https://www.nasa.gov/a'),
          [established('https://www.cdc.gov/b'), opposite],
        ]);
      },
      expected: 'CONFLICTING',
      reason: 'CONFLICTING_EVIDENCE',
    },
    {
      name: 'an uncorroborated secondary source on the other side still prevents a definitive conclusion',
      build: (s) => {
        const opposite: EvidenceStance = s === 'SUPPORTS' ? 'CONTRADICTS' : 'SUPPORTS';
        return items(s, [established(), [secondary('https://en.wikipedia.org/wiki/X'), opposite]]);
      },
      expected: 'CONFLICTING',
      reason: 'CONFLICTING_EVIDENCE',
    },
    {
      name: 'no evidence yields no conclusion',
      build: () => [],
      expected: 'INSUFFICIENT',
      reason: 'NO_EVIDENCE',
    },
  ];

  for (const scenario of scenarios) {
    it(`${scenario.name}`, () => {
      const supports = assessFactualEvidence(scenario.build('SUPPORTS'));
      const contradicts = assessFactualEvidence(scenario.build('CONTRADICTS'));

      // Support direction
      expect(supports.outcome).toBe(scenario.expected);
      expect(supports.reason).toBe(scenario.reason);
      // Contradiction direction must be the exact mirror: same thresholds, same reason
      expect(contradicts.outcome).toBe(mirror(scenario.expected));
      expect(contradicts.reason).toBe(scenario.reason);
    });
  }

  it('identifies which sources establish a conclusion', () => {
    const a = established();
    const result = assessFactualEvidence(items('SUPPORTS', [a, unverified()]));
    expect(result.establishingSourceIds).toEqual([a.id]);
  });
});

describe('Phase 5A: shared-origin signals limit corroboration without asserting dependence', () => {
  const ctx = (source: EvidenceSource, snapshot?: string, quote?: string) => ({
    source,
    snapshot,
    quote,
  });

  it('different registered domains alone produce no signal, and never prove independence', () => {
    const signals = detectDependenceSignals(
      ctx(secondary('https://en.wikipedia.org/wiki/X'), text('alpha')),
      ctx(secondary('https://www.britannica.com/topic/X'), text('omega')),
    );
    expect(signals).toEqual([]);
  });

  it('flags the same registered domain', () => {
    const signals = detectDependenceSignals(
      ctx(secondary('https://en.wikipedia.org/wiki/X')),
      ctx(secondary('https://fr.wikipedia.org/wiki/X')),
    );
    expect(signals.map((s) => s.kind)).toContain('SAME_REGISTERED_DOMAIN');
  });

  it('flags a canonical declaration pointing at the other source', () => {
    const a = secondary('https://mirror.example.net/copy', {
      canonicalUrl: 'https://www.britannica.com/topic/X',
    });
    const b = secondary('https://www.britannica.com/topic/X');
    expect(detectDependenceSignals(ctx(a), ctx(b)).map((s) => s.kind)).toContain('CANONICAL_LINK');
  });

  it('flags a direct link to the other source page', () => {
    const b = secondary('https://www.britannica.com/topic/X');
    const a = secondary('https://en.wikipedia.org/wiki/X', {
      outboundLinkUrls: ['https://www.britannica.com/topic/X/'],
    });
    expect(detectDependenceSignals(ctx(a), ctx(b)).map((s) => s.kind)).toContain(
      'LINKS_TO_OTHER_PAGE',
    );
  });

  it('does not treat a link to an unrelated page on the same site as a signal', () => {
    const b = secondary('https://www.britannica.com/topic/X');
    const a = secondary('https://en.wikipedia.org/wiki/X', {
      outboundLinkUrls: ['https://www.britannica.com/topic/SomethingElse'],
    });
    expect(detectDependenceSignals(ctx(a), ctx(b))).toEqual([]);
  });

  it('flags an attribution statement naming the other source', () => {
    const a = secondary('https://en.wikipedia.org/wiki/X');
    const b = secondary('https://www.britannica.com/topic/X');
    const signals = detectDependenceSignals(
      ctx(
        a,
        `${text('beta', 20)} This article was originally published by Britannica. ${text('gamma', 20)}`,
      ),
      ctx(b, text('delta')),
    );
    expect(signals.map((s) => s.kind)).toContain('ATTRIBUTION_STATEMENT');
  });

  it('flags heavy textual overlap between snapshots', () => {
    const shared = text('same', 120);
    const signals = detectDependenceSignals(
      ctx(secondary('https://en.wikipedia.org/wiki/X'), `${shared} ${text('uniqueA', 10)}`),
      ctx(secondary('https://www.britannica.com/topic/X'), `${shared} ${text('uniqueB', 10)}`),
    );
    expect(signals.map((s) => s.kind)).toContain('TEXT_OVERLAP');
  });

  it('does not treat a short identical factual sentence as shared origin', () => {
    const quote = 'The Eiffel Tower is located in Paris, France.';
    const signals = detectDependenceSignals(
      ctx(secondary('https://en.wikipedia.org/wiki/X'), text('p'), quote),
      ctx(secondary('https://www.britannica.com/topic/X'), text('q'), quote),
    );
    expect(signals).toEqual([]);
  });

  it('flags identical verified quotations', () => {
    const quote =
      'The structure was completed in 1889 for the World Fair and, after more than a century of continuous maintenance, it still stands 330 metres tall today.';
    const signals = detectDependenceSignals(
      ctx(secondary('https://en.wikipedia.org/wiki/X'), text('p'), quote),
      ctx(secondary('https://www.britannica.com/topic/X'), text('q'), quote.toUpperCase()),
    );
    expect(signals.map((s) => s.kind)).toContain('TEXT_OVERLAP');
  });

  it('withholds corroboration credit when a signal exists, without labelling the pair dependent', () => {
    const a = secondary('https://en.wikipedia.org/wiki/X', {
      outboundLinkUrls: ['https://www.britannica.com/topic/X'],
    });
    const b = secondary('https://www.britannica.com/topic/X');
    const result = assessFactualEvidence([
      { stance: 'SUPPORTS', context: { source: a, snapshot: text('m') } },
      { stance: 'SUPPORTS', context: { source: b, snapshot: text('n') } },
    ]);
    expect(result.outcome).toBe('INSUFFICIENT');
    expect(result.reason).toBe('UNCORROBORATED_SECONDARY_SOURCE');
    expect(result.blockedCorroborationSignals.length).toBeGreaterThan(0);
    // The signal is an observation. The record never claims confirmed dependence.
    expect(JSON.stringify(result)).not.toMatch(/DEPENDENT_CONFIRMED|CIRCULAR/);
  });
});
