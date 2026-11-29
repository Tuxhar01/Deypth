import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  EvidenceSource,
  EvidenceSpan,
} from '@ghostwriter/core';
import {
  extractQuantities,
  analyzeDirectionalAssertion,
  validateRatioAgainstNarrative,
  checkStatementNumericalIntegrity,
  reconcileNarrativeRatios,
} from '@ghostwriter/core';
import { MockLLMProvider, type ILLMProvider, type ISearchProvider } from '@ghostwriter/providers';
import {
  ClaimSourceComparisonStage,
  evaluateSemanticStance,
  TRUST_TIER_SCORES,
} from '../src/stages/claim-source-comparison';
import { DeterministicVerificationStage } from '../src/stages/deterministic-verification';
import { StatementFramingStage, ELIGIBLE_FRAMING_TIERS } from '../src/stages/statement-framing';
import { SourceQualityAnalysisStage } from '../src/stages/source-quality-analysis';
import { SourceDiscoveryStage } from '../src/stages/source-discovery';

function computeSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('Phase 4B.7: Factual Reasoning, Contradiction Detection, and Evidence Adjudication', () => {
  // Scenario 1: Increasing numbers described as decreasing -> flagged as internal contradiction / FACTUALLY_INACCURATE
  it('Scenario 1: flags statement with increasing numbers described as decreasing as internal contradiction', () => {
    const text =
      "India's population decreased from approximately 1.21 billion in 2011 to 1.4 billion in 2023.";
    const integrity = checkStatementNumericalIntegrity(text);

    expect(integrity.isInternallyConsistent).toBe(false);
    expect(integrity.directionalAssertion).toBeDefined();
    expect(integrity.directionalAssertion?.assertedDirection).toBe('DECREASE');
    expect(integrity.directionalAssertion?.actualDirection).toBe('INCREASE');
    expect(integrity.directionalAssertion?.isConsistent).toBe(false);
    expect(integrity.directionalAssertion?.inconsistencyExplanation).toContain(
      'Asserted DECREASE contradicts calculated INCREASE',
    );
  });

  // Scenario 2: Decreasing numbers described as increasing -> flagged as internal contradiction / FACTUALLY_INACCURATE
  it('Scenario 2: flags statement with decreasing numbers described as increasing as internal contradiction', () => {
    const text = 'Company revenue increased from $50 million in 2020 to $30 million in 2022.';
    const integrity = checkStatementNumericalIntegrity(text);

    expect(integrity.isInternallyConsistent).toBe(false);
    expect(integrity.directionalAssertion?.assertedDirection).toBe('INCREASE');
    expect(integrity.directionalAssertion?.actualDirection).toBe('DECREASE');
    expect(integrity.directionalAssertion?.isConsistent).toBe(false);
    expect(integrity.directionalAssertion?.inconsistencyExplanation).toContain(
      'Asserted INCREASE contradicts calculated DECREASE',
    );
  });

  // Scenario 3: Unit normalization across millions and billions
  it('Scenario 3: correctly normalizes units across millions and billions (1.21B vs 1.4B = +190M / +15.7%)', () => {
    const text = 'from approximately 1.21 billion to 1.4 billion';
    const directional = analyzeDirectionalAssertion(`population increased ${text}`);

    expect(directional).not.toBeNull();
    expect(directional?.startQuantity?.canonicalValue).toBe(1_210_000_000);
    expect(directional?.endQuantity?.canonicalValue).toBe(1_400_000_000);
    expect(directional?.absoluteDifference).toBe(190_000_000);
    expect(directional?.percentageChange).toBeCloseTo(15.7, 1);
  });

  // Scenario 4: Correct percentage and ratio calculations
  it('Scenario 4: computes exact percentage and verifies consistent ratio narrative', () => {
    const numerator = 1178;
    const denominator = 2240;
    const narrative = 'The lifeboats accommodated approximately half of the people aboard.';

    const result = validateRatioAgainstNarrative(numerator, denominator, narrative);

    expect(result.computedPercentage).toBeCloseTo(52.59, 1);
    expect(result.detectedFractionName).toBe('half');
    expect(result.isConsistent).toBe(true);
    expect(result.discrepancy).toBeUndefined();
  });

  // Scenario 5: Approximate quantities and rounding tolerance
  it('Scenario 5: detects approximate indicators and respects rounding tolerance', () => {
    const quantities = extractQuantities('approximately 1.21 billion people and roughly ~50%');
    expect(quantities[0]?.isApproximate).toBe(true);
    expect(quantities[0]?.canonicalValue).toBe(1_210_000_000);

    // Delta of ~2.6% between 52.6% and 50% is within 8% tolerance
    const toleranceCheck = validateRatioAgainstNarrative(
      1178,
      2240,
      'about one-half of the passengers',
    );
    expect(toleranceCheck.isConsistent).toBe(true);
  });

  // Scenario 6: Incompatible numerical scopes (passengers aboard vs maximum vessel rating)
  it('Scenario 6: prevents differing numerical scopes from creating false contradictions or false support', () => {
    const resDifferentScope = evaluateSemanticStance(
      {
        stance: 'CONTRADICTS',
        relevance: 'DIRECTLY_RELEVANT',
        entityAlignment: 'EXACT_MATCH',
        predicateRelation: 'MUTUALLY_EXCLUSIVE',
        temporalAlignment: 'EXACT_OR_CONTAINED',
        quantityScope: 'DIFFERENT_MEASUREMENT_BASIS',
        modality: 'FACTUAL_HISTORICAL',
        evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
        contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
        quoteSubstantiatesStance: true,
        divergenceNotes:
          'Disaster records state 2,224 passengers aboard while vessel design capacity was 3,300.',
      },
      true,
      'The Titanic carried 2,224 passengers.',
    );

    expect(resDifferentScope.effectiveStance).toBe('INSUFFICIENT');
    expect(resDifferentScope.reasons[0]).toContain(
      'Contradiction rejected: differing quantity or measurement scope',
    );
  });

  // Scenario 7: Zero denominator handling
  it('Scenario 7: handles zero denominator safely without throwing NaN or crashing', () => {
    const result = validateRatioAgainstNarrative(100, 0, 'approximately one-third');
    expect(result.isConsistent).toBe(false);
    expect(result.computedRatio).toBe(0);
    expect(result.discrepancy).toMatch(/zero denominator/i);
  });

  // Scenario 8: Unverified premises with an internally contradictory relationship
  it('Scenario 8: marks unverified premise with internal contradiction as FACTUALLY_INACCURATE', async () => {
    const verifier = new DeterministicVerificationStage();
    const claimId = crypto.randomUUID();

    const claim: AtomicClaim = {
      id: claimId,
      documentId: crypto.randomUUID(),
      claimText:
        "India's population decreased from approximately 1.21 billion in 2011 to 1.4 billion in 2023.",
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const output = await verifier.executeExtendedStage({
      comparisons: [],
      claims: [claim],
      sources: [],
      spans: [],
      snapshotsBySourceId: {},
    });

    const updated = output.updatedClaims.find((c) => c.id === claimId);
    expect(updated?.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(updated?.framingStatus).toBe('UNDETERMINED');
    expect(updated?.contextNotes).toContain('Internal numerical contradiction');
  });

  // Scenario 9: Evidence-supported location contradiction (Eiffel Tower in Berlin vs Paris -> CONTRADICTS -> FACTUALLY_INACCURATE)
  it('Scenario 9: enforces location contradiction when official evidence refutes claim location', async () => {
    const claimText = 'The Eiffel Tower is located in Berlin, Germany.';
    const sourceQuote = 'The Eiffel Tower is located on the Champ de Mars in Paris, France.';

    const semanticRes = evaluateSemanticStance(
      {
        proposedQuote: sourceQuote,
        stance: 'CONTRADICTS',
        relevance: 'DIRECTLY_RELEVANT',
        entityAlignment: 'EXACT_MATCH',
        predicateRelation: 'MUTUALLY_EXCLUSIVE',
        temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
        modality: 'FACTUAL_HISTORICAL',
        evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
        contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
        quoteSubstantiatesStance: true,
        divergenceNotes: 'The Eiffel Tower is in Paris, France, not Berlin, Germany.',
      },
      true,
      claimText,
    );

    expect(semanticRes.effectiveStance).toBe('CONTRADICTS');

    const verifier = new DeterministicVerificationStage();
    const claimId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();

    const source: EvidenceSource = {
      id: sourceId,
      url: 'https://www.toureiffel.paris/en',
      title: 'Official Eiffel Tower Operating Authority',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(sourceQuote),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      quality: {
        sourceId,
        trustTier: 'PRIMARY_OFFICIAL',
        domainVerification: 'OFFICIAL_DOMAIN',
        hasEditorialProcess: true,
        classificationRationale: 'Official authority',
      },
    };

    const spanId = crypto.randomUUID();
    const span: EvidenceSpan = {
      id: spanId,
      sourceId,
      startOffset: 0,
      endOffset: sourceQuote.length,
      exactText: sourceQuote,
      spanHashSha256: computeSha256(sourceQuote),
    };

    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId,
      sourceId,
      comparisonStatus: 'VERIFIED',
      semanticStance: 'CONTRADICTS',
      divergenceNotes: 'Refuted by official Paris records.',
      matchedSpans: [span],
      omittedOriginalSpans: [],
    };

    const claim: AtomicClaim = {
      id: claimId,
      documentId: crypto.randomUUID(),
      claimText,
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const output = await verifier.executeExtendedStage({
      comparisons: [comparison],
      claims: [claim],
      sources: [source],
      spans: [span],
      snapshotsBySourceId: {
        [sourceId]: sourceQuote,
      },
    });

    const updated = output.updatedClaims.find((c) => c.id === claimId);
    expect(updated?.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(updated?.framingStatus).toBe('UNDETERMINED');
  });

  // Scenario 10: Broad geographical evidence (French Guiana) does not establish narrower location (Kourou)
  it('Scenario 10: rejects SUPPORTS when evidence only mentions broader region and omits specific asserted location', () => {
    const claimText = 'The James Webb Space Telescope launched from Kourou, French Guiana.';
    const broadEvidenceQuote =
      'The telescope launched aboard an Ariane 5 rocket from French Guiana on December 25, 2021.';

    const semanticRes = evaluateSemanticStance(
      {
        proposedQuote: broadEvidenceQuote,
        stance: 'SUPPORTS',
        relevance: 'DIRECTLY_RELEVANT',
        entityAlignment: 'EXACT_MATCH',
        predicateRelation: 'EQUIVALENT',
        temporalAlignment: 'EXACT_OR_CONTAINED',
        modality: 'FACTUAL_HISTORICAL',
        evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
        contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
        quoteSubstantiatesStance: true,
        divergenceNotes: 'Evidence confirms launch from French Guiana.',
      },
      true,
      claimText,
    );

    expect(semanticRes.effectiveStance).toBe('INSUFFICIENT');
    expect(semanticRes.reasons[0]).toContain(
      'broader geographic entity ("French Guiana") but does not verify the specific asserted location ("Kourou")',
    );
  });

  // Scenario 11: False factual premises not misclassified as contextual omissions
  it('Scenario 11: defers framing to PREMISE_INACCURATE when any subclaim is factually inaccurate', async () => {
    const mockLlm = new MockLLMProvider();
    const stage = new StatementFramingStage(mockLlm, new Map());

    const inaccurateClaim: AtomicClaim = {
      id: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      claimText: 'The Eiffel Tower is in Berlin, Germany.',
      factualStatus: 'FACTUALLY_INACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const output = await stage.executeStage({
      statement: 'The Eiffel Tower was built in 1889 and is located in Berlin, Germany.',
      documentId: crypto.randomUUID(),
      claims: [inaccurateClaim],
      sources: [
        {
          id: crypto.randomUUID(),
          url: 'https://toureiffel.paris',
          title: 'Eiffel Tower',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'abc',
          origin: 'EXTERNAL_UNTRUSTED',
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ],
      comparisons: [],
      verifications: [],
    });

    expect(output.assessment.evidenceOutcome).toBe('PREMISE_INACCURATE');
    expect(output.assessment.proposedFraming).toBe('UNDETERMINED');
    expect(output.assessment.explanation).toContain('factual inaccuracy takes precedence');
  });

  // Scenario 12: Research publisher credibility classification (Our World in Data, Pew Research)
  it('Scenario 12: classifies Our World in Data and Pew Research Center as ESTABLISHED_RESEARCH_ORGANIZATION', async () => {
    const analyzer = new SourceQualityAnalysisStage();
    const sources: EvidenceSource[] = [
      {
        id: crypto.randomUUID(),
        url: 'https://ourworldindata.org/population-growth',
        title: 'Our World in Data',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'hash1',
        origin: 'EXTERNAL_UNTRUSTED',
      },
      {
        id: crypto.randomUUID(),
        url: 'https://www.pewresearch.org/demographics/india-population',
        title: 'Pew Research Center',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'hash2',
        origin: 'EXTERNAL_UNTRUSTED',
      },
    ];

    const res = await analyzer.executeStage({ sources });

    const owid = res.qualityClassifications.find((q) => q.sourceId === sources[0]?.id);
    expect(owid?.trustTier).toBe('ESTABLISHED_RESEARCH_ORGANIZATION');
    expect(owid?.domainVerification).toBe('VERIFIED_OUTLET');
    expect(owid?.hasEditorialProcess).toBe(true);

    const pew = res.qualityClassifications.find((q) => q.sourceId === sources[1]?.id);
    expect(pew?.trustTier).toBe('ESTABLISHED_RESEARCH_ORGANIZATION');
    expect(pew?.domainVerification).toBe('VERIFIED_OUTLET');
    expect(pew?.hasEditorialProcess).toBe(true);

    expect(ELIGIBLE_FRAMING_TIERS.has('ESTABLISHED_RESEARCH_ORGANIZATION')).toBe(true);
    expect(TRUST_TIER_SCORES.ESTABLISHED_RESEARCH_ORGANIZATION).toBeGreaterThanOrEqual(30);
  });

  // Scenario 13: Third-party census websites not classified as official government sources
  it('Scenario 13: excludes third-party census aggregators from PRIMARY_OFFICIAL tier', async () => {
    const analyzer = new SourceQualityAnalysisStage();
    const scrapers: EvidenceSource[] = [
      {
        id: crypto.randomUUID(),
        url: 'https://www.census2011.co.in/data/india.html',
        title: 'Census 2011 India Unofficial',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 's1',
        origin: 'EXTERNAL_UNTRUSTED',
      },
      {
        id: crypto.randomUUID(),
        url: 'https://indiacensus.net/population',
        title: 'India Census Net',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 's2',
        origin: 'EXTERNAL_UNTRUSTED',
      },
    ];

    const res = await analyzer.executeStage({ sources: scrapers });

    for (const qc of res.qualityClassifications) {
      expect(qc.trustTier).not.toBe('PRIMARY_OFFICIAL');
      expect(qc.trustTier).toBe('UNKNOWN_UNVERIFIED');
      expect(qc.domainVerification).toBe('UNVERIFIED_THIRD_PARTY');
    }
  });

  // Scenario 14: Contradiction-oriented query generation and lineage preservation
  it('Scenario 14: generates contradiction-oriented queries and preserves candidate lineage', async () => {
    let capturedPrompt = '';
    const mockLlm = {
      generateStructured: async (prompt: string) => {
        capturedPrompt = prompt;
        return {
          claims: [
            {
              claimId: 'claim-eiffel',
              queries: ['Eiffel Tower location city', 'where is Eiffel Tower located'],
            },
          ],
        };
      },
    } as unknown as ILLMProvider;

    const mockSearch = {
      search: async (_query: string) => [
        {
          url: 'https://www.toureiffel.paris/en',
          title: 'Official Eiffel Tower',
          snippet: 'Located in Paris, France.',
        },
      ],
    } as unknown as ISearchProvider;

    const discoverer = new SourceDiscoveryStage(mockLlm, mockSearch);
    const output = await discoverer.executeStage({
      claimIds: ['claim-eiffel'],
      maxCandidatesPerClaim: 5,
      claims: [
        {
          id: 'claim-eiffel',
          documentId: 'doc-1',
          claimText: 'The Eiffel Tower is in Berlin, Germany.',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
          origin: 'USER_INPUT',
        },
      ],
    });

    expect(capturedPrompt).toContain('Neutral / Contradiction-Oriented Entity-Property Query');
    expect(output.candidates.length).toBeGreaterThan(0);
    expect(output.candidates[0]?.claimId).toBe('claim-eiffel');
    expect(output.candidates[0]?.candidateUrl).toBe('https://www.toureiffel.paris/en');
  });

  // Scenario 15: Unattempted source accounting
  it('Scenario 15: includes contextual sources in comparison scheduling and records budget diagnostics', async () => {
    const mockLlm = new MockLLMProvider();
    const claimId = crypto.randomUUID();
    const src1Id = crypto.randomUUID();
    const src2Id = crypto.randomUUID();

    const text1 = 'Eiffel Tower located in Paris France with history and architecture.';
    const text2 = 'Eiffel Tower visiting hours and location in Paris Champ de Mars.';

    const snapshots = new Map<string, string>();
    snapshots.set(src1Id, text1);
    snapshots.set(src2Id, text2);

    const stage = new ClaimSourceComparisonStage(mockLlm, snapshots, { maxComparisonsPerClaim: 1 }); // max 1 comparison per claim

    const sources: EvidenceSource[] = [
      {
        id: src1Id,
        url: 'https://toureiffel.paris/en/history',
        title: 'Eiffel History',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: computeSha256(text1),
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'PRIMARY_OFFICIAL',
        isContextual: true, // Discovered contextually
      },
      {
        id: src2Id,
        url: 'https://paris.fr/eiffel-tower',
        title: 'Paris City Official',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: computeSha256(text2),
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'PRIMARY_OFFICIAL',
        isContextual: false,
      },
    ];

    const claims: AtomicClaim[] = [
      {
        id: claimId,
        documentId: crypto.randomUUID(),
        claimText: 'The Eiffel Tower is located in Paris.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      },
    ];

    const output = await stage.executeStage({
      claims,
      sources,
      candidates: [],
    });

    expect(output.comparisons).toBeDefined();

    // The unselected source must be accounted for as BUDGET_EXCLUDED, not discarded silently
    const budgetDiagnostics = stage.diagnostics.filter((d) => d.matchResult === 'BUDGET_EXCLUDED');
    expect(budgetDiagnostics.length).toBe(1);
    expect(stage.metrics.skippedComparisons).toBe(1);
  });

  // Scenario 16: Generated numerical narratives inconsistent with verified evidence
  it('Scenario 16: reconciles and sanitizes numerical narratives inconsistent with verified evidence (1,178 / 2,240 is ~53%, not one-third)', () => {
    const evidenceTexts = [
      'The British Board of Trade inquiry verified that the Titanic carried 20 lifeboats with a total capacity of 1,178 people for the 2,224 persons aboard.',
    ];
    const narrativeWithErroneousRatio =
      'While the ship had 20 lifeboats, their capacity was approximately one-third of the passengers aboard.';

    const { sanitizedNarrative, ratioFindings } = reconcileNarrativeRatios(
      narrativeWithErroneousRatio,
      evidenceTexts,
    );

    expect(ratioFindings.length).toBeGreaterThan(0);
    expect(ratioFindings[0]).toContain(
      'Narrative asserts "one-third" (~33.3%), but evidence ratio',
    );
    expect(sanitizedNarrative).toContain('approximately half (~50%)');
    expect(sanitizedNarrative).not.toContain('one-third');
  });

  // Scenario 17: Existing citation integrity and framing fail-closed protections
  it('Scenario 17: fails closed to UNDETERMINED if framing citation snapshot hash or quote is invalid', async () => {
    const mockLlm = {
      generateStructured: async () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Omitted passenger total alters scale of safety provision.',
        hasMaterialOmission: true,
        missingContext: 'Fabricated quotation not in snapshot',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'The statement omitted that 20 lifeboats were insufficient.',
        citations: [
          {
            sourceId: 'src-1',
            candidateId: 'C1',
            exactQuote: 'This exact quote does not exist in the snapshot text.',
          },
        ],
      }),
    } as unknown as ILLMProvider;

    const sourceText = 'The Titanic carried 20 lifeboats with capacity of 1,178.';
    const sourceHash = computeSha256(sourceText);
    const snapshots = new Map<string, string>();
    snapshots.set('src-1', sourceText);
    const stage = new StatementFramingStage(mockLlm, snapshots);

    const output = await stage.executeStage({
      statement: 'The Titanic had 20 lifeboats.',
      documentId: 'doc-1',
      claims: [
        {
          id: 'claim-1',
          documentId: 'doc-1',
          claimText: 'The Titanic had 20 lifeboats.',
          factualStatus: 'FACTUALLY_ACCURATE',
          framingStatus: 'ACCURATELY_FRAMED',
          origin: 'USER_INPUT',
        },
      ],
      sources: [
        {
          id: 'src-1',
          url: 'https://nationalarchives.gov.uk/titanic',
          title: 'National Archives',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: sourceHash,
          origin: 'EXTERNAL_UNTRUSTED',
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ],
      comparisons: [],
      verifications: [],
    });

    expect(output.assessment.framingClassification).toBe('UNDETERMINED');
    expect(output.assessment.evidenceOutcome).toBe('QUOTE_NOT_IN_SNAPSHOT');
    expect(output.assessment.isVerified).toBe(false);
  });

  // =========================================================================
  // Phase 4B.7.1: Targeted Numerical Integrity & Adversarial Scenarios
  // =========================================================================

  // Adversarial 1: A hospital with 500 beds, 1,200 employees and 40,000 annual patients
  it('Adversarial 1: rejects inferring an accommodation ratio from unrelated hospital quantities (beds, employees, annual patients)', () => {
    const evidenceText =
      'The regional medical center operates 500 beds, employs 1,200 staff members, and treats 40,000 annual patients.';
    const narrative =
      'The facility accommodated approximately one-third of its annual intake in primary beds.';
    const { sanitizedNarrative, ratioFindings } = reconcileNarrativeRatios(narrative, [
      evidenceText,
    ]);
    // Narrative must NOT be rewritten with arbitrary pairs like 500 / 1200 (~41.7%)
    expect(sanitizedNarrative).toBe(narrative);
    // Findings note that no compatible numerical ratio can be established from verified evidence
    expect(ratioFindings.length).toBeGreaterThan(0);
    expect(ratioFindings[0]).toContain('does not establish a compatible numerical ratio');
  });

  // Adversarial 2: Evidence containing actual passengers aboard and maximum vessel capacity
  it('Adversarial 2: binds ratio to actual occupancy aboard rather than maximum vessel capacity', () => {
    const evidenceText =
      'The ocean liner had a certified maximum passenger capacity of 3,500 people. On its maiden voyage, there were 2,240 passengers and crew aboard, and the lifeboats provided space for 1,178 persons.';
    const narrative =
      'The lifeboats provided capacity for approximately one-third of those aboard.';
    const { sanitizedNarrative, ratioFindings } = reconcileNarrativeRatios(narrative, [
      evidenceText,
    ]);
    // 1,178 / 2,240 = 52.6% (~ half), NOT 1,178 / 3,500 = 33.6% (one-third)
    expect(sanitizedNarrative).toContain('approximately half (~50%)');
    expect(sanitizedNarrative).not.toContain('one-third');
    expect(ratioFindings[0]).toContain('1,178 / 2,240 is actually 52.6%');
    expect(ratioFindings[0]).not.toContain('3,500');
  });

  // Adversarial 3: A valid ratio of 1,178 available places to 2,240 people yielding ~52.6%
  it('Adversarial 3: calculates valid ratio of 1,178 available places for 2,240 people yielding approximately 52.6%', () => {
    const result = validateRatioAgainstNarrative(
      1178,
      2240,
      'The lifeboats accommodated approximately one-third of the population.',
    );
    expect(result.computedRatio).toBeCloseTo(0.52589, 4);
    expect(result.computedPercentage).toBeCloseTo(52.59, 1);
    expect(result.isConsistent).toBe(false);
    expect(result.correctedNarrativeFraction).toBe('approximately half (~50%)');
  });

  // Adversarial 4: A valid numerical ratio accompanied by unrelated larger numbers
  it('Adversarial 4: binds valid numerical ratio while ignoring unrelated larger figures (capitalization, cargo)', () => {
    const evidenceText =
      'The corporation held $50,000,000 in capitalization and carried 100,000 cargo mailbags, while providing capacity of 1,178 places for the 2,240 people aboard.';
    const narrative = 'Lifeboat capacity was approximately one-third of the people aboard.';
    const { sanitizedNarrative, ratioFindings } = reconcileNarrativeRatios(narrative, [
      evidenceText,
    ]);
    expect(sanitizedNarrative).toContain('approximately half (~50%)');
    expect(ratioFindings[0]).toContain('1,178 / 2,240');
    expect(ratioFindings[0]).not.toContain('50,000,000');
    expect(ratioFindings[0]).not.toContain('100,000');
  });

  // Adversarial 5: A distance increasing from 20 m to 30 m (metres vs millions)
  it('Adversarial 5: interprets metres (20 m to 30 m) as distance rather than millions', () => {
    const assertion = analyzeDirectionalAssertion(
      'The clearance distance increased from 20 m to 30 m.',
    );
    expect(assertion).not.toBeNull();
    expect(assertion?.assertedDirection).toBe('INCREASE');
    expect(assertion?.actualDirection).toBe('INCREASE');
    expect(assertion?.isConsistent).toBe(true);
    expect(assertion?.startQuantity?.canonicalValue).toBe(20);
    expect(assertion?.endQuantity?.canonicalValue).toBe(30);
    expect(assertion?.startQuantity?.canonicalValue).not.toBe(20000000);
    expect(assertion?.endQuantity?.canonicalValue).not.toBe(30000000);
  });

  // Adversarial 6: Approximate quantities whose uncertainty prevents a definitive conclusion
  it('Adversarial 6: abstains from declaring definitive contradiction when approximate quantities overlap within margin of error', () => {
    const assertion = analyzeDirectionalAssertion(
      'The estimated population decreased from approximately 1,000 to about 1,010.',
    );
    expect(assertion).not.toBeNull();
    expect(assertion?.actualDirection).toBe('AMBIGUOUS');
    expect(assertion?.isConsistent).toBe(true);
  });

  // Adversarial 7: A negated assertion: "The population did not decrease from 100 to 120"
  it('Adversarial 7: handles negated directional assertion ("did not decrease from 100 to 120") consistently', () => {
    const assertion = analyzeDirectionalAssertion(
      'The population did not decrease from 100 to 120.',
    );
    expect(assertion).not.toBeNull();
    expect(assertion?.isNegated).toBe(true);
    expect(assertion?.actualDirection).toBe('INCREASE');
    expect(assertion?.isConsistent).toBe(true);
    expect(assertion?.inconsistencyExplanation).toBeUndefined();
  });

  // Adversarial 8: Internally contradictory figures without external evidence
  it('Adversarial 8: classifies internally contradictory figures as FACTUALLY_INACCURATE with zero citations and no external evidence claimed', async () => {
    const stage = new DeterministicVerificationStage();
    const claimId = crypto.randomUUID();
    const claim: AtomicClaim = {
      id: claimId,
      documentId: crypto.randomUUID(),
      claimText:
        'The organization budget decreased from $10 million in 2020 to $15 million in 2022.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };
    const output = await stage.executeExtendedStage({
      claims: [claim],
      sources: [],
      spans: [],
      comparisons: [],
      snapshotsBySourceId: {},
    });
    expect(claim.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(claim.contextNotes).toContain('Internal numerical contradiction');
    expect(output.citations).toHaveLength(0);
  });

  // Adversarial 9: Full pipeline investigation where atomic extraction separates numerical premises and directional conclusions
  it('Adversarial 9: correctly attributes contradiction to directional claim while preserving uncertainty of unverified numerical premises', async () => {
    const stage = new DeterministicVerificationStage();
    const statement =
      'The company revenue decreased from $10 million in 2020 to $15 million in 2022.';
    const premise1: AtomicClaim = {
      id: 'c1',
      documentId: 'doc-1',
      claimText: 'Company revenue was $10 million in 2020.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };
    const premise2: AtomicClaim = {
      id: 'c2',
      documentId: 'doc-1',
      claimText: 'Company revenue was $15 million in 2022.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };
    const directionalClaim: AtomicClaim = {
      id: 'c3',
      documentId: 'doc-1',
      claimText: 'Company revenue decreased between 2020 and 2022.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const output = await stage.executeExtendedStage({
      claims: [premise1, premise2, directionalClaim],
      sources: [],
      spans: [],
      comparisons: [],
      snapshotsBySourceId: {},
      statement,
    });

    // Premise claims preserve their unverified status
    expect(premise1.factualStatus).toBe('UNVERIFIABLE');
    expect(premise2.factualStatus).toBe('UNVERIFIABLE');

    // Directional claim is classified as FACTUALLY_INACCURATE due to internal contradiction
    expect(directionalClaim.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(directionalClaim.contextNotes).toContain('Internal numerical contradiction');
    expect(output.citations).toHaveLength(0);
  });

  // Adversarial 10: Demotes framing to UNDETERMINED when framing explanation asserts unsupported numerical fraction lacking compatible verified operands
  it('Adversarial 10: demotes framing to UNDETERMINED when framing explanation asserts unsupported numerical fraction lacking compatible verified operands', async () => {
    const sourceText =
      'The regional hospital operates 500 beds, employs 1,200 staff members, and treats 40,000 annual patients.';
    const sourceHash = computeSha256(sourceText);
    const snapshots = new Map<string, string>();
    snapshots.set('src-hospital', sourceText);

    const mockLlm = {
      generateStructured: async (prompt: string) => {
        const candId = prompt.match(/\[Candidate Passage: (C\w+)\]/)?.[1] ?? 'C1_1';
        return {
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Hospital claimed full capacity but had low intake.',
          hasMaterialOmission: true,
          missingContext:
            'The hospital accommodated approximately one-third of its annual intake in primary beds.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: true,
          explanation:
            'The facility is misleading because only one-third of admissions were accommodated.',
          citations: [
            {
              sourceId: 'src-hospital',
              candidateId: candId,
              exactQuote:
                'The regional hospital operates 500 beds, employs 1,200 staff members, and treats 40,000 annual patients.',
            },
          ],
        };
      },
    } as unknown as ILLMProvider;

    const stage = new StatementFramingStage(mockLlm, snapshots);
    const output = await stage.executeStage({
      statement: 'The regional medical center provided extensive care.',
      documentId: 'doc-1',
      claims: [
        {
          id: 'claim-1',
          documentId: 'doc-1',
          claimText: 'The regional medical center provided extensive care.',
          factualStatus: 'FACTUALLY_ACCURATE',
          framingStatus: 'ACCURATELY_FRAMED',
          origin: 'USER_INPUT',
        },
      ],
      sources: [
        {
          id: 'src-hospital',
          url: 'https://health.gov/hospital-data',
          title: 'Department of Health',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: sourceHash,
          origin: 'EXTERNAL_UNTRUSTED',
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ],
      comparisons: [],
      verifications: [],
    });

    // Must be demoted to UNDETERMINED because the fraction 'one-third' is unsubstantiated by evidence
    expect(output.assessment.framingClassification).toBe('UNDETERMINED');
    expect(output.assessment.evidenceOutcome).toBe('SEMANTIC_SUPPORT_UNVERIFIED');
    expect(output.assessment.isVerified).toBe(false);
    expect(output.assessment.explanation).toContain('unsubstantiated numerical fraction');
  });

  // Adversarial 11: Substantiates framing with sanitized narrative when verified operands establish compatible ratio
  it('Adversarial 11: substantiates framing with sanitized narrative when verified operands establish compatible ratio', async () => {
    const sourceId = crypto.randomUUID();
    const docId = crypto.randomUUID();
    const sourceText =
      'The inquiry confirmed the ship carried 20 lifeboats with capacity of 1,178 people for the 2,224 persons aboard.';
    const sourceHash = computeSha256(sourceText);
    const snapshots = new Map<string, string>();
    snapshots.set(sourceId, sourceText);

    const mockLlm = {
      generateStructured: async (prompt: string) => {
        const candId = prompt.match(/\[Candidate Passage: (C\w+)\]/)?.[1] ?? 'C1_1';
        return {
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Statement implies complete lifeboat safety.',
          hasMaterialOmission: true,
          missingContext: 'The lifeboats accommodated 1,178 people for the 2,224 persons aboard.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: true,
          explanation:
            'While compliant, lifeboats had capacity for approximately one-third of the passengers aboard.',
          citations: [
            {
              sourceId,
              candidateId: candId,
              exactQuote:
                'The inquiry confirmed the ship carried 20 lifeboats with capacity of 1,178 people for the 2,224 persons aboard.',
            },
          ],
        };
      },
    } as unknown as ILLMProvider;

    const stage = new StatementFramingStage(mockLlm, snapshots);
    const output = await stage.executeStage({
      statement: 'The ship was equipped with 20 lifeboats.',
      documentId: docId,
      claims: [
        {
          id: crypto.randomUUID(),
          documentId: docId,
          claimText: 'The ship was equipped with 20 lifeboats.',
          factualStatus: 'FACTUALLY_ACCURATE',
          framingStatus: 'ACCURATELY_FRAMED',
          origin: 'USER_INPUT',
        },
      ],
      sources: [
        {
          id: sourceId,
          url: 'https://archives.gov/inquiry',
          title: 'Official Maritime Inquiry',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: sourceHash,
          origin: 'EXTERNAL_UNTRUSTED',
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ],
      comparisons: [],
      verifications: [],
    });

    // Substantiated, but with narrative sanitized from one-third to approximately half (~50%)
    expect(output.assessment.framingClassification).toBe('MISLEADING_OMISSION');
    expect(output.assessment.isVerified).toBe(true);
    expect(output.assessment.explanation).toContain('approximately half (~50%)');
    expect(output.assessment.explanation).not.toContain('one-third');
  });
});
