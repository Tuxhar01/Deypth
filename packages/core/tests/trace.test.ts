import { describe, expect, it } from 'vitest';
import {
  TRACE_LIMITS,
  buildTraceGraph,
  traceNeighborhood,
  traceNodeId,
  validateTraceGraph,
  type ChallengeResult,
  type TraceReportInput,
} from '../src';

const INV = '10000000-0000-4000-8000-000000000001';
const CLAIM = '10000000-0000-4000-8000-000000000002';
const S1 = '10000000-0000-4000-8000-000000000003';
const S2 = '10000000-0000-4000-8000-000000000004';
const CIT = '10000000-0000-4000-8000-000000000005';
const SPAN = '10000000-0000-4000-8000-000000000006';
const HASH = 'b'.repeat(64);

function report(overrides: Partial<TraceReportInput> = {}): TraceReportInput {
  return {
    investigationId: INV,
    submittedText: 'The bridge opened in 1932.',
    claims: [
      { id: CLAIM, claimText: 'The bridge opened in 1932.', factualStatus: 'FACTUALLY_ACCURATE' },
    ],
    sources: [
      {
        id: S1,
        url: 'https://agency.example.com/a',
        title: 'Agency',
        trustTier: 'REPUTABLE_NEWS_AGENCY',
        snapshotHashSha256: HASH,
        retrievedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: S2,
        url: 'https://mirror.example.org/b',
        title: '<img src=x onerror=alert(1)>',
        trustTier: 'SECONDARY_REPORTING',
        snapshotHashSha256: 'c'.repeat(64),
        retrievedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    citations: [
      {
        id: CIT,
        claimId: CLAIM,
        sourceId: S1,
        quotation: 'The bridge opened to traffic in 1932.',
        offsets: { startOffset: 10, endOffset: 47 },
        spanHashSha256: HASH,
        verificationStatus: 'EXACT_MATCH_VERIFIED',
        evidenceSpanId: SPAN,
        stance: 'SUPPORTS',
        verdictRole: 'ESTABLISHED_VERDICT',
        evidenceClass: 'ESTABLISHED',
      },
    ],
    statementFraming: {
      framingClassification: 'ACCURATELY_FRAMED',
      // The same span as the citation: one passage node, not two.
      verifiedSpans: [
        {
          sourceId: S1,
          spanId: SPAN,
          exactText: 'The bridge opened to traffic in 1932.',
          startOffset: 10,
          endOffset: 47,
          isVerified: true,
        },
      ],
    },
    sourceLineage: {
      version: 'lineage/1',
      sources: [
        { sourceId: S1, registeredDomain: 'example.com', linksToSourceIds: [] },
        {
          sourceId: S2,
          registeredDomain: 'example.org',
          canonicalUrlDeclared: 'https://agency.example.com/a',
          linksToSourceIds: [S1],
        },
      ],
      pairs: [{ sourceIds: [S1, S2], signals: [{ kind: 'CANONICAL_LINK', detail: 'declared' }] }],
      attributions: [{ fromSourceId: S2, toSourceId: S1 }],
      coverage: { pageMetadataAvailable: true, snapshotsCompared: 1, limitations: [] },
    },
    ...overrides,
  };
}

describe('Phase 8 Trace: grounded, deterministic, bounded', () => {
  it('builds a valid graph whose nodes reference existing entities', () => {
    const g = buildTraceGraph(report());
    expect(validateTraceGraph(g).ok).toBe(true);
    const refs = new Set(g.nodes.map((n) => n.refId));
    expect(refs.has(CLAIM)).toBe(true);
    expect(refs.has(S1)).toBe(true);
    expect(refs.has(SPAN)).toBe(true);
    expect(g.nodes.filter((n) => n.type === 'PASSAGE')).toHaveLength(1);
    // No invented entities: only the two report sources exist as sources.
    expect(
      g.nodes
        .filter((n) => n.type === 'SOURCE')
        .map((n) => n.refId)
        .sort(),
    ).toEqual([S1, S2].sort());
  });

  it('labels support as model-inferred under the policy, and lineage as observed or declared signals', () => {
    const g = buildTraceGraph(report());
    const support = g.edges.find((e) => e.type === 'SUPPORTS')!;
    expect(support.epistemic).toBe('MODEL_INFERRED');
    expect(support.verification).toBe('POLICY_ASSIGNED');
    const link = g.edges.find((e) => e.type === 'LINKS_TO')!;
    expect(link.epistemic).toBe('OBSERVED');
    expect(link.uncertainty).toMatch(/not that the target corroborates/);
    const canonical = g.edges.find((e) => e.type === 'DECLARES_CANONICAL')!;
    expect(canonical.epistemic).toBe('SOURCE_ATTRIBUTED');
    expect(canonical.uncertainty).toMatch(/not verified ownership/);
    expect(g.edges.find((e) => e.type === 'ATTRIBUTES_TO')?.from).toBe(traceNodeId('SOURCE', S2));
    const shared = g.edges.find((e) => e.type === 'POSSIBLE_SHARED_ORIGIN')!;
    expect(shared.verification).toBe('SIGNAL_ONLY');
    expect(shared.uncertainty).toMatch(/Possible dependency only/);
  });

  it('is deterministic and keeps untrusted labels as plain text', () => {
    expect(buildTraceGraph(report())).toEqual(buildTraceGraph(report()));
    const s2 = buildTraceGraph(report()).nodes.find((n) => n.refId === S2)!;
    expect(s2.label).toBe('<img src=x onerror=alert(1)>');
  });

  it('older reports without lens or lineage stay compatible and say so', () => {
    const g = buildTraceGraph(
      report({ sourceLineage: undefined, lens: undefined, statementFraming: undefined }),
    );
    expect(validateTraceGraph(g).ok).toBe(true);
    expect(g.coverage.lineageAvailable).toBe(false);
    expect(g.coverage.limitations.join(' ')).toMatch(/before Phase 8/);
  });

  it('caps oversized graphs and reports what was omitted', () => {
    const many = Array.from({ length: 700 }, (_, i) => ({
      id: `20000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      claimId: CLAIM,
      sourceId: S1,
      quotation: `Passage ${i}`,
      offsets: { startOffset: i, endOffset: i + 5 },
      spanHashSha256: HASH,
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      stance: 'SUPPORTS',
    }));
    const g = buildTraceGraph(report({ citations: many }));
    expect(g.nodes.length).toBeLessThanOrEqual(TRACE_LIMITS.maxNodes);
    expect(g.edges.length).toBeLessThanOrEqual(TRACE_LIMITS.maxEdges);
    expect(g.coverage.truncated).toBe(true);
    expect(g.coverage.omittedNodes).toBeGreaterThan(0);
    expect(validateTraceGraph(g).ok).toBe(true);
  });

  it('rejects invalid graph references, duplicates and self-edges', () => {
    const g = buildTraceGraph(report());
    const dangling = {
      ...g,
      edges: [
        ...g.edges,
        { ...g.edges[0]!, id: 'e-ffffffffffffffff', to: 'n-claim-0000000000000000' },
      ],
    };
    const v1 = validateTraceGraph(dangling);
    expect(v1.ok).toBe(false);
    if (!v1.ok) expect(v1.issues.map((i) => i.code)).toContain('DANGLING_EDGE');
    const dup = { ...g, nodes: [...g.nodes, g.nodes[0]!] };
    const v2 = validateTraceGraph(dup);
    if (!v2.ok) expect(v2.issues.map((i) => i.code)).toContain('DUPLICATE_NODE');
    const self = {
      ...g,
      edges: [{ ...g.edges[0]!, id: 'e-eeeeeeeeeeeeeeee', to: g.edges[0]!.from }],
    };
    const v3 = validateTraceGraph(self);
    if (!v3.ok) expect(v3.issues.map((i) => i.code)).toContain('SELF_EDGE');
    expect(validateTraceGraph({ nonsense: true }).ok).toBe(false);
  });

  it('handles cyclic relationships safely', () => {
    const g = buildTraceGraph(
      report({
        sourceLineage: {
          version: 'lineage/1',
          sources: [
            { sourceId: S1, registeredDomain: 'example.com', linksToSourceIds: [S2] },
            { sourceId: S2, registeredDomain: 'example.org', linksToSourceIds: [S1] },
          ],
          pairs: [],
          attributions: [],
          coverage: { pageMetadataAvailable: true, snapshotsCompared: 0, limitations: [] },
        },
      }),
    );
    expect(g.edges.filter((e) => e.type === 'LINKS_TO')).toHaveLength(2);
    const reach = traceNeighborhood(g, traceNodeId('SOURCE', S1), 10);
    expect(reach.has(traceNodeId('SOURCE', S2))).toBe(true);
  });

  it('includes Challenge results linked to their target claim without changing the claim', () => {
    const challenge = {
      version: 'challenge/1',
      challengeId: '30000000-0000-4000-8000-000000000001',
      parentInvestigationId: INV,
      request: { claimId: CLAIM, mode: 'COUNTEREVIDENCE', target: 'CLAIM' },
      target: { claimId: CLAIM, claimText: 'The bridge opened in 1932.' },
      originalAssessment: {
        factualStatus: 'FACTUALLY_ACCURATE',
        supportingSourceIds: [S1],
        contradictingSourceIds: [],
      },
      limits: {
        maxQueries: 4,
        maxRounds: 2,
        maxCandidateUrls: 12,
        maxNewSnapshots: 6,
        maxComparisons: 6,
        maxHypothesisRequests: 1,
      },
      strategies: [],
      sources: [],
      passages: [],
      alternativeExplanations: [],
      dependenceSignals: [],
      outcome: 'NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE',
      combinedPolicyOutcome: 'SUPPORTED',
      combinedPolicyReason: 'ESTABLISHED_SOURCE',
      unresolvedQuestions: [],
      uncertainty: [],
      coverage: {
        queriesRun: 2,
        roundsRun: 1,
        candidateUrls: 0,
        snapshotsReused: 0,
        snapshotsFetched: 0,
        comparisonsRun: 0,
        complete: true,
        limitations: [],
      },
      resources: {
        modelRequests: 0,
        searchRequests: 2,
        fetches: 0,
        reservedModelRequests: 8,
        durationMs: 10,
      },
      summary: 'No material counterevidence.',
      generatedAt: '2026-12-07T00:00:00.000Z',
    } as ChallengeResult;
    const g = buildTraceGraph(report(), [challenge]);
    const edge = g.edges.find((e) => e.type === 'CHALLENGES')!;
    expect(edge.to).toBe(traceNodeId('CLAIM', CLAIM));
    expect(g.nodes.find((n) => n.refId === CLAIM)!.attributes['factualStatus']).toBe(
      'FACTUALLY_ACCURATE',
    );
    expect(g.coverage.challengesIncluded).toBe(1);
  });
});
