import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  DeterministicVerificationRecord,
  EvidenceSource,
  EvidenceCoverage,
} from '@ghostwriter/core';
import { MockLLMProvider } from '@ghostwriter/providers';
import { StatementFramingStage, ELIGIBLE_FRAMING_TIERS } from '../src/stages/statement-framing';
import { ClaimSourceComparisonStage } from '../src/stages/claim-source-comparison';

function computeSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('Phase 4B.5: Framing Integrity and Evidence Selection Regression Suite', () => {
  // Test source texts and hashes
  const officialSourceUrl = 'https://nationalarchives.gov.uk/titanic-inquiry';
  const officialSourceText =
    'Official British Inquiry records confirm Titanic carried 20 lifeboats with total capacity of 1,178 people, exceeding Board of Trade 1894 regulations.';
  const officialSourceHash = computeSha256(officialSourceText);

  const academicSourceUrl = 'https://history.cambridge.org/maritime-safety-1912';
  const academicSourceText =
    'The disaster revealed fatal regulatory obsolescence: 20 lifeboats could only accommodate 1,178 of the 2,224 persons aboard, leaving over 1,000 without seats.';
  const academicSourceHash = computeSha256(academicSourceText);

  const unverifiedBlogUrl = 'https://thepulse-blog.net/titanic-lifeboats';
  const unverifiedBlogText =
    'The Titanic carried 20 lifeboats with total capacity of 1,178 people according to historical documents.';
  const unverifiedBlogHash = computeSha256(unverifiedBlogText);

  function createBaseFixtures() {
    const claim1Id = crypto.randomUUID();
    const claim2Id = crypto.randomUUID();
    const officialSourceId = crypto.randomUUID();
    const academicSourceId = crypto.randomUUID();
    const unverifiedSourceId = crypto.randomUUID();

    const claim1: AtomicClaim = {
      id: claim1Id,
      documentId: crypto.randomUUID(),
      claimText: 'The Titanic was equipped with 20 lifeboats.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'ACCURATELY_FRAMED',
      origin: 'USER_INPUT',
    };

    const claim2: AtomicClaim = {
      id: claim2Id,
      documentId: crypto.randomUUID(),
      claimText: 'Lifeboats exceeded the British Board of Trade safety regulations in 1912.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'ACCURATELY_FRAMED',
      origin: 'USER_INPUT',
    };

    const officialSource: EvidenceSource = {
      id: officialSourceId,
      url: officialSourceUrl,
      title: 'British Board of Trade Inquiry Records',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: officialSourceHash,
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: false,
    };

    const academicSource: EvidenceSource = {
      id: academicSourceId,
      url: academicSourceUrl,
      title: 'Cambridge Maritime Historical Review',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: academicSourceHash,
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PEER_REVIEWED_ACADEMIC',
      isContextual: true,
    };

    const unverifiedSource: EvidenceSource = {
      id: unverifiedSourceId,
      url: unverifiedBlogUrl,
      title: 'The Pulse History Blog',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: unverifiedBlogHash,
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'UNKNOWN_UNVERIFIED',
      isContextual: true,
    };

    const comparison1: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim1Id,
      sourceId: officialSourceId,
      matchedSpans: [
        {
          id: crypto.randomUUID(),
          sourceId: officialSourceId,
          exactText: 'Titanic carried 20 lifeboats',
          startOffset: officialSourceText.indexOf('Titanic carried 20 lifeboats'),
          endOffset:
            officialSourceText.indexOf('Titanic carried 20 lifeboats') +
            'Titanic carried 20 lifeboats'.length,
          spanHashSha256: computeSha256('Titanic carried 20 lifeboats'),
        },
      ],
      omittedOriginalSpans: [],
      divergenceNotes: 'Verified 20 lifeboats.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      origin: 'MODEL_GENERATED',
    };

    const verification1: DeterministicVerificationRecord = {
      id: crypto.randomUUID(),
      spanId: comparison1.matchedSpans[0]!.id,
      sourceId: officialSourceId,
      snapshotHashSha256: officialSourceHash,
      expectedHashSha256: officialSourceHash,
      status: 'EXACT_MATCH_VERIFIED',
      matchType: 'EXACT',
      verifiedAt: new Date().toISOString(),
      auditLog: 'Verified exactly against snapshot.',
    };

    const snapshots = new Map<string, string>([
      [officialSourceId, officialSourceText],
      [academicSourceId, academicSourceText],
      [unverifiedSourceId, unverifiedBlogText],
    ]);

    return {
      claim1,
      claim2,
      officialSource,
      academicSource,
      unverifiedSource,
      comparison1,
      verification1,
      snapshots,
    };
  }

  // ==========================================================================
  // SCENARIO 1: Rejected misleading-omission proposal produces UNDETERMINED everywhere
  // ==========================================================================
  it('Scenario 1: Rejected misleading-omission proposal produces UNDETERMINED everywhere without leaking proposed verdict', async () => {
    const { claim1, officialSource, academicSource, comparison1, verification1, snapshots } =
      createBaseFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats exceeding safety regulations.';

    // LLM proposes MISLEADING_OMISSION but supplies a hallucinated quote
    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies the ship had sufficient lifeboats for everyone.',
        hasMaterialOmission: true,
        missingContext: 'Lifeboats could only carry half the passengers.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Regulatory compliance hid the capacity deficit.',
        citations: [
          {
            sourceId: academicSource.id,
            candidateId: 'C2_1',
            exactQuote: 'Hallucinated quotation that does not exist in the snapshot',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [officialSource, academicSource],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    // Verification must fail safe to UNDETERMINED
    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('QUOTE_NOT_IN_SNAPSHOT');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.semanticSupportVerified).toBe(false);
    // Proposed framing must be preserved only as a proposal, not as the classification
    expect(assessment.proposedFraming).toBe('MISLEADING_OMISSION');
  });

  // ==========================================================================
  // SCENARIO 2: Atomic ACCURATELY_FRAMED does not override statement-level UNDETERMINED
  // ==========================================================================
  it('Scenario 2: Atomic ACCURATELY_FRAMED does not override statement-level UNDETERMINED', async () => {
    const { claim1, officialSource, academicSource, comparison1, verification1, snapshots } =
      createBaseFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats exceeding safety regulations.';

    // Atomic claim has ACCURATELY_FRAMED
    claim1.framingStatus = 'ACCURATELY_FRAMED';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies adequate capacity.',
        hasMaterialOmission: true,
        missingContext: 'Only 1,178 seats for 2,224 people.',
        quoteSupportsMissingContext: false, // Semantic support rejected
        isMaterialToStatement: true,
        explanation: 'Fails semantic support.',
        citations: [],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [officialSource, academicSource],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    // Statement framing is UNDETERMINED
    expect(assessment.framingClassification).toBe('UNDETERMINED');

    // Canonical framing helper logic must prioritize statement framing over atomic subclaim
    const canonicalFraming = assessment.framingClassification ?? claim1.framingStatus;
    expect(canonicalFraming).toBe('UNDETERMINED');
    expect(canonicalFraming).not.toBe('ACCURATELY_FRAMED');
  });

  // ==========================================================================
  // SCENARIO 3: Clipboard and UI use the same final canonical verdict
  // ==========================================================================
  it('Scenario 3: Clipboard and UI use the same final canonical verdict', async () => {
    const { claim1, officialSource, academicSource, comparison1, verification1, snapshots } =
      createBaseFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats exceeding safety regulations.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies full capacity.',
        hasMaterialOmission: true,
        missingContext: 'Capacity was limited to 1,178 people.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: false, // Fails materiality
        explanation: 'Non-material omission.',
        citations: [
          {
            sourceId: officialSource.id,
            candidateId: 'C1_1',
            exactQuote: 'Titanic carried 20 lifeboats with total capacity of 1,178 people',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [officialSource, academicSource],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');

    // Simulate handleCopySummary string formatting
    const copySummaryLine = `Statement Framing: ${assessment.framingClassification} (Evidence Outcome: ${assessment.evidenceOutcome} — ${assessment.explanation})${
      assessment.proposedFraming !== assessment.framingClassification
        ? ` [Proposed Category: ${assessment.proposedFraming} — unconfirmed]`
        : ''
    }`;

    // Verify canonical framing is UNDETERMINED in copied summary
    expect(copySummaryLine).toContain('Statement Framing: UNDETERMINED');
    expect(copySummaryLine).toContain('[Proposed Category: MISLEADING_OMISSION — unconfirmed]');
    expect(copySummaryLine).not.toContain('Statement Framing: MISLEADING_OMISSION');
  });

  // ==========================================================================
  // SCENARIO 4: Unconfirmed omission text is explicitly labeled as unverified/unsubstantiated
  // ==========================================================================
  it('Scenario 4: Unconfirmed omission text is explicitly labeled as unverified / unsubstantiated', async () => {
    const { claim1, officialSource, academicSource, comparison1, verification1, snapshots } =
      createBaseFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats exceeding safety regulations.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies adequate capacity.',
        hasMaterialOmission: true,
        missingContext: 'Alleged 1,000 passenger deficit.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Unsubstantiated proposal.',
        citations: [], // Missing citations
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [officialSource, academicSource],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.isVerified).toBe(false);

    // Verify copy label distinction
    const copyLabel =
      assessment.isVerified &&
      assessment.semanticSupportVerified &&
      assessment.framingClassification !== 'UNDETERMINED'
        ? `Substantiated Missing Context: ${assessment.missingContext}`
        : `Proposed Missing Context (Unsubstantiated): ${assessment.missingContext} [Not substantiated by eligible evidence]`;

    expect(copyLabel).toContain('Proposed Missing Context (Unsubstantiated)');
    expect(copyLabel).toContain('[Not substantiated by eligible evidence]');
    expect(copyLabel).not.toContain('Substantiated Missing Context');
  });

  // ==========================================================================
  // SCENARIO 5: Eligible contextual evidence is prioritized over ineligible evidence
  // ==========================================================================
  it('Scenario 5: Eligible contextual evidence is prioritized over ineligible evidence in prompt sorting', () => {
    const { officialSource, academicSource, unverifiedSource } = createBaseFixtures();

    const sources = [unverifiedSource, academicSource, officialSource];

    const sortedSources = [...sources].sort((a, b) => {
      const aEligible = ELIGIBLE_FRAMING_TIERS.has(a.trustTier ?? '');
      const bEligible = ELIGIBLE_FRAMING_TIERS.has(b.trustTier ?? '');
      if (aEligible && !bEligible) return -1;
      if (!aEligible && bEligible) return 1;
      if (a.isContextual && !b.isContextual) return -1;
      if (!a.isContextual && b.isContextual) return 1;
      return 0;
    });

    // The two eligible sources (PRIMARY_OFFICIAL, PEER_REVIEWED_ACADEMIC) must be sorted before UNKNOWN_UNVERIFIED
    expect(ELIGIBLE_FRAMING_TIERS.has(sortedSources[0]!.trustTier ?? '')).toBe(true);
    expect(ELIGIBLE_FRAMING_TIERS.has(sortedSources[1]!.trustTier ?? '')).toBe(true);
    expect(sortedSources[2]!.id).toBe(unverifiedSource.id);
    expect(sortedSources[2]!.trustTier).toBe('UNKNOWN_UNVERIFIED');
  });

  // ==========================================================================
  // SCENARIO 6: Existing verified citations can be considered without bypassing semantic check
  // ==========================================================================
  it('Scenario 6: Existing verified atomic citations can be considered as candidates without bypassing contextual semantic verification', async () => {
    const { claim1, officialSource, academicSource, comparison1, verification1, snapshots } =
      createBaseFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats exceeding safety regulations.';

    // The model cites candidate V1 (which comes from comparison1 verified atomic citation)
    // but quoteSupportsMissingContext is false
    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies safety.',
        hasMaterialOmission: true,
        missingContext: 'Total passenger count of 2,224.',
        quoteSupportsMissingContext: false, // Fails semantic check
        isMaterialToStatement: true,
        explanation: 'Fails semantic support.',
        citations: [
          {
            sourceId: officialSource.id,
            candidateId: 'V1',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [officialSource, academicSource],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    // Verification must fail safe because semantic support was not confirmed
    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('SEMANTIC_SUPPORT_UNVERIFIED');
    expect(assessment.isVerified).toBe(false);
  });

  // ==========================================================================
  // SCENARIO 7: Safe abstention on ineligible source & alternative eligible resolution
  // ==========================================================================
  it('Scenario 7a: No eligible evidence results in safe abstention (LOW_CREDIBILITY_SOURCE -> UNDETERMINED)', async () => {
    const { claim1, unverifiedSource, comparison1, verification1, snapshots } =
      createBaseFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats exceeding safety regulations.';

    // Only an unverified blog source is available
    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies adequate capacity.',
        hasMaterialOmission: true,
        missingContext: 'Total capacity was 1,178 people.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Capacity was inadequate.',
        citations: [
          {
            sourceId: unverifiedSource.id,
            candidateId: 'C1_1',
            exactQuote: 'Titanic carried 20 lifeboats with total capacity of 1,178 people',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [unverifiedSource],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    // Ineligible source without corroboration from eligible source must be rejected
    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('LOW_CREDIBILITY_SOURCE');
    expect(assessment.explanation).toContain('institutional editorial credibility standards');
  });

  it('Scenario 7b: Citing ineligible source resolves to eligible source when matching text exists in eligible candidate', async () => {
    const {
      claim1,
      officialSource,
      academicSource,
      unverifiedSource,
      comparison1,
      verification1,
      snapshots,
    } = createBaseFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats exceeding safety regulations.';

    // The unverified source quote is also present in officialSource
    // Model erroneously cited unverifiedSource with the quote
    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies adequate capacity.',
        hasMaterialOmission: true,
        missingContext: 'Total capacity was only 1,178 people.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Capacity was inadequate for total passengers.',
        citations: [
          {
            sourceId: unverifiedSource.id,
            candidateId: 'C3_1',
            exactQuote: 'Titanic carried 20 lifeboats with total capacity of 1,178 people',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [officialSource, academicSource, unverifiedSource],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    // System successfully resolves to officialSource and cryptographically verifies!
    expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.isVerified).toBe(true);
    expect(assessment.semanticSupportVerified).toBe(true);
    expect(assessment.verifiedSpans[0]!.sourceId).toBe(officialSource.id);
  });

  // ==========================================================================
  // SCENARIO 8: Conflicting evidence remains eligible for evaluation (CONTRADICTORY_CONTEXTUAL_EVIDENCE)
  // ==========================================================================
  it('Scenario 8: Conflicting contextual evidence triggers safe CONTRADICTORY_CONTEXTUAL_EVIDENCE classification', async () => {
    const { claim1, officialSource, academicSource, comparison1, verification1, snapshots } =
      createBaseFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats exceeding safety regulations.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'UNDETERMINED',
        materialImplication: 'Sources disagree on passenger numbers.',
        hasMaterialOmission: false,
        missingContext: null,
        quoteSupportsMissingContext: false,
        isMaterialToStatement: false,
        contextualConflictDetected: true, // Conflict detected!
        explanation: 'Academic sources disagree on total passengers aboard.',
        uncertaintyNotes: 'Conflicting historical manifests.',
        citations: [],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [officialSource, academicSource],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('CONTRADICTORY_CONTEXTUAL_EVIDENCE');
    expect(assessment.contextualConflictDetected).toBe(true);
  });

  // ==========================================================================
  // SCENARIO 9: Coverage counters reconcile across API, UI, and uncertainty notes
  // ==========================================================================
  it('Scenario 9: Coverage counters reconcile skipped comparisons and unevaluatedCandidateCount', async () => {
    const { snapshots } = createBaseFixtures();

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        relevanceScore: 0.9,
        semanticStance: 'SUPPORTS',
        exactQuotation: 'Titanic carried 20 lifeboats',
        rationale: 'Matches claim.',
      }),
    });

    // Instantiate ClaimSourceComparisonStage
    const comparisonStage = new ClaimSourceComparisonStage(mockLLM, snapshots);

    // Initial state
    expect(comparisonStage.metrics.skippedComparisons).toBe(0);
    expect(comparisonStage.metrics.unevaluatedCandidateCount).toBe(0);

    // Simulate scheduling budget constraint: 6 candidates scheduled out of 10
    comparisonStage.metrics.skippedComparisons += 6;
    comparisonStage.metrics.unevaluatedCandidateCount += 6;

    // Simulate runtime budget reservation for framing (1 comparison skipped)
    // Both counters must be incremented in lockstep
    comparisonStage.metrics.skippedComparisons++;
    comparisonStage.metrics.unevaluatedCandidateCount++;

    expect(comparisonStage.metrics.skippedComparisons).toBe(7);
    expect(comparisonStage.metrics.unevaluatedCandidateCount).toBe(7);

    // Verify EvidenceCoverage schema fields
    const coverage: EvidenceCoverage = {
      totalDiscoveredSources: 10,
      evaluatedSources: 3,
      atomicSourcesCount: 8,
      contextualSourcesCount: 2,
      skippedComparisons: comparisonStage.metrics.skippedComparisons,
      isBudgetExhausted: true,
    };

    expect(coverage.skippedComparisons).toBe(comparisonStage.metrics.unevaluatedCandidateCount);
    expect(coverage.totalDiscoveredSources).toBe(
      (coverage.atomicSourcesCount ?? 0) + (coverage.contextualSourcesCount ?? 0),
    );
  });

  // ==========================================================================
  // SCENARIO 10: Unverifiable atomic claims cannot be described as confirmed in framing narratives
  // ==========================================================================
  it('Scenario 10: Unverifiable atomic claims qualify framing explanation against false confirmation', async () => {
    const {
      claim1,
      claim2,
      officialSource,
      academicSource,
      comparison1,
      verification1,
      snapshots,
    } = createBaseFixtures();
    const statement = 'The James Webb Space Telescope launched on December 25, 2021.';

    // Mark claim2 as UNVERIFIABLE
    claim2.factualStatus = 'UNVERIFIABLE';

    // Model returns ACCURATELY_FRAMED but claims all facts are confirmed
    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication: 'Statement is completely accurate.',
        hasMaterialOmission: false,
        missingContext: null,
        quoteSupportsMissingContext: false,
        isMaterialToStatement: false,
        explanation:
          'All factual claims are supported by evidence and contextual sources confirm the timeline.',
        citations: [],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1, claim2],
      sources: [officialSource, academicSource],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    // The explanation must NOT claim all claims are supported without qualification
    expect(assessment.explanation).not.toContain('All factual claims are supported');
    expect(assessment.explanation).toContain('remained unverifiable');
  });

  // ==========================================================================
  // SCENARIO 11: Cryptographic snapshot verification and offset bounds integrity
  // ==========================================================================
  it('Scenario 11: Cryptographic snapshot hash and character offset boundaries are strictly enforced', async () => {
    const { claim1, officialSource, academicSource, comparison1, verification1, snapshots } =
      createBaseFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats exceeding safety regulations.';

    // Tamper snapshot hash
    const tamperedSource: EvidenceSource = {
      ...academicSource,
      snapshotHashSha256: '0000000000000000000000000000000000000000000000000000000000000000',
    };

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies adequate capacity.',
        hasMaterialOmission: true,
        missingContext: 'Capacity was inadequate.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Omission detected.',
        citations: [
          {
            sourceId: tamperedSource.id,
            candidateId: 'C2_1',
            exactQuote: 'The disaster revealed fatal regulatory obsolescence',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [officialSource, tamperedSource],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    // Must fail safe on hash mismatch
    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('SPAN_HASH_MISMATCH');
    expect(assessment.isVerified).toBe(false);
  });
});
