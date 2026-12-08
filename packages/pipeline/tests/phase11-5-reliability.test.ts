import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHALLENGE_LIMITS,
  LensAnalysisSchema,
  type DiscoveredSourceCandidate,
  type EvidenceSource,
} from '@ghostwriter/core';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { computeSha256 } from '@ghostwriter/verification';
import { buildLensAnalysis } from '../src/analysis/lens';
import { ChallengeStage } from '../src/analysis/challenge';
import { scheduleCandidates } from '../src/retrieval-scheduling';
import { ClaimSourceComparisonStage } from '../src/stages/claim-source-comparison';
import {
  EvidenceCollectionStage,
  detectUnusableSnapshotReason,
  normalizeUrl,
} from '../src/stages/evidence-collection';
import { classifyUrlTrustTier } from '../src/stages/source-quality-analysis';

describe('Phase 11.5: Discovery relevance, snapshot quality, credibility, Lens & Challenge', () => {
  it('orders claim-relevant reputable candidates ahead of off-topic authoritative hosts in scheduling and comparison', async () => {
    const claimText =
      'The Titanic carried 20 lifeboats in 1912 under British Board of Trade rules.';
    const offTopicGov: DiscoveredSourceCandidate = {
      id: crypto.randomUUID(),
      claimId: crypto.randomUUID(),
      queryUsed: 'titanic lifeboats',
      candidateUrl: 'https://www.census.gov/topics/housing.html',
      searchEngineRank: 1,
      snippet: 'Annual Housing Vacancy Survey and residential homeownership rates.',
      discoveredAt: new Date().toISOString(),
      origin: 'EXTERNAL_UNTRUSTED',
    };
    const relevantArchive: DiscoveredSourceCandidate = {
      id: crypto.randomUUID(),
      claimId: offTopicGov.claimId,
      queryUsed: 'titanic lifeboats',
      candidateUrl: 'https://www.reuters.com/history/titanic-lifeboats-1912',
      searchEngineRank: 2,
      snippet: 'The Titanic carried 20 lifeboats under 1912 British Board of Trade regulations.',
      discoveredAt: new Date().toISOString(),
      origin: 'EXTERNAL_UNTRUSTED',
    };

    const scheduled = scheduleCandidates([offTopicGov, relevantArchive], 1, { claimText });
    expect(scheduled.selected).toHaveLength(1);
    expect(scheduled.selected[0]!.candidateUrl).toBe(relevantArchive.candidateUrl);

    // Also verify ClaimSourceComparisonStage picks the relevant source first under tight budget.
    const offTopicId = crypto.randomUUID();
    const relevantId = crypto.randomUUID();
    const offTopicBody = 'Annual Housing Vacancy Survey residential homeownership rates 2024.';
    const relevantBody =
      'The Titanic carried 20 lifeboats under British Board of Trade rules in 1912.';
    const sources: EvidenceSource[] = [
      {
        id: offTopicId,
        url: offTopicGov.candidateUrl,
        title: 'US Census Housing',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: computeSha256(offTopicBody),
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'PRIMARY_OFFICIAL',
      },
      {
        id: relevantId,
        url: relevantArchive.candidateUrl,
        title: 'Titanic inquiry archive',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: computeSha256(relevantBody),
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'REPUTABLE_NEWS_AGENCY',
      },
    ];
    const snapshots = new Map<string, string>([
      [offTopicId, offTopicBody],
      [relevantId, relevantBody],
    ]);
    const comparedHosts: string[] = [];
    const llm = new MockLLMProvider({
      structuredHandler: async (prompt) => {
        comparedHosts.push(prompt);
        return {
          semanticStance: 'NEUTRAL',
          reasoning: 'Mock check',
        };
      },
    });
    const stage = new ClaimSourceComparisonStage(llm, snapshots, {
      concurrency: 1,
      maxComparisonsPerClaim: 1,
    });
    const out = await stage.executeStage({
      claims: [
        {
          id: offTopicGov.claimId!,
          documentId: crypto.randomUUID(),
          claimText,
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
          origin: 'MODEL_GENERATED',
          extractedAt: new Date().toISOString(),
        },
      ],
      sources,
    });
    expect(out.comparisons).toHaveLength(1);
    expect(out.comparisons[0]!.sourceId).toBe(relevantId);
  });

  it('classifies restricted accredited academic domains and normalizes tracking params without lowercasing paths', () => {
    expect(classifyUrlTrustTier('https://www.ox.ac.uk/research/paper').trustTier).toBe(
      'PEER_REVIEWED_ACADEMIC',
    );
    expect(classifyUrlTrustTier('https://anu.edu.au/study').trustTier).toBe(
      'PEER_REVIEWED_ACADEMIC',
    );
    expect(classifyUrlTrustTier('https://www.u-tokyo.ac.jp/en/').trustTier).toBe(
      'PEER_REVIEWED_ACADEMIC',
    );
    expect(classifyUrlTrustTier('https://randomblog.com/ac.uk').trustTier).toBe(
      'UNKNOWN_UNVERIFIED',
    );

    const u1 = normalizeUrl(
      'https://Example.COM/Wiki/CaseSensitivePath/?utm_source=x&id=42&fbclid=abc#frag',
    );
    const u2 = normalizeUrl('https://example.com/Wiki/CaseSensitivePath?id=42');
    expect(u1).toBe('https://example.com/Wiki/CaseSensitivePath?id=42');
    expect(u1).toBe(u2);
  });

  it('filters access challenges, Cloudflare/CAPTCHA gates and error interstitials before comparisons', async () => {
    const cfPage =
      'Just a moment... Checking if the site connection is secure. Enable JavaScript and cookies to continue. Cloudflare Ray ID: abc123.';
    const usablePage = 'Official archival report confirming 20 lifeboats on the Titanic in 1912.';

    expect(detectUnusableSnapshotReason(cfPage)).toBe('ACCESS_CHALLENGE_PAGE');
    expect(detectUnusableSnapshotReason('')).toBe('EMPTY_SNAPSHOT');
    expect(detectUnusableSnapshotReason('404 Not Found')).toBe('HTTP_ERROR_PAGE');
    expect(detectUnusableSnapshotReason(usablePage)).toBeNull();

    const fetch = new MockContentFetchProvider({
      urlMap: {
        'https://blocked.example.com/article': { body: cfPage },
        'https://rmg.co.uk/titanic': { body: usablePage },
      },
    });
    const stage = new EvidenceCollectionStage(fetch);
    const out = await stage.executeStage({
      candidateUrls: ['https://blocked.example.com/article', 'https://rmg.co.uk/titanic'],
      timeoutMs: 5000,
    });
    expect(out.sources).toHaveLength(1);
    expect(out.sources[0]!.url).toBe('https://rmg.co.uk/titanic');
    expect(out.metrics?.fetchesFailed).toBe(1);
    expect(out.errors.some((e) => e.errorCode === 'FETCH_UNUSABLE_SNAPSHOT')).toBe(true);
  });

  it('does not falsely return INCOMPLETE_EXECUTION when Challenge completes all 6 budgeted comparisons cleanly over unknown sources', async () => {
    const claimId = crypto.randomUUID();
    const unknownUrls = Array.from(
      { length: 8 },
      (_, i) => `https://unknown-site-${i}.example${i}.org/article`,
    );
    const body = 'A general commentary article mentioning nothing decisive.';
    const search = new MockSearchProvider({
      searchHandler: async () =>
        unknownUrls.map((url, i) => ({
          url,
          title: `Result ${i}`,
          snippet: 'population growth figures commentary',
        })),
    });
    const fetch = new MockContentFetchProvider({
      urlMap: Object.fromEntries(unknownUrls.map((u) => [u, { body }])),
    });
    const llm = new MockLLMProvider({
      structuredHandler: async () => ({
        stance: 'INSUFFICIENT',
        proposedQuote: '',
        relevance: 'TANGENTIAL',
        entityAlignment: 'UNVERIFIED',
        temporalAlignment: 'UNSPECIFIED',
        modality: 'COMMENTARY',
        contextCompleteness: 'FRAGMENTARY',
        quoteSupportsVerdict: false,
        divergenceNotes: 'Not relevant.',
      }),
    });

    const stage = new ChallengeStage({
      llmProvider: llm,
      searchProvider: search,
      fetchProvider: fetch,
    });
    const out = await stage.execute({
      challengeId: crypto.randomUUID(),
      parentInvestigationId: crypto.randomUUID(),
      request: { claimId, mode: 'COUNTEREVIDENCE', target: 'CLAIM' },
      claim: {
        id: claimId,
        claimText: 'National population growth reached 1.4 billion in 2023.',
        factualStatus: 'UNVERIFIABLE',
      },
      parentSources: [],
      parentSnapshots: new Map(),
      parentCitations: [],
      comparedSourceIds: new Set(),
      limits: { ...DEFAULT_CHALLENGE_LIMITS, maxHypothesisRequests: 0 },
    });

    expect(out.result.coverage.comparisonsRun).toBe(DEFAULT_CHALLENGE_LIMITS.maxComparisons);
    expect(out.result.outcome).not.toBe('INCOMPLETE_EXECUTION');
    expect(out.result.outcome).toBe('INSUFFICIENT_EVIDENCE');
    expect(out.result.coverage.complete).toBe(true);
  });

  it('Lens distinguishes insufficient contextual evidence from no material omission identified', () => {
    const claimId = crypto.randomUUID();
    const lens = buildLensAnalysis({
      statement: 'India GDP grew rapidly.',
      claims: [{ id: claimId, claimText: 'India GDP grew rapidly.' }],
      sources: [],
      statementFraming: {
        framingClassification: 'UNDETERMINED',
        evidenceOutcome: 'INSUFFICIENT_EVIDENCE',
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: 'INSUFFICIENT',
        explanation: 'Not enough contextual evidence.',
        verifiedSpans: [],
      },
      evidenceCoverage: { framingEvaluated: true, evaluatedContextualSourcesCount: 0 },
    });
    expect(LensAnalysisSchema.safeParse(lens).success).toBe(true);
    expect(lens.notice).toMatch(/^Insufficient contextual evidence/i);
    expect(lens.notice).not.toMatch(/^No material omission identified/);
  });

  it('Phase 11.6 guard: ClaimExtractionStage excludes [Draft context: ...] ranges so sibling fragments cannot cross-attribute', async () => {
    const sent = 'The Titanic carried 20 lifeboats, exceeding Board of Trade rules.';
    const frag1 = 'The Titanic carried 20 lifeboats';
    const frag2 = 'exceeding Board of Trade rules';
    const block1 = `${frag1} [Draft context: ${sent}]`;
    const block2 = `${frag2} [Draft context: ${sent}]`;
    const rawContent = `${block1}\n\n${block2}`;
    const excludeStart = rawContent.indexOf(' [Draft context:', block1.length + 2);
    const excludeContextRanges: Array<[number, number]> = [[excludeStart, rawContent.length]];

    const { ClaimExtractionStage } = await import('../src/stages/claim-extraction');
    const stage = new ClaimExtractionStage(
      new MockLLMProvider({
        structuredHandler: async () => ({
          claims: [
            { claimText: frag1, quoteInInput: frag1 },
            // Second item quotes frag1 again — must NOT bind inside block2's [Draft context: ...] suffix!
            { claimText: frag1, quoteInInput: frag1 },
          ],
        }),
      }),
    );
    const out = await stage.executeStage(
      { documentId: crypto.randomUUID(), rawContent },
      { excludeContextRanges },
    );
    // First binds inside block1 prefix; second also falls back cleanly to block1 prefix (never block2's context range!).
    expect(out.claims[0]!.span?.startOffset).toBe(0);
    expect(out.claims[1]!.span?.endOffset).toBeLessThanOrEqual(block1.length);
  });
});
