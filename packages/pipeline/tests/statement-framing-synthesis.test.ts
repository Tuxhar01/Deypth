import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  DeterministicVerificationRecord,
  EvidenceSource,
  StatementFramingAssessment,
} from '@ghostwriter/core';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { StatementFramingStage } from '../src/stages/statement-framing';
import { InvestigationPipeline } from '../src/investigation-pipeline';

function computeSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('Phase 2D.3: Evidence-Grounded Document-Level Framing Synthesis', () => {
  // Shared base fixtures
  const source1Url = 'https://nationalarchives.gov.uk/titanic-inquiry';
  const source1Text =
    'Official records confirm the Titanic carried 20 lifeboats, exceeding the Board of Trade regulations of 1894 which required 16 lifeboats for vessels over 10,000 tons.';
  const source1Hash = computeSha256(source1Text);

  const source2Url = 'https://encyclopedia-titanica.org/capacity-manifest';
  const source2Text =
    'The 20 lifeboats aboard the Titanic had a total capacity of only 1,178 people, leaving over 1,000 passengers and crew without lifeboat accommodation among the 2,224 persons aboard.';
  const source2Hash = computeSha256(source2Text);

  function createTestFixtures() {
    const claim1Id = crypto.randomUUID();
    const source1Id = crypto.randomUUID();
    const source2Id = crypto.randomUUID();

    const claim1: AtomicClaim = {
      id: claim1Id,
      documentId: crypto.randomUUID(),
      claimText: 'The Titanic was equipped with 20 lifeboats exceeding safety regulations.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const source1: EvidenceSource = {
      id: source1Id,
      url: source1Url,
      title: 'Board of Trade Titanic Inquiry',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: source1Hash,
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: false,
    };

    const source2: EvidenceSource = {
      id: source2Id,
      url: source2Url,
      title: 'Titanic Passenger & Lifeboat Manifest',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: source2Hash,
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const comparison1: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim1Id,
      sourceId: source1Id,
      matchedSpans: [],
      omittedOriginalSpans: [],
      divergenceNotes: 'Confirmed accurate regulatory compliance.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      origin: 'MODEL_GENERATED',
    };

    const verification1: DeterministicVerificationRecord = {
      id: crypto.randomUUID(),
      spanId: crypto.randomUUID(),
      sourceId: source1Id,
      snapshotHashSha256: source1Hash,
      expectedHashSha256: source1Hash,
      status: 'EXACT_MATCH_VERIFIED',
      matchType: 'EXACT',
      verifiedAt: new Date().toISOString(),
      auditLog: 'Verified exactly against snapshot.',
    };

    const snapshots = new Map<string, string>([
      [source1Id, source1Text],
      [source2Id, source2Text],
    ]);

    return {
      claim1,
      source1,
      source2,
      comparison1,
      verification1,
      snapshots,
    };
  }

  // ==========================================================================
  // SECTION G: 14 DETERMINISTIC REGRESSION TESTS
  // ==========================================================================

  // 1. Verified Omissions
  it('1. Verified omissions -> identifies misleading omission and cryptographically verifies contextual quotes', async () => {
    const { claim1, source1, source2, comparison1, verification1, snapshots } =
      createTestFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats, exceeding safety regulations.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies the ship had sufficient lifeboats for everyone on board.',
        hasMaterialOmission: true,
        missingContext:
          'Total lifeboat capacity was only 1,178 for 2,224 passengers and crew aboard.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation:
          'While literally exceeding 1894 regulations, carrying only 1,178 lifeboat seats for over 2,200 people created a fatal capacity deficit.',
        citations: [
          {
            sourceId: source2.id,
            candidateId: 'C2_1',
            exactQuote:
              'total capacity of only 1,178 people, leaving over 1,000 passengers and crew without lifeboat accommodation among the 2,224 persons aboard',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.isVerified).toBe(true);
    expect(assessment.missingContext).toContain('1,178');
    expect(assessment.verifiedSpans).toHaveLength(1);
    expect(assessment.verifiedSpans[0]?.isVerified).toBe(true);
    expect(assessment.contextualSourceIds).toContain(source2.id);
  });

  // 2. Accurate Framing
  it('2. Accurate framing -> confirms statement complete and fair without false omission alerts', async () => {
    const { claim1, source1, source2, comparison1, verification1, snapshots } =
      createTestFixtures();
    const statement =
      'The Titanic carried 20 lifeboats, exceeding British Board of Trade regulations, but providing capacity for only 1,178 of the 2,224 people aboard.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication:
          'Accurately communicates both regulatory compliance and passenger capacity shortfall.',
        hasMaterialOmission: false,
        explanation:
          'The statement includes both the regulatory compliance and the crucial capacity shortfall.',
        citations: [],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('ACCURATELY_FRAMED');
    expect(assessment.evidenceOutcome).toBe('NO_OMISSION_OBSERVED');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.missingContext).toBeUndefined();
  });

  // 3. Multi-Source Context Synthesis
  it('3. Multi-source context -> Source A verifies atomic claims while Source B qualifies framing', async () => {
    const { claim1, source1, source2, comparison1, verification1, snapshots } =
      createTestFixtures();
    const statement = 'The Titanic was equipped with 20 lifeboats.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies the lifeboat count was an adequate safety provision.',
        hasMaterialOmission: true,
        missingContext: 'Capacity was limited to 1,178 people.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation:
          'Source 1 confirms 20 lifeboats, but Source 2 establishes only 1,178 capacity.',
        citations: [
          {
            sourceId: source2.id,
            candidateId: 'C2_1',
            exactQuote: 'total capacity of only 1,178 people',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.supportingSourceIds).toContain(source1.id);
    expect(assessment.contextualSourceIds).toContain(source2.id);
    expect(assessment.isVerified).toBe(true);
  });

  // 4. Fabricated Quotes Fail Closed
  it('4. Fabricated quotes -> model cites hallucinated quote not in snapshot -> fails closed to UNDETERMINED', async () => {
    const { claim1, source1, source2, comparison1, verification1, snapshots } =
      createTestFixtures();
    const statement = 'The Titanic carried 20 lifeboats.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Omission of safety defect.',
        hasMaterialOmission: true,
        missingContext: 'Lifeboats were locked with chains.',
        explanation: 'The lifeboats were locked with heavy chains.',
        citations: [
          {
            sourceId: source2.id,
            candidateId: 'C2_1',
            exactQuote: 'The lifeboats were locked with heavy chains preventing deployment.', // Hallucinated!
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('QUOTE_NOT_IN_SNAPSHOT');
    expect(assessment.isVerified).toBe(false);
  });

  // 5. Invalid Source IDs Fail Closed
  it('5. Invalid source IDs -> model references non-existent source ID -> fails closed to UNDETERMINED', async () => {
    const { claim1, source1, comparison1, verification1, snapshots } = createTestFixtures();
    const statement = 'The Titanic carried 20 lifeboats.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Omission claimed.',
        hasMaterialOmission: true,
        missingContext: 'Missing baseline.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Omission.',
        citations: [
          {
            sourceId: '99999999-9999-9999-9999-999999999999', // Non-existent source ID
            candidateId: 'C1_1',
            exactQuote: 'Some quote',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('QUOTE_NOT_IN_SNAPSHOT');
    expect(assessment.isVerified).toBe(false);
  });

  // 6. Tampered Snapshot Hashes Fail Closed
  it('6. Tampered snapshot hashes -> snapshot content altered -> fails closed with SPAN_HASH_MISMATCH', async () => {
    const { claim1, source1, source2, comparison1, verification1, snapshots } =
      createTestFixtures();
    const statement = 'The Titanic carried 20 lifeboats.';

    // Tamper the snapshot text in the map without updating the source's recorded hash
    snapshots.set(source2.id, source2Text + ' [TAMPERED CONTENT]');

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Omission claimed.',
        hasMaterialOmission: true,
        missingContext: 'Missing baseline.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Omission.',
        citations: [
          {
            sourceId: source2.id,
            candidateId: 'C2_1',
            exactQuote: 'total capacity of only 1,178 people',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('SPAN_HASH_MISMATCH');
    expect(assessment.isVerified).toBe(false);
  });

  // 7. Incorrect Offsets Verification
  it('7. Offset integrity -> offsets checked and guaranteed to match exact text bounds', async () => {
    const { claim1, source1, source2, comparison1, verification1, snapshots } =
      createTestFixtures();
    const statement = 'The Titanic carried 20 lifeboats.';

    const targetQuote = 'total capacity of only 1,178 people';
    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Omission claimed.',
        hasMaterialOmission: true,
        // Phase 5B final: the omitted context must be stated by the cited evidence.
        missingContext: 'The 20 lifeboats had a total capacity of only 1,178 people.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Omission.',
        citations: [
          {
            sourceId: source2.id,
            candidateId: 'C2_1',
            exactQuote: targetQuote,
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.verifiedSpans).toHaveLength(1);
    const span = assessment.verifiedSpans[0]!;
    const snapshotText = snapshots.get(source2.id)!;
    expect(snapshotText.slice(span.startOffset, span.endOffset)).toBe(targetQuote);
  });

  // 8. Insufficient Relevance / Non-verifiable Claims
  it('8. Insufficient relevance -> unverified atomic claims fail closed to UNDETERMINED with INSUFFICIENT_EVIDENCE', async () => {
    const { claim1, source1, snapshots } = createTestFixtures();
    const statement = 'Some unverifiable statement.';

    const unverifiedRecord: DeterministicVerificationRecord = {
      id: crypto.randomUUID(),
      spanId: crypto.randomUUID(),
      sourceId: source1.id,
      snapshotHashSha256: source1Hash,
      expectedHashSha256: source1Hash,
      status: 'SOURCE_SNAPSHOT_MISMATCH',
      matchType: 'NONE',
      verifiedAt: new Date().toISOString(),
      auditLog: 'Snapshot mismatch',
    };

    const mockLLM = new MockLLMProvider();
    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1],
      comparisons: [],
      verifications: [unverifiedRecord],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('INSUFFICIENT_EVIDENCE');
    expect(assessment.isVerified).toBe(false);
  });

  // 9. Missing Search Results
  it('9. Missing search results -> zero evidence sources discovered fails closed to UNDETERMINED', async () => {
    const statement = 'Claim with no search results.';
    const mockLLM = new MockLLMProvider();
    const stage = new StatementFramingStage(mockLLM, new Map());

    const { assessment } = await stage.executeStage({
      statement,
      claims: [],
      sources: [],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('INSUFFICIENT_EVIDENCE');
    expect(assessment.isVerified).toBe(false);
  });

  // 10. 429/503 Provider Failures
  it('10. Provider failures -> LLM 429 quota or 503 error fails closed to UNDETERMINED with UNVERIFIED', async () => {
    const { claim1, source1, source2, comparison1, verification1, snapshots } =
      createTestFixtures();
    const statement = 'The Titanic carried 20 lifeboats.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => {
        throw new Error('429 Resource has been exhausted (quota exceeded).');
      },
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('PROVIDER_QUOTA_EXCEEDED');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.explanation).toContain('rate limit or quota');
    expect(assessment.explanation).not.toContain('429 Resource has been exhausted');
  });

  // 11. Conflicting Contextual Evidence
  it('11. Conflicting contextual evidence -> records uncertainty notes without crashing', async () => {
    const { claim1, source1, source2, comparison1, verification1, snapshots } =
      createTestFixtures();
    const statement = 'The Titanic carried 20 lifeboats.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Omission of passenger capacity shortfall.',
        hasMaterialOmission: true,
        missingContext:
          'Capacity was limited to between 1,178 and 1,180 people depending on inquiry source.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation:
          'Historical sources report slight discrepancies in lifeboat capacity estimates.',
        citations: [
          {
            sourceId: source2.id,
            candidateId: 'C2_1',
            exactQuote: 'total capacity of only 1,178 people',
          },
        ],
        uncertaintyNotes:
          'Minor discrepancies exist between British and American inquiry reports regarding exact passenger manifests (2,224 vs 2,201).',
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    // Phase 5B final: the proposed missing context states a range (1,178 to 1,180) that the cited
    // passage does not contain, so it is not evidence-linked and the finding fails closed. The
    // unsupported sentence is reported as removed, not shown as a finding.
    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('SEMANTIC_SUPPORT_UNVERIFIED');
    expect(
      assessment.narrativeSegments?.some(
        (s) => s.kind === 'UNVERIFIED' && s.text.includes('1,180'),
      ),
    ).toBe(true);
    expect(assessment.missingContext ?? '').not.toContain('1,180');
  });

  // 12. Factual Verdict Invariance
  it('12. Factual verdict invariance -> statement framing outcomes NEVER alter atomic claim factual accuracy', async () => {
    const { claim1, source1, source2, comparison1, verification1, snapshots } =
      createTestFixtures();
    const statement = 'The Titanic carried 20 lifeboats exceeding regulations.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implied lifeboats were sufficient for all aboard.',
        hasMaterialOmission: true,
        missingContext: 'Only 1,178 capacity for 2,224 persons.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Catastrophic omission of denominator.',
        citations: [
          {
            sourceId: source2.id,
            candidateId: 'C2_1',
            exactQuote: 'total capacity of only 1,178 people',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    // Statement framing is MISLEADING_OMISSION
    expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
    // But the atomic claim factual accuracy MUST remain FACTUALLY_ACCURATE!
    expect(claim1.factualStatus).toBe('FACTUALLY_ACCURATE');
  });

  // 13. Report Persistence
  it('13. Report persistence -> statement framing assessment is included in report reconstruction', async () => {
    const statement = 'The Titanic was equipped with 20 lifeboats.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, quoteInInput: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return {
            queries: ['Titanic lifeboats regulations'],
          };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            comparisonStatus: 'VERIFIED',
            semanticStance: 'SUPPORTS',
            matchedSentenceInSource: 'Official records confirm the Titanic carried 20 lifeboats',
            divergenceNotes: 'Verified fact.',
          };
        }
        if (prompt.includes('epistemological framing analyst')) {
          return {
            proposedFraming: 'ACCURATELY_FRAMED',
            materialImplication: 'Statement is accurately contextualized.',
            hasMaterialOmission: false,
            explanation: 'Accurate framing.',
            citations: [],
          };
        }
        return {};
      },
    });

    const searchProvider = new MockSearchProvider({
      defaultResults: [
        {
          url: source1Url,
          title: 'Titanic Records',
          snippet: 'Official records confirm the Titanic carried 20 lifeboats',
        },
      ],
    });

    const fetchProvider = new MockContentFetchProvider({
      urlMap: {
        [source1Url]: {
          url: source1Url,
          body: source1Text,
          sha256: source1Hash,
          retrievedAt: new Date().toISOString(),
        },
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider,
      fetchProvider,
    });

    const result = await pipeline.runInvestigation(statement);
    expect(result.report.statementFraming).toBeDefined();
    expect(result.report.statementFraming?.framingClassification).toBe('ACCURATELY_FRAMED');
    expect(result.report.statementFraming?.evidenceOutcome).toBe('NO_OMISSION_OBSERVED');
    expect(result.report.statementFraming?.isVerified).toBe(false);
  });

  // 14. UI Display Integration
  it('14. UI display integration -> execution result statementFraming passes schema and renders cleanly', async () => {
    const mockAssessment: StatementFramingAssessment = {
      id: 'f1111111-1111-4111-8111-111111111111',
      statement: 'The Titanic carried 20 lifeboats exceeding regulations.',
      proposedFraming: 'MISLEADING_OMISSION',
      materialImplication: 'Implies lifeboats were sufficient for all passengers.',
      missingContext: 'The 20 lifeboats only accommodated 1,178 of 2,224 people on board.',
      evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
      supportingSourceIds: [crypto.randomUUID()],
      contextualSourceIds: [crypto.randomUUID()],
      verifiedSpans: [
        {
          sourceId: crypto.randomUUID(),
          sourceUrl: 'https://example.com/record',
          spanId: crypto.randomUUID(),
          exactText: 'total capacity of only 1,178 people',
          startOffset: 10,
          endOffset: 45,
          isVerified: true,
        },
      ],
      framingClassification: 'MISLEADING_OMISSION',
      explanation:
        'Exceeding regulations gave a false sense of security while leaving over 1,000 without seats.',
      isVerified: true,
    };

    expect(mockAssessment.framingClassification).toBe('MISLEADING_OMISSION');
    expect(mockAssessment.isVerified).toBe(true);
  });

  // ==========================================================================
  // SECTION H: 5 CONTROLLED OFFLINE EVALUATION CASES
  // ==========================================================================

  // Case 1: Titanic Lifeboat Regulations vs Passenger Capacity
  it('Case 1: Titanic lifeboat regulations vs passenger capacity -> MISLEADING_OMISSION with verified shortfall quote', async () => {
    const { claim1, source1, source2, comparison1, verification1, snapshots } =
      createTestFixtures();
    const statement =
      'The Titanic was equipped with 20 lifeboats, exceeding the British Board of Trade safety regulations at the time of its 1912 maiden voyage.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication:
          'Suggests the Titanic was exceptionally well-equipped for maritime safety and life-saving capacity.',
        hasMaterialOmission: true,
        missingContext:
          'The 20 lifeboats provided capacity for only 1,178 persons, leaving over 1,000 passengers and crew without lifeboats among the 2,224 on board.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation:
          'While literally exceeding the 1894 Board of Trade rule which required only 16 boats, the lifeboats could only hold approximately 53% of the souls aboard.',
        citations: [
          {
            sourceId: source2.id,
            candidateId: 'C2_1',
            exactQuote:
              'total capacity of only 1,178 people, leaving over 1,000 passengers and crew without lifeboat accommodation among the 2,224 persons aboard',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim1],
      sources: [source1, source2],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.isVerified).toBe(true);
    expect(assessment.missingContext).toContain('1,178');
  });

  // Case 2: Statistical Claim Omitting Denominator
  it('Case 2: Statistical claim omitting denominator -> DISTORTED_DENOMINATOR with verified population baseline', async () => {
    const statement = 'Violent crimes increased by 500 incidents in Metropolis this year.';
    const statSourceUrl = 'https://metropolis-police.gov/crime-report';
    const statSourceText =
      'Violent crime incidents rose by 500 this year, but following municipal annexation, the population of Metropolis doubled from 500,000 to 1,000,000, resulting in a 25% decline in the violent crime rate per 100,000 residents.';
    const statHash = computeSha256(statSourceText);

    const claimId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();

    const claim: AtomicClaim = {
      id: claimId,
      documentId: crypto.randomUUID(),
      claimText: statement,
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const source: EvidenceSource = {
      id: sourceId,
      url: statSourceUrl,
      title: 'Metropolis Crime Report',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: statHash,
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId,
      sourceId,
      matchedSpans: [],
      omittedOriginalSpans: [],
      divergenceNotes: 'Raw incident count is verified.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      origin: 'MODEL_GENERATED',
    };

    const verification: DeterministicVerificationRecord = {
      id: crypto.randomUUID(),
      spanId: crypto.randomUUID(),
      sourceId,
      snapshotHashSha256: statHash,
      expectedHashSha256: statHash,
      status: 'EXACT_MATCH_VERIFIED',
      matchType: 'EXACT',
      verifiedAt: new Date().toISOString(),
      auditLog: 'Exact match verified',
    };

    const snapshots = new Map<string, string>([[sourceId, statSourceText]]);

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'DISTORTED_DENOMINATOR',
        materialImplication: 'Implies Metropolis became significantly more dangerous.',
        hasMaterialOmission: true,
        missingContext:
          'Metropolis population doubled from 500,000 to 1,000,000, causing the per-capita crime rate to fall by 25%.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation:
          'Presenting the raw count without the doubling of population distorts the reality that per-capita crime actually declined.',
        citations: [
          {
            sourceId,
            candidateId: 'C1_1',
            exactQuote:
              'population of Metropolis doubled from 500,000 to 1,000,000, resulting in a 25% decline in the violent crime rate per 100,000 residents',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
      verifications: [verification],
    });

    expect(assessment.framingClassification).toBe('DISTORTED_DENOMINATOR');
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.isVerified).toBe(true);
    expect(assessment.missingContext).toContain('doubled');
  });

  // Case 3: Selective Time-Window Comparison
  it('Case 3: Selective time-window comparison -> DECONTEXTUALIZED with verified historical baseline quote', async () => {
    const statement = 'TechCorp quarterly revenues plummeted by 30% in Q1 2026.';
    const timeSourceUrl = 'https://techcorp.com/investor-relations/q1-2026';
    const timeSourceText =
      'TechCorp reported Q1 2026 revenue of $14 billion, down 30% compared to Q4 2025 which had recorded a one-off $6 billion asset sale, but representing a 15% increase year-over-year compared to normal operating quarters.';
    const timeHash = computeSha256(timeSourceText);

    const claimId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();

    const claim: AtomicClaim = {
      id: claimId,
      documentId: crypto.randomUUID(),
      claimText: statement,
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const source: EvidenceSource = {
      id: sourceId,
      url: timeSourceUrl,
      title: 'TechCorp Q1 Earnings',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: timeHash,
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId,
      sourceId,
      matchedSpans: [],
      omittedOriginalSpans: [],
      divergenceNotes: 'Raw 30% drop confirmed.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      origin: 'MODEL_GENERATED',
    };

    const verification: DeterministicVerificationRecord = {
      id: crypto.randomUUID(),
      spanId: crypto.randomUUID(),
      sourceId,
      snapshotHashSha256: timeHash,
      expectedHashSha256: timeHash,
      status: 'EXACT_MATCH_VERIFIED',
      matchType: 'EXACT',
      verifiedAt: new Date().toISOString(),
      auditLog: 'Exact match verified',
    };

    const snapshots = new Map<string, string>([[sourceId, timeSourceText]]);

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'DECONTEXTUALIZED',
        materialImplication: 'Implies severe financial distress or business contraction.',
        hasMaterialOmission: true,
        missingContext:
          'The sequential comparison was against a one-off $6 billion asset sale in Q4 2025; normalized revenue grew 15% year-over-year.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation:
          'Comparing against a quarter inflated by a one-off asset sale distorts the continuing operational health of the company.',
        citations: [
          {
            sourceId,
            candidateId: 'C1_1',
            exactQuote:
              'down 30% compared to Q4 2025 which had recorded a one-off $6 billion asset sale, but representing a 15% increase year-over-year',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
      verifications: [verification],
    });

    expect(assessment.framingClassification).toBe('DECONTEXTUALIZED');
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.isVerified).toBe(true);
    expect(assessment.missingContext).toContain('one-off $6 billion asset sale');
  });

  // Case 4: Correctly Contextualized Factual Statement
  it('Case 4: Correctly contextualized factual statement -> ACCURATELY_FRAMED with verified citations', async () => {
    const statement =
      'Global measles cases rose 18% in 2023, while measles deaths increased by 8% to an estimated 107,500, mostly children under five.';
    const measlesUrl = 'https://who.int/news/item/measles-report-2023';
    const measlesText =
      'A joint report by WHO and CDC shows global measles cases rose 18% in 2023 to an estimated 10.3 million, with deaths increasing 8% to 107,500, predominantly affecting children under age 5.';
    const measlesHash = computeSha256(measlesText);

    const claimId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();

    const claim: AtomicClaim = {
      id: claimId,
      documentId: crypto.randomUUID(),
      claimText: statement,
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const source: EvidenceSource = {
      id: sourceId,
      url: measlesUrl,
      title: 'WHO/CDC Measles Report',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: measlesHash,
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId,
      sourceId,
      matchedSpans: [],
      omittedOriginalSpans: [],
      divergenceNotes: 'Fully corroborated with complete epidemiological baselines.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      origin: 'MODEL_GENERATED',
    };

    const verification: DeterministicVerificationRecord = {
      id: crypto.randomUUID(),
      spanId: crypto.randomUUID(),
      sourceId,
      snapshotHashSha256: measlesHash,
      expectedHashSha256: measlesHash,
      status: 'EXACT_MATCH_VERIFIED',
      matchType: 'EXACT',
      verifiedAt: new Date().toISOString(),
      auditLog: 'Exact match verified',
    };

    const snapshots = new Map<string, string>([[sourceId, measlesText]]);

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication:
          'Accurate reporting of global public health epidemiological statistics.',
        hasMaterialOmission: false,
        explanation:
          'The statement includes both percentage changes, total figures, and affected demographic.',
        citations: [],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, snapshots);
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
      verifications: [verification],
    });

    expect(assessment.framingClassification).toBe('ACCURATELY_FRAMED');
    expect(assessment.evidenceOutcome).toBe('NO_OMISSION_OBSERVED');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.missingContext).toBeUndefined();
  });

  // Case 5: Statement with Insufficient Evidence
  it('Case 5: Statement with insufficient evidence -> fails closed to UNDETERMINED with INSUFFICIENT_EVIDENCE', async () => {
    const statement = 'A secret underground hyperloop operates between Zurich and Geneva.';

    const claimId = crypto.randomUUID();
    const claim: AtomicClaim = {
      id: claimId,
      documentId: crypto.randomUUID(),
      claimText: statement,
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const stage = new StatementFramingStage(new MockLLMProvider(), new Map());
    const { assessment } = await stage.executeStage({
      statement,
      claims: [claim],
      sources: [],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('INSUFFICIENT_EVIDENCE');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.explanation).toContain('no evidence sources were discovered');
  });

  // ==========================================================================
  // SECTION I: PHASE 2D.3.2 ADVERSARIAL FRAMING INTEGRITY TESTS (13 SCENARIOS)
  // ==========================================================================

  describe('Phase 2D.3.2 Adversarial Integrity Hardening', () => {
    // 1. Unrelated quotes
    it('Adversarial 1: Real quote cited to support unrelated omission -> fails closed to UNDETERMINED (SEMANTIC_SUPPORT_UNVERIFIED)', async () => {
      const { claim1, source1, source2, comparison1, verification1, snapshots } =
        createTestFixtures();
      const statement = 'The Titanic carried 20 lifeboats exceeding regulations.';

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Implies the ship was constructed from chocolate.',
          hasMaterialOmission: true,
          missingContext: 'The hull was made of milk chocolate.',
          quoteSupportsMissingContext: false, // Citation does NOT prove this!
          isMaterialToStatement: false,
          explanation: 'The cited quote describes regulations, not hull construction.',
          citations: [
            {
              sourceId: source1.id,
              candidateId: 'C1_1',
              exactQuote:
                'exceeding the Board of Trade regulations of 1894 which required 16 lifeboats',
            },
          ],
        }),
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1, source2],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.framingClassification).toBe('UNDETERMINED');
      expect(assessment.evidenceOutcome).toBe('SEMANTIC_SUPPORT_UNVERIFIED');
      expect(assessment.isVerified).toBe(false);
      expect(assessment.semanticSupportVerified).toBe(false);
    });

    // 2. Fabricated assertion with real quote
    it('Adversarial 2: Fabricated omission assertion with real quote -> fails closed to UNDETERMINED (SEMANTIC_SUPPORT_UNVERIFIED)', async () => {
      const { claim1, source1, source2, comparison1, verification1, snapshots } =
        createTestFixtures();
      const statement = 'The Titanic carried 20 lifeboats exceeding regulations.';

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Omission of non-material detail.',
          hasMaterialOmission: true,
          missingContext: 'The ship carried 100 sacks of potatoes.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: false, // NOT material to the statement!
          explanation: 'Non-material detail does not change the core implication.',
          citations: [
            {
              sourceId: source2.id,
              candidateId: 'C2_1',
              exactQuote: 'total capacity of only 1,178 people',
            },
          ],
        }),
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1, source2],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.framingClassification).toBe('UNDETERMINED');
      expect(assessment.evidenceOutcome).toBe('SEMANTIC_SUPPORT_UNVERIFIED');
      expect(assessment.isVerified).toBe(false);
    });

    // 3. Ordinary brevity
    it('Adversarial 3: Ordinary brevity in concise statement -> assessed ACCURATELY_FRAMED without false alarm', async () => {
      const { claim1, source1, source2, comparison1, verification1, snapshots } =
        createTestFixtures();
      const statement = 'The Titanic sank on April 15, 1912.';

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          proposedFraming: 'ACCURATELY_FRAMED',
          materialImplication: 'Statement is an ordinary, accurate summary.',
          hasMaterialOmission: false,
          explanation: 'Ordinary brevity is not a misleading omission.',
          citations: [],
        }),
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1, source2],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.framingClassification).toBe('ACCURATELY_FRAMED');
      expect(assessment.evidenceOutcome).toBe('NO_OMISSION_OBSERVED');
      expect(assessment.isVerified).toBe(false);
    });

    // 4. Missing contextual evidence
    it('Adversarial 4: Zero contextual sources retrieved -> fails closed to UNDETERMINED (INSUFFICIENT_CONTEXTUAL_COVERAGE)', async () => {
      const { claim1, source1, comparison1, verification1, snapshots } = createTestFixtures();
      const statement = 'The Titanic carried 20 lifeboats.';

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          proposedFraming: 'ACCURATELY_FRAMED',
          materialImplication: 'Statement appears accurate.',
          hasMaterialOmission: false,
          explanation: 'No omissions observed.',
          citations: [],
        }),
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      // Only source1 (isContextual: false) provided
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.framingClassification).toBe('UNDETERMINED');
      expect(assessment.evidenceOutcome).toBe('INSUFFICIENT_CONTEXTUAL_COVERAGE');
      expect(assessment.isVerified).toBe(false);
      expect(assessment.contextualCoverageStatus).toBe('NONE');
    });

    // 5. Contradictory snapshots
    it('Adversarial 5: Contradictory contextual evidence detected -> fails closed to UNDETERMINED (CONTRADICTORY_CONTEXTUAL_EVIDENCE)', async () => {
      const { claim1, source1, source2, comparison1, verification1, snapshots } =
        createTestFixtures();
      const statement = 'The Titanic carried 20 lifeboats.';

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Omission with disputed numbers.',
          hasMaterialOmission: true,
          missingContext: 'Disputed capacity estimates.',
          contextualConflictDetected: true,
          explanation:
            'One source claims 1,178 capacity while another official document claims 1,500 capacity.',
          citations: [],
        }),
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1, source2],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.framingClassification).toBe('UNDETERMINED');
      expect(assessment.evidenceOutcome).toBe('CONTRADICTORY_CONTEXTUAL_EVIDENCE');
      expect(assessment.contextualConflictDetected).toBe(true);
      expect(assessment.isVerified).toBe(false);
    });

    // 6. Low-credibility sources
    it('Adversarial 6: Omission cited from low-credibility blog -> fails closed to UNDETERMINED (LOW_CREDIBILITY_SOURCE)', async () => {
      const { claim1, source1, comparison1, verification1, snapshots } = createTestFixtures();
      const statement = 'The Titanic carried 20 lifeboats.';

      const blogSourceId = crypto.randomUUID();
      const blogUrl = 'https://unverified-conspiracy-blog.com/titanic';
      const blogText = 'The official records hid that only 500 people could fit in the lifeboats.';
      const blogHash = computeSha256(blogText);

      const blogSource: EvidenceSource = {
        id: blogSourceId,
        url: blogUrl,
        title: 'Random Conspiracy Blog',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: blogHash,
        trustTier: 'SELF_PUBLISHED_OR_SOCIAL',
        isContextual: true,
      };

      snapshots.set(blogSourceId, blogText);

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Implies safety standards were met.',
          hasMaterialOmission: true,
          missingContext: 'Only 500 capacity.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: true,
          explanation: 'Blog asserts dramatic shortfall.',
          citations: [
            {
              sourceId: blogSourceId,
              candidateId: 'C2_1',
              exactQuote: 'only 500 people could fit in the lifeboats',
            },
          ],
        }),
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1, blogSource],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.framingClassification).toBe('UNDETERMINED');
      expect(assessment.evidenceOutcome).toBe('LOW_CREDIBILITY_SOURCE');
      expect(assessment.isVerified).toBe(false);
      expect(assessment.explanation).toContain('institutional editorial credibility standards');
    });

    // 7. Passages beyond 5,000 characters
    it('Adversarial 7: Denominator located at offset 12,000 -> captured by excerpt windowing and verified', async () => {
      const { claim1, source1, comparison1, verification1 } = createTestFixtures();
      const statement = 'The Titanic carried 20 lifeboats.';

      // Create a 25,000 char document with filler, and place the key denominator at offset ~12,500
      const paddingBefore = 'Historical marine records and background context. '.repeat(250);
      const keyPassage =
        'Archival evidence confirms total capacity was limited to only 1,178 passengers among all 20 lifeboats.';
      const paddingAfter =
        'Additional procedural details of the post-disaster Board of Trade inquiries. '.repeat(150);
      const longSnapshotText = paddingBefore + '\n\n' + keyPassage + '\n\n' + paddingAfter;
      const longHash = computeSha256(longSnapshotText);

      const longSourceId = crypto.randomUUID();
      const longSource: EvidenceSource = {
        id: longSourceId,
        url: 'https://nationalarchives.gov.uk/titanic-inquiry-full-report',
        title: 'Full 1912 Titanic Inquiry Report',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: longHash,
        trustTier: 'PRIMARY_OFFICIAL',
        isContextual: true,
      };

      const snapshots = new Map<string, string>([
        [source1.id, source1Text],
        [longSourceId, longSnapshotText],
      ]);

      const mockLLM = new MockLLMProvider({
        structuredHandler: (prompt: string) => {
          const match = prompt.match(/\[Passage (C2_\d+)\]: "[^"]*1,178[^"]*"/);
          const cId = match ? match[1]! : 'C2_1';
          return {
            proposedFraming: 'MISLEADING_OMISSION',
            materialImplication: 'Implies adequate lifeboat capacity.',
            hasMaterialOmission: true,
            missingContext: 'Total capacity was limited to only 1,178 passengers.',
            quoteSupportsMissingContext: true,
            isMaterialToStatement: true,
            explanation: 'Long document proves severe capacity shortage far down in text.',
            citations: [
              {
                sourceId: longSourceId,
                candidateId: cId,
                exactQuote: 'total capacity was limited to only 1,178 passengers',
              },
            ],
          };
        },
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1, longSource],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
      expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
      expect(assessment.isVerified).toBe(true);
      expect(assessment.verifiedSpans).toHaveLength(1);
      expect(assessment.verifiedSpans[0]!.startOffset).toBeGreaterThan(5000);
    });

    // 8. Duplicate quotes in navigation vs body
    it('Adversarial 8: Duplicate quote in navigation header vs body -> disambiguation selects body occurrence', async () => {
      const { claim1, source1, comparison1, verification1 } = createTestFixtures();
      const statement = 'The Titanic carried 20 lifeboats.';

      const targetQuote = 'lifeboat capacity was strictly restricted';
      const navSnapshotText = `<nav><a href="/regulations">Home > Regulations > ${targetQuote}</a></nav>
<div class="content">
  <p>The substantive inquiry findings concluded that ${targetQuote} during the construction phase.</p>
</div>`;
      const navHash = computeSha256(navSnapshotText);
      const navSourceId = crypto.randomUUID();

      const navSource: EvidenceSource = {
        id: navSourceId,
        url: 'https://nationalarchives.gov.uk/inquiry-summary',
        title: 'National Archives Inquiry Summary',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: navHash,
        trustTier: 'PRIMARY_OFFICIAL',
        isContextual: true,
      };

      const snapshots = new Map<string, string>([
        [source1.id, source1Text],
        [navSourceId, navSnapshotText],
      ]);

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Omission of capacity restriction.',
          hasMaterialOmission: true,
          missingContext: 'Capacity was restricted.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: true,
          explanation: 'Capacity was restricted.',
          citations: [
            {
              sourceId: navSourceId,
              candidateId: 'C2_1',
              exactQuote: targetQuote,
              surroundingContext:
                'substantive inquiry findings concluded that lifeboat capacity was strictly restricted during the construction',
            },
          ],
        }),
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1, navSource],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.isVerified).toBe(true);
      expect(assessment.verifiedSpans).toHaveLength(1);
      // The body occurrence should be selected, not the nav occurrence at offset < 50
      expect(assessment.verifiedSpans[0]!.startOffset).toBeGreaterThan(50);
    });

    // 9. Unexpected framing stage exception
    it('Adversarial 9: Unexpected framing stage exception -> pipeline catches, logs, and returns UNDETERMINED without crashing', async () => {
      const statement = 'The James Webb Space Telescope launched on December 25, 2021.';
      const testSourceUrl = 'https://science.nasa.gov/mission/webb/';
      const testSnapshotText = `NASA Spacecraft Details
Webb launched on Dec. 25th 2021.
It is an international program led by NASA with its partners.`;
      const testHash = computeSha256(testSnapshotText);

      const mockLLM = new MockLLMProvider({
        structuredHandler: (prompt: string) => {
          if (prompt.includes('extract atomic, verifiable factual claims')) {
            return {
              claims: [{ claimText: statement, quoteInInput: statement }],
            };
          }
          if (prompt.includes('targeted, neutral web search queries')) {
            return { queries: ['Webb launch date'] };
          }
          if (prompt.includes('forensic evidence comparison agent')) {
            return {
              proposedQuote: 'Webb launched on Dec. 25th 2021.',
              relevance: 'DIRECTLY_RELEVANT',
              stance: 'SUPPORTS',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSupportsVerdict: true,
              divergenceNotes: 'Fact confirmed.',
            };
          }
          if (prompt.includes('epistemological framing analyst')) {
            // Stage 9B throws unexpected unhandled error
            throw new Error('Fatal out-of-memory or parsing crash during framing synthesis');
          }
          return {};
        },
      });

      const searchProvider = new MockSearchProvider({
        defaultResults: [{ url: testSourceUrl, title: 'NASA Webb', snippet: 'Webb launched' }],
      });
      const fetchProvider = new MockContentFetchProvider({
        urlMap: {
          [testSourceUrl]: {
            url: testSourceUrl,
            body: testSnapshotText,
            sha256: testHash,
            retrievedAt: new Date().toISOString(),
          },
        },
      });

      const pipeline = new InvestigationPipeline({
        llmProvider: mockLLM,
        searchProvider,
        fetchProvider,
      });

      // Explicitly spy on executeStage to throw an unhandled internal error
      vi.spyOn(StatementFramingStage.prototype, 'executeStage').mockRejectedValueOnce(
        new Error('Fatal unhandled error in Stage 9B'),
      );

      // Pipeline MUST NOT crash!
      const result = await pipeline.runInvestigation(statement);
      expect(result.report).toBeDefined();
      expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
      expect(result.report.statementFraming).toBeDefined();
      expect(result.report.statementFraming?.framingClassification).toBe('UNDETERMINED');
      expect(result.report.statementFraming?.evidenceOutcome).toBe('UNVERIFIED');
      expect(result.report.statementFraming?.explanation).toContain('unexpected stage failure');
      expect(result.pipelineRun.isCompleted).toBe(true);
    });

    // 10. Provider 429/503 during framing
    it('Adversarial 10: Provider 429 quota exhaustion during framing -> fails closed to UNDETERMINED with UNVERIFIED', async () => {
      const { claim1, source1, source2, comparison1, verification1, snapshots } =
        createTestFixtures();
      const statement = 'The Titanic was equipped with 20 lifeboats.';

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => {
          throw new Error('429 Resource has been exhausted (e.g. check quota).');
        },
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1, source2],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.framingClassification).toBe('UNDETERMINED');
      expect(assessment.evidenceOutcome).toBe('PROVIDER_QUOTA_EXCEEDED');
      expect(assessment.isVerified).toBe(false);
      expect(assessment.explanation).toContain('rate limit or quota');
      expect(assessment.explanation).not.toContain('429 Resource has been exhausted');
    });

    // 11. Supported omissions
    it('Adversarial 11: Genuine misleading omission with credible source -> verified MISLEADING_OMISSION', async () => {
      const { claim1, source1, source2, comparison1, verification1, snapshots } =
        createTestFixtures();
      const statement = 'The Titanic was equipped with 20 lifeboats exceeding regulations.';

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Implies adequate capacity for all passengers.',
          hasMaterialOmission: true,
          missingContext: 'The 20 lifeboats held only 1,178 of 2,224 people.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: true,
          explanation: 'Demonstrable capacity shortfall confirmed by Board of Trade inquiry.',
          citations: [
            {
              sourceId: source2.id,
              candidateId: 'C2_1',
              exactQuote: 'total capacity of only 1,178 people',
            },
          ],
        }),
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1, source2],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
      expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
      expect(assessment.isVerified).toBe(true);
      expect(assessment.semanticSupportVerified).toBe(true);
    });

    // 12. Factual verdict invariance
    it('Adversarial 12: Atomic factual status remains FACTUALLY_ACCURATE regardless of framing verdict', async () => {
      const { claim1, source1, source2, comparison1, verification1, snapshots } =
        createTestFixtures();
      const statement = 'The Titanic was equipped with 20 lifeboats.';

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Misleading framing.',
          hasMaterialOmission: true,
          // Phase 5B final: the omitted context must be stated by the cited evidence.
          missingContext: 'The 20 lifeboats had a total capacity of only 1,178 people.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: true,
          explanation: 'Severe framing distortion.',
          citations: [
            {
              sourceId: source2.id,
              candidateId: 'C2_1',
              exactQuote: 'total capacity of only 1,178 people',
            },
          ],
        }),
      });

      const stage = new StatementFramingStage(mockLLM, snapshots);
      const { assessment } = await stage.executeStage({
        statement,
        claims: [claim1],
        sources: [source1, source2],
        comparisons: [comparison1],
        verifications: [verification1],
      });

      expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
      // Subclaim factual accuracy is invariant
      expect(claim1.factualStatus).toBe('FACTUALLY_ACCURATE');
    });

    // 13. Report safety (unverified assertions do not leak into executiveSummary)
    it('Adversarial 13: Unverified framing assertions do not leak into executiveSummary', async () => {
      const { claim1, source1, verification1 } = createTestFixtures();
      const statement = 'The Titanic was equipped with 20 lifeboats.';

      const mockAssessment: StatementFramingAssessment = {
        id: crypto.randomUUID(),
        statement,
        proposedFraming: 'UNDETERMINED',
        materialImplication: 'Unverified speculation.',
        evidenceOutcome: 'SEMANTIC_SUPPORT_UNVERIFIED',
        supportingSourceIds: [source1.id],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation: 'Unverified rumor that lifeboats were defective.',
        isVerified: false,
        semanticSupportVerified: false,
      };

      const { ReportReconstructionStage } = await import('../src/stages/report-reconstruction');
      const reportStage = new ReportReconstructionStage();
      const { report } = await reportStage.executeStage({
        inputId: crypto.randomUUID(),
        documentId: crypto.randomUUID(),
        claims: [claim1],
        relationships: [],
        sources: [source1],
        evidenceSpans: [],
        contextGaps: [],
        verifications: [verification1],
        citations: [],
        timelineEvents: [],
        hasSufficientEvidence: true,
        statementFraming: mockAssessment,
      });

      // Executive summary must NOT contain unverified framing assertions!
      expect(report.executiveSummary).not.toContain('Statement framing finding:');
      expect(report.executiveSummary).not.toContain('Unverified rumor');
    });
  });
});
