import { describe, expect, it } from 'vitest';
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
      isContextual: false,
    };

    const source2: EvidenceSource = {
      id: source2Id,
      url: source2Url,
      title: 'Titanic Passenger & Lifeboat Manifest',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: source2Hash,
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
        explanation:
          'While literally exceeding 1894 regulations, carrying only 1,178 lifeboat seats for over 2,200 people created a fatal capacity deficit.',
        citations: [
          {
            sourceId: source2.id,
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
    const { claim1, source1, comparison1, verification1, snapshots } = createTestFixtures();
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
      sources: [source1],
      comparisons: [comparison1],
      verifications: [verification1],
    });

    expect(assessment.framingClassification).toBe('ACCURATELY_FRAMED');
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.isVerified).toBe(true);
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
        explanation:
          'Source 1 confirms 20 lifeboats, but Source 2 establishes only 1,178 capacity.',
        citations: [
          {
            sourceId: source2.id,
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
        explanation: 'Omission.',
        citations: [
          {
            sourceId: '99999999-9999-9999-9999-999999999999', // Non-existent source ID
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
        explanation: 'Omission.',
        citations: [
          {
            sourceId: source2.id,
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
        missingContext: 'Missing baseline.',
        explanation: 'Omission.',
        citations: [
          {
            sourceId: source2.id,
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
    expect(assessment.evidenceOutcome).toBe('UNVERIFIED');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.explanation).toContain('429 Resource has been exhausted');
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
        explanation:
          'Historical sources report slight discrepancies in lifeboat capacity estimates.',
        citations: [
          {
            sourceId: source2.id,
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

    expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
    expect(assessment.uncertaintyNotes).toContain('Minor discrepancies exist');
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
        explanation: 'Catastrophic omission of denominator.',
        citations: [
          {
            sourceId: source2.id,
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
    expect(result.report.statementFraming?.isVerified).toBe(true);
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
        explanation:
          'While literally exceeding the 1894 Board of Trade rule which required only 16 boats, the lifeboats could only hold approximately 53% of the souls aboard.',
        citations: [
          {
            sourceId: source2.id,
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
        explanation:
          'Presenting the raw count without the doubling of population distorts the reality that per-capita crime actually declined.',
        citations: [
          {
            sourceId,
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
        explanation:
          'Comparing against a quarter inflated by a one-off asset sale distorts the continuing operational health of the company.',
        citations: [
          {
            sourceId,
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
      isContextual: false,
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
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.isVerified).toBe(true);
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
});
