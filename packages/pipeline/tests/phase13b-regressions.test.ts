import { describe, expect, it } from 'vitest';
import { computeSha256 } from '@ghostwriter/verification';
import {
  analyzeStatementNumbers,
  type AtomicClaim,
  type CompareClaim,
  type DiscoveredSourceCandidate,
  type EvidenceSource,
} from '@ghostwriter/core';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  ProviderBudgetCoordinator,
} from '@ghostwriter/providers';
import {
  ChallengeStage,
  ClaimSourceComparisonStage,
  StatementFramingStage,
  classifyPair,
  prioritizeClaim,
} from '../src/index';
import { buildNarrativeObservations } from '../src/compare/narrative';
import { claimFeatures } from '../src/compare/features';

describe('Phase 13B intelligence and evidence-integrity regressions', () => {
  it('detects percentage-point vs relative-reduction confusion in both directions', () => {
    const draft =
      "The city's unemployment rate fell from 10% in 2022 to 8% in 2023, representing a 20-percentage-point reduction. This proves that the government's new employment policy was responsible for the improvement. The policy was therefore an unquestionable success.";
    const analysis = analyzeStatementNumbers(draft);
    const ppFinding = analysis.items.find((i) => i.category === 'PERCENTAGE_POINT_CONFUSION');
    expect(ppFinding).toBeDefined();
    expect(ppFinding?.status).toBe('ESTABLISHED');
    expect(ppFinding?.explanation).toContain('2 percentage points');
    expect(ppFinding?.explanation).toContain('20 percent');
  });

  it('prioritizes causal assertions and distinguishes evaluative opinion in Review triage', () => {
    const now = new Date('2026-12-09T00:00:00Z');
    const causal = prioritizeClaim(
      "This proves that the government's new employment policy was responsible for the improvement.",
      "This proves that the government's new employment policy was responsible for the improvement.",
      true,
      false,
      now,
    );
    expect(causal.score).toBeGreaterThan(0);
    expect(causal.reasons).toContain('CAUSAL_CLAIM');

    const opinion = prioritizeClaim(
      'The policy was therefore an unquestionable success.',
      'The policy was therefore an unquestionable success.',
      true,
      false,
      now,
    );
    expect(opinion.score).toBe(0);
    expect(opinion.reasons).toContain('NOT_A_FACTUAL_ASSERTION');
  });

  it('yields extra comparisons on already-established claims when unresolved claims need budget', async () => {
    const claims: AtomicClaim[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        claimText: 'Claim one is established early.',
        origin: 'MODEL_GENERATED',
        extractedAt: '2026-12-09T00:00:00Z',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        claimText: 'The observatory opened in 1995.',
        origin: 'MODEL_GENERATED',
        extractedAt: '2026-12-09T00:00:00Z',
      },
    ];
    const snap1 = 'Claim one is established early by official records.';
    const snap2 = 'The observatory opened in 1995 in Hawaii.';
    const sources: EvidenceSource[] = [
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        url: 'https://www.nasa.gov/doc1',
        title: 'NASA Doc 1',
        trustTier: 'PRIMARY_OFFICIAL',
        snapshotHashSha256: computeSha256(snap1),
        retrievedAt: '2026-12-09T00:00:00Z',
      },
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        url: 'https://www.nist.gov/doc2',
        title: 'NIST Doc 2',
        trustTier: 'PRIMARY_OFFICIAL',
        snapshotHashSha256: computeSha256(snap2),
        retrievedAt: '2026-12-09T00:00:00Z',
      },
    ];
    const snapshots = new Map<string, string>([
      [sources[0]!.id, snap1],
      [sources[1]!.id, snap2],
    ]);
    const candidates: DiscoveredSourceCandidate[] = [];
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 3,
      protectedComparisonBudget: 2,
      reservedForFraming: 0,
      framingReserveMs: 0,
      reservedFramingWindowSlots: 0,
    });
    const llm = new MockLLMProvider({
      structuredHandler: async (prompt) => {
        if (prompt.includes('Claim: "Claim one')) {
          return {
            proposedQuote: 'Claim one is established early by official records.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            quoteSubstantiatesStance: true,
          };
        }
        return {
          proposedQuote: 'The observatory opened in 1995 in Hawaii.',
          stance: 'SUPPORTS',
          relevance: 'DIRECTLY_RELEVANT',
          entityAlignment: 'EXACT_MATCH',
          predicateRelation: 'EQUIVALENT',
          temporalAlignment: 'EXACT_OR_CONTAINED',
          modality: 'FACTUAL_HISTORICAL',
          evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
          contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
          quoteSupportsVerdict: true,
          quoteSubstantiatesStance: true,
        };
      },
    });
    const stage = new ClaimSourceComparisonStage(llm, snapshots, {
      concurrency: 1,
      maxComparisonsPerClaim: 2,
      budgetCoordinator: coordinator,
    });
    const out = await stage.executeStage({ claims, sources, candidates });
    const claim2Matches = out.comparisons.filter((c) => c.claimId === claims[1]!.id);
    expect(claim2Matches.some((c) => c.matchedSpans.length > 0)).toBe(true);
  });

  it('suppresses unverified missingContext when framing cites a fabricated candidateId', async () => {
    const srcId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const snap = 'Official lifeboat regulations required 16 boats for ships over 10,000 tons.';
    const snapshots = new Map<string, string>([[srcId, snap]]);
    const llm = new MockLLMProvider({
      structuredHandler: async () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Ship lacked adequate boats for all passengers.',
        hasMaterialOmission: true,
        missingContext: 'Unverified model omission narrative that should be cleared.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Unverified model explanation.',
        citations: [{ sourceId: srcId, candidateId: 'NONEXISTENT_99' }],
      }),
    });
    const stage = new StatementFramingStage(llm, snapshots);
    const { assessment } = await stage.executeStage({
      statement: 'The ship carried 20 lifeboats.',
      documentId: '33333333-3333-4333-8333-333333333333',
      claims: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          claimText: 'The ship carried 20 lifeboats.',
          factualStatus: 'FACTUALLY_ACCURATE',
          origin: 'MODEL_GENERATED',
          extractedAt: '2026-12-09T00:00:00Z',
        },
      ],
      sources: [
        {
          id: srcId,
          url: 'https://www.rmg.co.uk/test',
          title: 'RMG',
          trustTier: 'PRIMARY_OFFICIAL',
          snapshotHashSha256: computeSha256(snap),
          retrievedAt: '2026-12-09T00:00:00Z',
          isContextual: true,
        },
      ],
      comparisons: [],
      verifications: [],
    });
    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.evidenceOutcome).toBe('QUOTE_NOT_IN_SNAPSHOT');
    expect(assessment.missingContext).toBeUndefined();
  });

  it('reuses uncompared parent snapshots in Challenge Round 0', async () => {
    const claimId = '11111111-1111-4111-8111-111111111111';
    const srcId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const snap = 'Official Hansard record states the 1894 rules were outdated by 1912.';
    const stage = new ChallengeStage({
      llmProvider: new MockLLMProvider({
        structuredHandler: async () => ({
          proposedQuote: 'Official Hansard record states the 1894 rules were outdated by 1912.',
          stance: 'INSUFFICIENT',
          relevance: 'DIRECTLY_RELEVANT',
          hasMaterialOmission: true,
          omittedContext: 'Official Hansard record states the 1894 rules were outdated by 1912.',
          materialOmissionExplanation: 'Adds regulatory scope qualification.',
        }),
      }),
      searchProvider: new MockSearchProvider({}),
      fetchProvider: new MockContentFetchProvider({}),
    });
    const out = await stage.execute({
      challengeId: '44444444-4444-4444-8444-444444444444',
      parentInvestigationId: '55555555-5555-4555-8555-555555555555',
      request: { claimId, target: 'CLAIM', mode: 'SCOPE_QUALIFICATION' },
      claim: {
        id: claimId,
        claimText: 'The ship exceeded safety regulations.',
        factualStatus: 'FACTUALLY_ACCURATE',
      },
      parentSources: [
        {
          id: srcId,
          url: 'https://api.parliament.uk/historic-hansard/test',
          title: 'Hansard',
          trustTier: 'PRIMARY_OFFICIAL',
          snapshotHashSha256: computeSha256(snap),
          retrievedAt: '2026-12-09T00:00:00Z',
          discoveredForClaimIds: [claimId],
        },
      ],
      parentSnapshots: new Map([[srcId, snap]]),
      parentCitations: [],
      comparedSourceIds: new Set<string>(),
      limits: {
        maxRounds: 1,
        maxQueries: 1,
        maxCandidateUrls: 2,
        maxNewSnapshots: 0,
        maxComparisons: 2,
        maxHypothesisRequests: 0,
      },
    });
    expect(out.result.coverage.snapshotsReused).toBe(1);
  });

  it('establishes relative vs percentage-point equivalence with baseline context and suppresses redundant time-window warnings', () => {
    const baseline = 'The city unemployment rate fell from 10% in 2022 to 8% in 2023.';
    const t1 = 'This represents a 20% reduction in unemployment.';
    const t2 = 'This represents a 2 percentage point reduction in unemployment.';
    const rel = classifyPair(
      {
        id: 'c1',
        text: t1,
        features: claimFeatures(t1),
        lowConfidenceOcr: false,
        documentChanges: [baseline],
      },
      {
        id: 'c2',
        text: t2,
        features: claimFeatures(t2),
        lowConfidenceOcr: false,
        documentChanges: [],
      },
    );
    expect(rel.numerical?.status).toBe('CONDITIONALLY_COMPATIBLE');
    expect(rel.numerical?.method).toBe('RELATIVE_CHANGE');

    // Suppress repetitive DIFFERENT_TIME_WINDOW when both docs cover 2022 and 2023
    const mkClaim = (id: string, docId: string, year: string): CompareClaim => ({
      id,
      documentId: docId,
      text: `Rate in ${year}`,
      located: true,
      lowConfidenceOcr: false,
      modality: 'FACTUAL',
      negated: false,
      quantities: [],
      regions: [],
      ambiguous: false,
      scope: {
        ENTITY: null,
        METRIC: null,
        TIME_PERIOD: year,
        GEOGRAPHY: null,
        POPULATION: null,
        UNIT: null,
        DEFINITION: null,
        PREDICATE: null,
        MODALITY: null,
        ATTRIBUTION: null,
      },
      span: {
        claimId: id,
        documentId: docId,
        scopeStart: 0,
        scopeEnd: 10,
        quote: `Rate in ${year}`,
        quoteSha256: computeSha256(`Rate in ${year}`),
      },
    });
    const cA1 = mkClaim('a1', 'docA', '2022');
    const cA2 = mkClaim('a2', 'docA', '2023');
    const cB1 = mkClaim('b1', 'docB', '2022');
    const cB2 = mkClaim('b2', 'docB', '2023');
    const obs = buildNarrativeObservations({
      claims: [cA1, cA2, cB1, cB2],
      relationships: [
        {
          id: 'r1',
          type: 'TEMPORAL_DIFFERENCE',
          claimIds: ['a1', 'b2'],
          documentIds: ['docA', 'docB'],
          spans: [cA1.span!, cB2.span!],
          scopeComparison: {
            ENTITY: 'UNKNOWN',
            METRIC: 'UNKNOWN',
            TIME_PERIOD: 'DIFFERENT',
            GEOGRAPHY: 'UNKNOWN',
            POPULATION: 'UNKNOWN',
            UNIT: 'UNKNOWN',
            DEFINITION: 'UNKNOWN',
            PREDICATE: 'UNKNOWN',
            MODALITY: 'MATCH',
            ATTRIBUTION: 'MATCH',
          },
          epistemic: 'OBSERVED',
          derivation: 'DETERMINISTIC_SCOPE',
          explanation: 'Different years',
          uncertainty: [],
          externalVerification: 'NOT_EXTERNALLY_VERIFIED',
        },
      ],
      headlineRelationships: [],
      completeDocuments: new Set(['docA', 'docB']),
      omittedPairs: new Set(),
      candidateClaimIds: new Map(),
      documentLabel: (d) => d,
      maxAbsenceObservations: 5,
    });
    expect(obs.observations.filter((o) => o.kind === 'DIFFERENT_TIME_WINDOW')).toHaveLength(0);
  });
});
