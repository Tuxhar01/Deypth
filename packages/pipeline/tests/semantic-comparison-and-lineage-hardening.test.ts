import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  DiscoveredSourceCandidate,
  EvidenceSource,
} from '@ghostwriter/core';
import { StatementFramingEvidenceOutcomeSchema } from '@ghostwriter/core';
import { MockContentFetchProvider, MockLLMProvider } from '@ghostwriter/providers';
import {
  evaluateSemanticStance,
  type ComparisonModelResponse,
} from '../src/stages/claim-source-comparison';
import { EvidenceCollectionStage } from '../src/stages/evidence-collection';
import { StatementFramingStage } from '../src/stages/statement-framing';
import { ReportReconstructionStage } from '../src/stages/report-reconstruction';

function computeSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('Phase 2E.2: Live-Discovered Semantic and Lineage Corrections', () => {
  // =========================================================================
  // 1. Apparent numerical contradiction due to subset versus total
  // =========================================================================
  it('1. Apparent numerical contradiction due to subset vs total -> evaluated as INSUFFICIENT, not CONTRADICTS', () => {
    const claimText = 'The Titanic was equipped with 20 lifeboats.';

    // Case 1A: 16 boats under davits is a subset, not a refutation of 20 total
    const responseUnderDavits: ComparisonModelResponse = {
      proposedQuote:
        "I ask the Committee to remember that only sixteen boats were carried under davits in the case of the 'Titanic.'",
      stance: 'CONTRADICTS',
      relevance: 'DIRECTLY_RELEVANT',
      entityAlignment: 'SUBSET_OR_SPECIALIZATION',
      predicateRelation: 'MUTUALLY_EXCLUSIVE',
      temporalAlignment: 'EXACT_OR_CONTAINED',
      quantityScope: 'TOTAL_VS_SUBSET',
      modality: 'FACTUAL_HISTORICAL',
      evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
      contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
      quoteSubstantiatesStance: true,
      divergenceNotes: 'Source mentions 16 boats under davits while claim asserts 20 lifeboats.',
    };

    const resultDavits = evaluateSemanticStance(responseUnderDavits, true, claimText);
    expect(resultDavits.effectiveStance).toBe('INSUFFICIENT');
    expect(
      resultDavits.reasons.some((r) => r.includes('TOTAL_VS_SUBSET') || r.includes('subset')),
    ).toBe(true);

    // Case 1B: Subsets breakdown (14 standard + 2 emergency cutters) alone does not support total 20
    const responseBreakdown: ComparisonModelResponse = {
      proposedQuote: 'Titanic carried 14 standard wooden lifeboats and two emergency cutters',
      stance: 'SUPPORTS',
      relevance: 'DIRECTLY_RELEVANT',
      entityAlignment: 'SUBSET_OR_SPECIALIZATION',
      predicateRelation: 'EQUIVALENT',
      temporalAlignment: 'EXACT_OR_CONTAINED',
      quantityScope: 'TOTAL_VS_SUBSET',
      modality: 'FACTUAL_HISTORICAL',
      evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
      contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
      quoteSubstantiatesStance: true,
      divergenceNotes: 'Source lists 16 wooden lifeboats, omitting the 4 collapsibles.',
    };

    const resultBreakdown = evaluateSemanticStance(responseBreakdown, true, claimText);
    expect(resultBreakdown.effectiveStance).toBe('INSUFFICIENT');
    expect(resultBreakdown.reasons.some((r) => r.includes('TOTAL_VS_SUBSET'))).toBe(true);
  });

  // =========================================================================
  // 2. Genuine same-scope numerical contradiction
  // =========================================================================
  it('2. Genuine same-scope numerical contradiction -> confirms CONTRADICTS', () => {
    const claimText = 'The Titanic was equipped with 20 lifeboats.';

    const genuineContradiction: ComparisonModelResponse = {
      proposedQuote:
        'The Titanic was equipped with only 16 lifeboats in total on its 1912 maiden voyage.',
      stance: 'CONTRADICTS',
      relevance: 'DIRECTLY_RELEVANT',
      entityAlignment: 'EXACT_MATCH',
      predicateRelation: 'MUTUALLY_EXCLUSIVE',
      temporalAlignment: 'EXACT_OR_CONTAINED',
      quantityScope: 'EXACT_SAME_METRIC_AND_SCOPE',
      modality: 'FACTUAL_HISTORICAL',
      evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
      contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
      quoteSubstantiatesStance: true,
      divergenceNotes:
        'Source explicitly refutes total count, stating only 16 were carried in total.',
    };

    const result = evaluateSemanticStance(genuineContradiction, true, claimText);
    expect(result.effectiveStance).toBe('CONTRADICTS');
    expect(result.reasons).toHaveLength(0);
  });

  // =========================================================================
  // 3. Historical design versus final configuration
  // =========================================================================
  it('3. Historical design vs final configuration -> rejected from CONTRADICTS to INSUFFICIENT', () => {
    const claimText = 'The Titanic was equipped with 20 lifeboats.';

    const designReductionResponse: ComparisonModelResponse = {
      proposedQuote:
        'The original design called for 32 lifeboats, but White Star Line thought the boat-deck would look cluttered and reduced the number to 16',
      stance: 'CONTRADICTS',
      relevance: 'DIRECTLY_RELEVANT',
      entityAlignment: 'EXACT_MATCH',
      predicateRelation: 'MUTUALLY_EXCLUSIVE',
      temporalAlignment: 'HISTORICAL_SUPERSEDED',
      quantityScope: 'DESIGN_VS_FINAL',
      modality: 'FACTUAL_HISTORICAL',
      evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
      contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
      quoteSubstantiatesStance: true,
      divergenceNotes:
        'The original design was reduced to 16, which appears to contradict 20 lifeboats.',
    };

    const result = evaluateSemanticStance(designReductionResponse, true, claimText);
    expect(result.effectiveStance).toBe('INSUFFICIENT');
    expect(result.reasons.some((r) => r.includes('DESIGN_VS_FINAL') || r.includes('design'))).toBe(
      true,
    );
  });

  // =========================================================================
  // 4. Disputed atomic claim does not invalidate independent framing premise
  // =========================================================================
  it('4. Disputed atomic claim does not invalidate independent framing premise -> synthesizes MISLEADING_OMISSION', async () => {
    const statement =
      'The Titanic was equipped with 20 lifeboats, exceeding the British Board of Trade safety regulations at the time of its 1912 maiden voyage.';

    const claim1Id = crypto.randomUUID();
    const claim2Id = crypto.randomUUID();
    const source1Id = crypto.randomUUID();
    const source2Id = crypto.randomUUID();

    // Claim 1 is UNVERIFIABLE due to dispute
    const claim1: AtomicClaim = {
      id: claim1Id,
      claimText: 'The Titanic was equipped with 20 lifeboats.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
    };

    // Claim 2 is FACTUALLY_ACCURATE (regulations required only 16)
    const claim2: AtomicClaim = {
      id: claim2Id,
      claimText:
        "The Titanic's lifeboat count exceeded the British Board of Trade safety regulations at the time of its 1912 maiden voyage.",
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'ACCURATELY_FRAMED',
    };

    const source1: EvidenceSource = {
      id: source1Id,
      url: 'https://rmg.co.uk/titanic-regulations',
      title: 'British Board of Trade Regulations',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256('The Board of Trade required 16 lifeboats.'),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      discoveredForClaimIds: [claim2Id],
      isContextual: false,
    };

    const source2Text =
      'While complying with regulations, the 20 lifeboats had a total capacity of only 1,178 people for 2,224 passengers and crew aboard.';
    const source2: EvidenceSource = {
      id: source2Id,
      url: 'https://nationalarchives.gov.uk/titanic-inquiry',
      title: 'Titanic Inquiry Evidence',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(source2Text),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      discoveredForClaimIds: [],
      isContextual: true,
    };

    const snapshots = new Map<string, string>([
      [source1Id, 'The Board of Trade required 16 lifeboats.'],
      [source2Id, source2Text],
    ]);

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication:
          'Implies lifeboats were sufficient for all passengers by highlighting regulatory compliance.',
        hasMaterialOmission: true,
        missingContext:
          'Lifeboats had capacity for only 1,178 people, leaving over 1,000 without seats.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        semanticReasoning:
          'Regulatory compliance concealed a material life safety shortfall of over 1,000 passenger seats.',
        contextualConflictDetected: false,
        explanation:
          'The statement accurately notes regulatory compliance but materially misleads by omitting that total capacity fell over 1,000 seats short of passengers.',
        citations: [
          {
            sourceId: source2Id,
            candidateId: 'C2_1',
            exactQuote: 'total capacity of only 1,178 people for 2,224 passengers and crew aboard',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1, claim2],
      sources: [source1, source2],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.isVerified).toBe(true);
    expect(assessment.semanticSupportVerified).toBe(true);
    expect(assessment.verifiedSpans).toHaveLength(1);

    // Factual status of atomic claims must remain completely unchanged
    expect(claim1.factualStatus).toBe('UNVERIFIABLE');
    expect(claim2.factualStatus).toBe('FACTUALLY_ACCURATE');
  });

  // =========================================================================
  // 5. Essential disputed premise that requires UNDETERMINED
  // =========================================================================
  it('5. Essential disputed premise that requires UNDETERMINED -> returns PREMISE_DISPUTED', async () => {
    const statement = 'The Titanic carried 20 lifeboats.';

    const claim1Id = crypto.randomUUID();
    const source1Id = crypto.randomUUID();

    const claim1: AtomicClaim = {
      id: claim1Id,
      claimText: 'The Titanic carried 20 lifeboats.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
    };

    const source1: EvidenceSource = {
      id: source1Id,
      url: 'https://example.com/source1',
      title: 'Disputed Source',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256('Content here'),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      discoveredForClaimIds: [claim1Id],
      isContextual: true,
    };

    const snapshots = new Map<string, string>([[source1Id, 'Content here']]);

    // Model determines that framing cannot be assessed because the single premise is disputed
    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'UNDETERMINED',
        materialImplication: 'Premise is disputed.',
        hasMaterialOmission: false,
        missingContext: null,
        quoteSupportsMissingContext: false,
        isMaterialToStatement: false,
        semanticReasoning: null,
        contextualConflictDetected: false,
        explanation:
          'Framing analysis is undetermined because the essential factual premise is disputed and unverifiable.',
        citations: [],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('PREMISE_DISPUTED');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.semanticSupportVerified).toBe(false);
  });

  // =========================================================================
  // 6. REJECTED citation that is not factual refutation
  // =========================================================================
  it('6. REJECTED citation does not block statement framing synthesis', async () => {
    const statement = 'The Titanic was equipped with 20 lifeboats, exceeding safety regulations.';

    const claim1Id = crypto.randomUUID();
    const source1Id = crypto.randomUUID();
    const source2Id = crypto.randomUUID();

    const claim1: AtomicClaim = {
      id: claim1Id,
      claimText: 'The Titanic was equipped with 20 lifeboats.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'ACCURATELY_FRAMED',
    };

    const source1: EvidenceSource = {
      id: source1Id,
      url: 'https://example.com/source1',
      title: 'Source 1',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256('Snapshot text for source 1'),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      discoveredForClaimIds: [claim1Id],
      isContextual: false,
    };

    const source2: EvidenceSource = {
      id: source2Id,
      url: 'https://example.com/source2',
      title: 'Source 2 Contextual',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(
        'The lifeboats had space for 1,178 people despite regulations.',
      ),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      discoveredForClaimIds: [],
      isContextual: true,
    };

    // Comparison has REJECTED status (e.g. quote was missing from snapshot)
    const rejectedComparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim1Id,
      sourceId: source1Id,
      matchedSpans: [],
      omittedOriginalSpans: [],
      divergenceNotes: 'Quote could not be located in snapshot text.',
      comparisonStatus: 'REJECTED',
      semanticStance: 'INSUFFICIENT',
    };

    const snapshots = new Map<string, string>([
      [source1Id, 'Snapshot text for source 1'],
      [source2Id, 'The lifeboats had space for 1,178 people despite regulations.'],
    ]);

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication: 'Accurately stated.',
        hasMaterialOmission: false,
        missingContext: null,
        quoteSupportsMissingContext: false,
        isMaterialToStatement: false,
        semanticReasoning: null,
        contextualConflictDetected: false,
        explanation: 'Statement is accurately contextualized.',
        citations: [],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [rejectedComparison],
      verifications: [],
    });

    // Should NOT be blocked or marked refuted; should evaluate cleanly
    expect(assessment.framingClassification).toBe('ACCURATELY_FRAMED');
    expect(assessment.evidenceOutcome).toBe('NO_OMISSION_OBSERVED');
  });

  // =========================================================================
  // 7. Redirect preserving contextual lineage
  // =========================================================================
  it('7. Redirect preserving contextual lineage across HTTP redirects', async () => {
    const candUrl = 'http://businessinsider.com/titanic-photos';
    const finalUrl = 'https://www.businessinsider.com/titanic-photos/';

    const candidate: DiscoveredSourceCandidate = {
      id: crypto.randomUUID(),
      queryUsed: 'titanic contextual capacity',
      candidateUrl: candUrl,
      searchEngineRank: 1,
      snippet: 'Photos of the Titanic lifeboats',
      discoveredAt: new Date().toISOString(),
      origin: 'EXTERNAL_UNTRUSTED',
      isContextual: true,
    };

    const fetchBody = 'Titanic carried 20 lifeboats on its voyage.';
    const mockFetch = new MockContentFetchProvider({
      fetchHandler: async (requestedUrl) => {
        expect(requestedUrl).toBe(candUrl);
        return {
          url: finalUrl, // redirected to final canonical URL
          status: 200,
          contentType: 'text/html',
          body: fetchBody,
          sha256: computeSha256(fetchBody),
          retrievedAt: new Date().toISOString(),
        };
      },
    });

    const stage = new EvidenceCollectionStage(mockFetch);
    const { sources, errors } = await stage.executeStage({
      candidateUrls: [candUrl],
      timeoutMs: 10000,
      candidates: [candidate],
    });

    expect(errors).toHaveLength(0);
    expect(sources).toHaveLength(1);
    expect(sources[0]!.url).toBe(finalUrl);
    expect(sources[0]!.isContextual).toBe(true);
  });

  // =========================================================================
  // 8. Multiple candidates merging into one final source
  // =========================================================================
  it('8. Multiple candidates merging into one final source preserves union of claim IDs and contextual status', async () => {
    const cand1Url = 'https://example.com/page';
    const cand2Url = 'https://example.com/page#section';
    const cand3Url = 'http://example.com/page';
    const finalCanonicalUrl = 'https://example.com/page';

    const claim1Id = crypto.randomUUID();
    const claim2Id = crypto.randomUUID();

    const candidates: DiscoveredSourceCandidate[] = [
      {
        id: crypto.randomUUID(),
        claimId: claim1Id,
        queryUsed: 'claim 1 query',
        candidateUrl: cand1Url,
        searchEngineRank: 1,
        snippet: 'snippet 1',
        discoveredAt: new Date().toISOString(),
        origin: 'EXTERNAL_UNTRUSTED',
        isContextual: false,
      },
      {
        id: crypto.randomUUID(),
        claimId: claim2Id,
        queryUsed: 'claim 2 query',
        candidateUrl: cand2Url,
        searchEngineRank: 2,
        snippet: 'snippet 2',
        discoveredAt: new Date().toISOString(),
        origin: 'EXTERNAL_UNTRUSTED',
        isContextual: false,
      },
      {
        id: crypto.randomUUID(),
        queryUsed: 'contextual query',
        candidateUrl: cand3Url,
        searchEngineRank: 3,
        snippet: 'snippet 3',
        discoveredAt: new Date().toISOString(),
        origin: 'EXTERNAL_UNTRUSTED',
        isContextual: true,
      },
    ];

    const body = 'Merged content text';
    const mockFetch = new MockContentFetchProvider({
      fetchHandler: async (_url) => ({
        url: finalCanonicalUrl,
        status: 200,
        contentType: 'text/html',
        body,
        sha256: computeSha256(body),
        retrievedAt: new Date().toISOString(),
      }),
    });

    const stage = new EvidenceCollectionStage(mockFetch);
    const { sources, errors } = await stage.executeStage({
      candidateUrls: [cand1Url, cand2Url, cand3Url],
      timeoutMs: 10000,
      candidates,
    });

    expect(errors).toHaveLength(0);
    expect(sources).toHaveLength(1);

    const mergedSource = sources[0]!;
    expect(mergedSource.url).toBe(finalCanonicalUrl);
    expect(mergedSource.discoveredForClaimIds).toContain(claim1Id);
    expect(mergedSource.discoveredForClaimIds).toContain(claim2Id);
    expect(mergedSource.isContextual).toBe(true);
    expect(stage.snapshotsBySourceId.has(mergedSource.id)).toBe(true);
  });

  // =========================================================================
  // 9. Deferred framing evidence outcome when atomic claim is inaccurate
  // =========================================================================
  it('9. Deferred framing evidence outcome emits PREMISE_INACCURATE without CRYPTOGRAPHICALLY_VERIFIED', async () => {
    const statement = 'The Titanic carried 50 lifeboats.';

    const claim1Id = crypto.randomUUID();
    const source1Id = crypto.randomUUID();

    const claim1: AtomicClaim = {
      id: claim1Id,
      claimText: 'The Titanic carried 50 lifeboats.',
      factualStatus: 'FACTUALLY_INACCURATE',
      framingStatus: 'UNDETERMINED',
    };

    const source1: EvidenceSource = {
      id: source1Id,
      url: 'https://rmg.co.uk/titanic',
      title: 'Official Titanic Record',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256('Content'),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      discoveredForClaimIds: [claim1Id],
      isContextual: false,
    };

    const stage = new StatementFramingStage(new MockLLMProvider(), new Map());
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('PREMISE_INACCURATE');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.semanticSupportVerified).toBe(false);
    expect(assessment.explanation).toContain('refuted by evidence');
  });

  // =========================================================================
  // 10. Factual verdict invariance
  // =========================================================================
  it('10. Factual verdict invariance across framing and report reconstruction', async () => {
    const claim1: AtomicClaim = {
      id: crypto.randomUUID(),
      claimText: 'The Titanic was equipped with 20 lifeboats.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
    };
    const claim2: AtomicClaim = {
      id: crypto.randomUUID(),
      claimText: 'Exceeded British safety regulations.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'ACCURATELY_FRAMED',
    };

    const claimsSnapshot = JSON.stringify([claim1, claim2]);

    const reportStage = new ReportReconstructionStage();
    const { report } = await reportStage.executeStage({
      inputId: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      claims: [claim1, claim2],
      relationships: [],
      sources: [],
      evidenceSpans: [],
      contextGaps: [],
      verifications: [],
      citations: [],
      timelineEvents: [],
      hasSufficientEvidence: true,
      statementFraming: {
        id: crypto.randomUUID(),
        statement: 'Test statement',
        proposedFraming: 'UNDETERMINED',
        materialImplication: 'Test implication',
        evidenceOutcome: 'PREMISE_DISPUTED',
        supportingSourceIds: [],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation: 'Test explanation',
        isVerified: false,
        semanticSupportVerified: false,
      },
    });

    expect(report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
    expect(report.claims[1]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(JSON.stringify([claim1, claim2])).toBe(claimsSnapshot);
  });

  // =========================================================================
  // 11. Schema serialization of new framing deferral outcomes
  // =========================================================================
  it('11. Statement framing evidence outcome schema validates new deferral outcomes', () => {
    expect(StatementFramingEvidenceOutcomeSchema.parse('PREMISE_DISPUTED')).toBe(
      'PREMISE_DISPUTED',
    );
    expect(StatementFramingEvidenceOutcomeSchema.parse('PREMISE_INACCURATE')).toBe(
      'PREMISE_INACCURATE',
    );
    expect(StatementFramingEvidenceOutcomeSchema.parse('SYNTHESIS_DEFERRED')).toBe(
      'SYNTHESIS_DEFERRED',
    );

    // Rejects invalid outcomes
    expect(StatementFramingEvidenceOutcomeSchema.safeParse('INVALID_OUTCOME').success).toBe(false);
  });
});
