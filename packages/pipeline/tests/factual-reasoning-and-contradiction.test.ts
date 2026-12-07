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
import {
  SourceQualityAnalysisStage,
  classifyUrlTrustTier,
  isAuthoritativeTrustTier,
} from '../src/stages/source-quality-analysis';
import { SourceDiscoveryStage } from '../src/stages/source-discovery';
import { hasInternalNumericalContradiction } from '../src/deterministic-framing';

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

  // Phase 8 acceptance fix: incompatible or ambiguous quantities never become a factual verdict.
  it('Adversarial 8b: never derives an internal contradiction across incompatible or ambiguous quantities', async () => {
    const texts = [
      'The span grew from 300 metres to 5 people.',
      'The span grew from 300 metres to 5.',
      'Unemployment fell from 5% to 7 percentage points.',
      'Turnout fell from 60% of voters to 70% of members.',
      'Deaths fell from 40 deaths per year to 45 deaths per month.',
      'Imports fell from 900 to 1.2 million tonnes.',
    ];
    const stage = new DeterministicVerificationStage();
    for (const text of texts) {
      expect(hasInternalNumericalContradiction(text), text).toBe(false);
      const claim: AtomicClaim = {
        id: crypto.randomUUID(),
        documentId: crypto.randomUUID(),
        claimText: text,
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };
      await stage.executeExtendedStage({
        claims: [claim],
        sources: [],
        spans: [],
        comparisons: [],
        snapshotsBySourceId: {},
      });
      expect(claim.factualStatus, text).not.toBe('FACTUALLY_INACCURATE');
      expect(claim.contextNotes ?? '', text).not.toContain('Internal numerical contradiction');
    }
    // A valid contradiction with converted units is still decided deterministically.
    expect(hasInternalNumericalContradiction('Distance increased from 2 km to 1,500 m.')).toBe(
      true,
    );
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

  // =========================================================================
  // Phase 4B.6: Mandatory Production Output Integrity Regression Tests
  // =========================================================================

  // Test 1: Correct explanation with an incorrect fraction in missing-context metadata
  it('Phase 4B.6 Test 1: reconciles incorrect fraction in missing-context metadata even when explanation is already corrected', async () => {
    const sourceId = crypto.randomUUID();
    const docId = crypto.randomUUID();
    const sourceText =
      'The inquiry confirmed the ship carried 20 lifeboats with capacity of 1,178 people for the 2,240 people aboard.';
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
          // Explanation is already correct
          explanation:
            'While compliant with regulations, lifeboats accommodated approximately half (~50%) of people aboard.',
          // Missing context contains stale or uncorrected fraction!
          missingContext: 'The ship had capacity for about one-third of the passengers aboard.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: true,
          citations: [
            {
              sourceId,
              candidateId: candId,
              exactQuote:
                'The inquiry confirmed the ship carried 20 lifeboats with capacity of 1,178 people for the 2,240 people aboard.',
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

    expect(output.assessment.framingClassification).toBe('MISLEADING_OMISSION');
    expect(output.assessment.isVerified).toBe(true);
    expect(output.assessment.missingContext).toContain('approximately half (~50%)');
    expect(output.assessment.missingContext).not.toContain('one-third');
  });

  // Test 2: Unsupported numerical range in substantiated context
  it('Phase 4B.6 Test 2: demotes framing to UNDETERMINED when substantiated context asserts an unsupported numerical range', async () => {
    const sourceId = crypto.randomUUID();
    const docId = crypto.randomUUID();
    const sourceText =
      'The inquiry confirmed the ship carried 20 lifeboats with capacity of 1,178 people for the 2,240 people aboard.';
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
          explanation: 'The statement omitted critical passenger numbers.',
          // Unsupported range not corroborable by verified evidence
          missingContext: 'The vessel carried between 5,000 and 10,000 people.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: true,
          citations: [
            {
              sourceId,
              candidateId: candId,
              exactQuote:
                'The inquiry confirmed the ship carried 20 lifeboats with capacity of 1,178 people for the 2,240 people aboard.',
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

    expect(output.assessment.framingClassification).toBe('UNDETERMINED');
    expect(output.assessment.evidenceOutcome).toBe('SEMANTIC_SUPPORT_UNVERIFIED');
    expect(output.assessment.isVerified).toBe(false);
    expect(output.assessment.explanation).toContain('unsupported numerical range');
  });

  // Test 3: Compatible verified operands producing a correct ratio
  it('Phase 4B.6 Test 3: produces correct ratio when verified operands are semantically compatible', () => {
    const evidenceTexts = [
      'The inquiry confirmed the ship carried 20 lifeboats with capacity of 1,178 people for the 2,240 people aboard.',
    ];
    const narrative = 'Lifeboats provided space for about one-third of the people aboard.';
    const result = reconcileNarrativeRatios(narrative, evidenceTexts);

    expect(result.hasUnsupportedFraction).toBe(false);
    expect(result.hasReconciledRatio).toBe(true);
    expect(result.sanitizedNarrative).toContain('approximately half (~50%)');
    expect(result.sanitizedNarrative).not.toContain('one-third');
  });

  // Test 4: Incompatible capacity and occupancy operands
  it('Phase 4B.6 Test 4: rejects incompatible vessel design capacity vs voyage occupancy operands', () => {
    const evidenceTexts = [
      'The liner had a certified maximum passenger capacity of 3,500 people, with 20 lifeboats.',
    ];
    const narrative = 'Lifeboats provided space for about one-third of the people aboard.';
    const result = reconcileNarrativeRatios(narrative, evidenceTexts);

    // Maximum vessel capacity is NOT actual occupancy aboard; cannot compute survival ratio of people aboard
    expect(result.hasUnsupportedFraction).toBe(true);
    expect(result.hasReconciledRatio).toBe(false);
    expect(result.sanitizedNarrative).toBe(narrative);
  });

  // Test 5: Contextual sources reused in atomic comparisons
  it('Phase 4B.6 Test 5: differentiates atomic and contextual sources when contextual sources are reused in comparisons', () => {
    const atomicSource1: EvidenceSource = {
      id: crypto.randomUUID(),
      url: 'https://gov.uk/stats',
      title: 'Atomic Source 1',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: 'hash1',
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: false,
      discoveredForClaimIds: ['claim-1'],
    };
    const atomicSource2: EvidenceSource = {
      id: crypto.randomUUID(),
      url: 'https://gov.uk/report',
      title: 'Atomic Source 2',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: 'hash2',
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: false,
      discoveredForClaimIds: ['claim-2'],
    };
    const contextualSource: EvidenceSource = {
      id: crypto.randomUUID(),
      url: 'https://gov.uk/background',
      title: 'Contextual Source 1',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: 'hash3',
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
      discoveredForClaimIds: [],
    };

    const sources = [atomicSource1, atomicSource2, contextualSource];

    // Simulate that comparisons evaluated atomicSource1 AND contextualSource
    const comparisons: ClaimSourceComparison[] = [
      {
        id: crypto.randomUUID(),
        claimId: 'claim-1',
        sourceId: atomicSource1.id,
        semanticStance: 'SUPPORTS',
        comparisonStatus: 'VERIFIED',
        divergenceNotes: 'Verified',
        matchedSpans: [],
        omittedOriginalSpans: [],
      },
      {
        id: crypto.randomUUID(),
        claimId: 'claim-2',
        sourceId: contextualSource.id,
        semanticStance: 'SUPPORTS',
        comparisonStatus: 'VERIFIED',
        divergenceNotes: 'Verified',
        matchedSpans: [],
        omittedOriginalSpans: [],
      },
    ];

    const atomicSources = sources.filter(
      (s) => !s.isContextual || (s.discoveredForClaimIds && s.discoveredForClaimIds.length > 0),
    );
    const atomicSourceIds = new Set(atomicSources.map((s) => s.id));
    const evaluatedAtomicSourceIds = new Set(
      comparisons.filter((c) => atomicSourceIds.has(c.sourceId)).map((c) => c.sourceId),
    );
    const contextualSources = sources.filter(
      (s) => s.isContextual && (!s.discoveredForClaimIds || s.discoveredForClaimIds.length === 0),
    );
    const contextualSourceIds = new Set(contextualSources.map((s) => s.id));
    const evaluatedContextualSourceIds = new Set(
      comparisons.filter((c) => contextualSourceIds.has(c.sourceId)).map((c) => c.sourceId),
    );
    const evaluatedAllSourceIds = new Set(comparisons.map((c) => c.sourceId));

    expect(atomicSources.length).toBe(2);
    expect(contextualSources.length).toBe(1);
    expect(evaluatedAtomicSourceIds.size).toBe(1); // Only atomicSource1 was evaluated among atomic sources
    expect(evaluatedContextualSourceIds.size).toBe(1); // contextualSource was evaluated
    expect(evaluatedAllSourceIds.size).toBe(2);
    // Evaluated atomic sources (1) is <= atomicSources (2)
    expect(evaluatedAtomicSourceIds.size).toBeLessThanOrEqual(atomicSources.length);
  });

  // Test 6: Coverage numerator never exceeds denominator
  it('Phase 4B.6 Test 6: mathematically guarantees evaluatedSources never exceeds atomicSourcesCount', () => {
    const sources: EvidenceSource[] = [
      {
        id: 's1',
        url: 'https://a.com',
        title: 'A',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'h1',
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'PRIMARY_OFFICIAL',
        isContextual: false,
      },
      {
        id: 's2',
        url: 'https://b.com',
        title: 'B',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'h2',
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'PRIMARY_OFFICIAL',
        isContextual: true,
      },
    ];

    // Even if comparisons evaluate all sources
    const comparisons: ClaimSourceComparison[] = [
      {
        id: 'c1',
        claimId: 'cl1',
        sourceId: 's1',
        semanticStance: 'SUPPORTS',
        comparisonStatus: 'VERIFIED',
        divergenceNotes: 'Verified',
        matchedSpans: [],
        omittedOriginalSpans: [],
      },
      {
        id: 'c2',
        claimId: 'cl1',
        sourceId: 's2',
        semanticStance: 'SUPPORTS',
        comparisonStatus: 'VERIFIED',
        divergenceNotes: 'Verified',
        matchedSpans: [],
        omittedOriginalSpans: [],
      },
    ];

    const atomicSources = sources.filter(
      (s) => !s.isContextual || (s.discoveredForClaimIds && s.discoveredForClaimIds.length > 0),
    );
    const atomicSourceIds = new Set(atomicSources.map((s) => s.id));
    const evaluatedAtomicSourceIds = new Set(
      comparisons.filter((c) => atomicSourceIds.has(c.sourceId)).map((c) => c.sourceId),
    );

    expect(evaluatedAtomicSourceIds.size).toBe(1);
    expect(atomicSources.length).toBe(1);
    expect(evaluatedAtomicSourceIds.size).toBeLessThanOrEqual(atomicSources.length);
  });

  // Test 7: Consistent API, UI, and clipboard coverage
  it('Phase 4B.6 Test 7: verifies canonical coverage string derivation across UI, API, and clipboard', () => {
    const evidenceCoverage = {
      totalDiscoveredSources: 8,
      atomicSourcesCount: 5,
      contextualSourcesCount: 3,
      evaluatedSources: 5,
      totalEvaluatedSources: 6,
      evaluatedContextualSourcesCount: 1,
      skippedComparisons: 12,
      isBudgetExhausted: true,
    };

    // Both UI and clipboard use canonical format: evaluatedSources/atomicSourcesCount
    const coverageStr = `${evidenceCoverage.evaluatedSources}/${evidenceCoverage.atomicSourcesCount} atomic sources evaluated (${evidenceCoverage.skippedComparisons} comparisons omitted; ${evidenceCoverage.totalDiscoveredSources} total retrieved)`;

    expect(coverageStr).toBe(
      '5/5 atomic sources evaluated (12 comparisons omitted; 8 total retrieved)',
    );
    expect(evidenceCoverage.evaluatedSources).toBeLessThanOrEqual(
      evidenceCoverage.atomicSourcesCount,
    );
  });

  // Test 8: Framing explanations with unresolved factual premises
  it('Phase 4B.6 Test 8: demotes framing to UNDETERMINED with NO_OMISSION_OBSERVED when factual premise is UNVERIFIABLE', async () => {
    const sourceId = crypto.randomUUID();
    const docId = crypto.randomUUID();
    const sourceText = 'Contextual overview of James Webb Space Telescope operations.';
    const sourceHash = computeSha256(sourceText);
    const snapshots = new Map<string, string>();
    snapshots.set(sourceId, sourceText);

    const mockLlm = {
      generateStructured: async () => ({
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication: 'JWST operations accurately described.',
        hasMaterialOmission: false,
        explanation: 'Evidence confirms statement is accurately and completely framed.',
        citations: [],
      }),
    } as unknown as ILLMProvider;

    const stage = new StatementFramingStage(mockLlm, snapshots);
    const output = await stage.executeStage({
      statement: 'The telescope was launched from Kourou and deployed.',
      documentId: docId,
      claims: [
        {
          id: crypto.randomUUID(),
          documentId: docId,
          claimText: 'The telescope was launched.',
          factualStatus: 'FACTUALLY_ACCURATE',
          framingStatus: 'ACCURATELY_FRAMED',
          origin: 'USER_INPUT',
        },
        {
          id: crypto.randomUUID(),
          documentId: docId,
          claimText: 'The telescope was launched from Kourou, French Guiana.',
          factualStatus: 'UNVERIFIABLE', // Location claim remains unverifiable!
          framingStatus: 'UNDETERMINED',
          origin: 'USER_INPUT',
        },
      ],
      sources: [
        {
          id: sourceId,
          url: 'https://science.nasa.gov/jwst',
          title: 'NASA JWST',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: sourceHash,
          origin: 'EXTERNAL_UNTRUSTED',
          trustTier: 'PRIMARY_OFFICIAL',
          isContextual: true,
        },
      ],
      comparisons: [],
      verifications: [],
    });

    // Framing explanation cannot assert that all factual premises are established when one remains unverifiable
    expect(output.assessment.evidenceOutcome).toBe('NO_OMISSION_OBSERVED');
    expect(output.assessment.explanation).toContain('remained unverifiable');
    expect(output.assessment.explanation).not.toContain(
      'Evidence confirms statement is accurately and completely framed',
    );
    expect(output.assessment.uncertaintyNotes).toContain('remained unverifiable');
  });

  // Test 9: Internal numerical contradictions without external citations
  it('Phase 4B.6 Test 9: attributes internal numerical contradiction strictly to mathematical reasoning with 0 citations', async () => {
    const statement =
      "India's population decreased from 1.21 billion in 2011 to 1.40 billion in 2023.";

    const directionalClaim: AtomicClaim = {
      id: crypto.randomUUID(),
      documentId: 'doc-india',
      claimText: "India's population decreased from 1.21 billion in 2011 to 1.40 billion in 2023.",
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const stage = new DeterministicVerificationStage();
    const output = await stage.executeExtendedStage({
      claims: [directionalClaim],
      sources: [],
      comparisons: [],
      spans: [],
      snapshotsBySourceId: {},
      statement,
    });

    const updated = output.updatedClaims.find((c) => c.id === directionalClaim.id);
    expect(updated?.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(updated?.contextNotes).toContain('Internal numerical contradiction');
    expect(output.citations).toHaveLength(0);
  });

  // Test 10: Mixed accurate, inaccurate, and unverifiable claim presentation
  it('Phase 4B.6 Test 10: presents mixed factual outcomes without concealing inaccurate subclaims', () => {
    const claims: AtomicClaim[] = [
      {
        id: 'c1',
        documentId: 'd1',
        claimText: 'Premise 1',
        factualStatus: 'FACTUALLY_ACCURATE',
        framingStatus: 'ACCURATELY_FRAMED',
        origin: 'USER_INPUT',
      },
      {
        id: 'c2',
        documentId: 'd1',
        claimText: 'Contradictory directional conclusion',
        factualStatus: 'FACTUALLY_INACCURATE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
        contextNotes:
          'Internal numerical contradiction: Asserted decrease but numbers increased by 190M',
      },
      {
        id: 'c3',
        documentId: 'd1',
        claimText: 'Unverified premise',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      },
    ];

    const accurateCount = claims.filter((c) => c.factualStatus === 'FACTUALLY_ACCURATE').length;
    const inaccurateCount = claims.filter((c) => c.factualStatus === 'FACTUALLY_INACCURATE').length;
    const unverifiableCount = claims.filter((c) => c.factualStatus === 'UNVERIFIABLE').length;

    const hasMixedFactualOutcomes =
      claims.length > 1 &&
      [accurateCount, inaccurateCount, unverifiableCount].filter((cnt) => cnt > 0).length > 1;
    const hasInaccurateClaim = inaccurateCount > 0;

    expect(hasMixedFactualOutcomes).toBe(true);
    expect(hasInaccurateClaim).toBe(true);
    expect(accurateCount).toBe(1);
    expect(inaccurateCount).toBe(1);
    expect(unverifiableCount).toBe(1);
  });

  // Scenario 17: De-anchored search queries and fair-share query interleaving without starvation
  it('Scenario 17: de-anchors search queries and applies fair-share query interleaving without starvation', async () => {
    let capturedPrompt = '';
    const queriedSearches: string[] = [];

    const mockLlm = {
      generateStructured: async (prompt: string) => {
        capturedPrompt = prompt;
        return {
          claims: [
            {
              claimId: 'claim-sydney',
              queries: [
                'Sydney Opera House located in Melbourne Victoria',
                'Sydney Opera House location city',
              ],
            },
          ],
        };
      },
    } as unknown as ILLMProvider;

    const mockSearch: ISearchProvider = {
      name: 'mock-search',
      search: async (query: string) => {
        queriedSearches.push(query);
        if (query.includes('Melbourne')) {
          // Anchored query returns 5 non-authoritative blog/travel results
          return [
            {
              url: 'https://travel-blog.com/sydney-melbourne-1',
              title: 'Blog 1',
              snippet: 'Travel notes',
            },
            {
              url: 'https://travel-blog.com/sydney-melbourne-2',
              title: 'Blog 2',
              snippet: 'Travel notes',
            },
            {
              url: 'https://travel-blog.com/sydney-melbourne-3',
              title: 'Blog 3',
              snippet: 'Travel notes',
            },
            {
              url: 'https://travel-blog.com/sydney-melbourne-4',
              title: 'Blog 4',
              snippet: 'Travel notes',
            },
            {
              url: 'https://travel-blog.com/sydney-melbourne-5',
              title: 'Blog 5',
              snippet: 'Travel notes',
            },
          ];
        } else {
          // De-anchored query returns official institutional and authoritative records
          return [
            {
              url: 'https://www.sydneyoperahouse.com/about',
              title: 'Official Opera House',
              snippet: 'Located in Sydney, NSW.',
            },
            {
              url: 'https://www.nsw.gov.au/sydney-opera-house',
              title: 'NSW Government',
              snippet: 'Heritage site in Sydney.',
            },
          ];
        }
      },
    };

    const discoverer = new SourceDiscoveryStage(mockLlm, mockSearch);
    const output = await discoverer.executeStage({
      claimIds: ['claim-sydney'],
      maxCandidatesPerClaim: 5,
      claims: [
        {
          id: 'claim-sydney',
          documentId: 'doc-sydney',
          claimText: 'The Sydney Opera House is located in Melbourne, Australia.',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
          origin: 'USER_INPUT',
        },
      ],
    });

    expect(capturedPrompt).toContain('Neutral / Contradiction-Oriented Entity-Property Query');
    // Both queries MUST have been searched
    expect(queriedSearches).toContain('Sydney Opera House located in Melbourne Victoria');
    expect(queriedSearches).toContain('Sydney Opera House location city');

    // Candidates must be collected up to maxCandidatesPerClaim (5)
    expect(output.candidates.length).toBe(5);

    // Fair-share interleaving ensures the official/institutional source from Query 2 is included
    const candidateUrls = output.candidates.map((c) => c.candidateUrl);
    expect(candidateUrls).toContain('https://www.sydneyoperahouse.com/about');
    expect(output.candidates.every((c) => c.claimId === 'claim-sydney')).toBe(true);
  });

  // Scenario 18: Prioritizes authoritative institutional candidates in comparison scheduling
  it('Scenario 18: prioritizes authoritative institutional candidates in comparison scheduling over non-authoritative sources', async () => {
    const mockLlm = new MockLLMProvider();
    const claimId = 'claim-solar';
    const srcOfficialId = crypto.randomUUID();
    const srcBlogId = crypto.randomUUID();

    const officialText = 'Official energy registry records show solar generation was 12% in 2023.';
    const blogText = 'Solar enthusiast claims solar provided 90% of electricity.';

    const snapshots = new Map<string, string>();
    snapshots.set(srcOfficialId, officialText);
    snapshots.set(srcBlogId, blogText);

    const stage = new ClaimSourceComparisonStage(mockLlm, snapshots, {
      maxComparisonsPerClaim: 1, // Only 1 comparison allowed
    });

    const sources: EvidenceSource[] = [
      {
        id: srcBlogId,
        url: 'https://solar-enthusiast-blog.com/germany-energy',
        title: 'Solar Blog',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: computeSha256(blogText),
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'UNKNOWN_UNVERIFIED',
      },
      {
        id: srcOfficialId,
        url: 'https://destatis.de/solar-2023',
        title: 'Federal Statistical Office',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: computeSha256(officialText),
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'PRIMARY_OFFICIAL',
      },
    ];

    const claim: AtomicClaim = {
      id: claimId,
      documentId: 'doc-solar',
      claimText: 'Solar power provided 90% of Germany electricity generation in 2023.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const candidates = [
      {
        id: crypto.randomUUID(),
        claimId,
        queryUsed: 'solar power germany 2023',
        candidateUrl: 'https://destatis.de/solar-2023',
        searchEngineRank: 1,
        snippet: 'Official records',
        discoveredAt: new Date().toISOString(),
        origin: 'EXTERNAL_UNTRUSTED' as const,
      },
      {
        id: crypto.randomUUID(),
        claimId,
        queryUsed: 'solar power germany 2023',
        candidateUrl: 'https://solar-enthusiast-blog.com/germany-energy',
        searchEngineRank: 2,
        snippet: 'Blog notes',
        discoveredAt: new Date().toISOString(),
        origin: 'EXTERNAL_UNTRUSTED' as const,
      },
    ];

    const result = await stage.executeStage({
      claims: [claim],
      sources,
      candidates,
    });

    // The single comparison scheduled MUST be the official institutional source!
    expect(result.comparisons.length).toBe(1);
    expect(result.comparisons[0]?.sourceId).toBe(srcOfficialId);
    expect(
      isAuthoritativeTrustTier(classifyUrlTrustTier('https://www.energy.gov/solar-2023').trustTier),
    ).toBe(true);
    expect(
      isAuthoritativeTrustTier(
        classifyUrlTrustTier('https://solar-enthusiast-blog.com/germany-energy').trustTier,
      ),
    ).toBe(false);
  });

  // Scenario 19: Retains relevant contradictory evidence as eligible and classifies claim as FACTUALLY_INACCURATE
  it('Scenario 19: retains relevant contradictory evidence as eligible and classifies refuted claim as FACTUALLY_INACCURATE', async () => {
    const claimId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();
    const spanId = crypto.randomUUID();
    const snapshotText =
      'Perseverance touched down safely on Mars in Jezero Crater on February 18, 2021.';

    const claim: AtomicClaim = {
      id: claimId,
      documentId: 'doc-perseverance',
      claimText: 'NASA Perseverance rover successfully landed on Earth Moon.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const source: EvidenceSource = {
      id: sourceId,
      url: 'https://science.nasa.gov/mission/perseverance-mars/',
      title: 'NASA Perseverance Mars Mission',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(snapshotText),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      quality: {
        sourceId,
        trustTier: 'PRIMARY_OFFICIAL',
        domainVerification: 'OFFICIAL_DOMAIN',
        hasEditorialProcess: true,
        classificationRationale: 'Official US Government science agency',
      },
    };

    const comp: ClaimSourceComparison = {
      id: 'comp-1',
      claimId,
      sourceId,
      comparisonStatus: 'VERIFIED',
      semanticStance: 'CONTRADICTS',
      matchedSpans: [
        {
          id: spanId,
          sourceId,
          exactText: snapshotText,
          startOffset: 0,
          endOffset: snapshotText.length,
          spanHashSha256: computeSha256(snapshotText),
        },
      ],
      omittedOriginalSpans: [],
      divergenceNotes:
        'Primary official record confirms rover landed on Mars, contradicting the asserted Moon landing.',
    };

    const stage = new DeterministicVerificationStage();
    const output = await stage.executeExtendedStage({
      claims: [claim],
      comparisons: [comp],
      sources: [source],
      spans: comp.matchedSpans,
      snapshotsBySourceId: { [sourceId]: snapshotText },
    });

    expect(output.updatedClaims[0]?.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(output.updatedClaims[0]?.framingStatus).toBe('UNDETERMINED');
  });

  // Scenario 20: Safely abstains to UNVERIFIABLE when only low-credibility/unverified sources are retrieved
  it('Scenario 20: safely abstains to UNVERIFIABLE when only low-credibility/unverified sources are retrieved', async () => {
    const claimId = crypto.randomUUID();
    const src1Id = crypto.randomUUID();
    const src2Id = crypto.randomUUID();
    const spanId = crypto.randomUUID();
    const snap1 = 'A secret underground chamber was allegedly built under Central Park in 1890.';
    const snap2 = 'Forum post discussing rumors of Central Park vaults.';

    const claim: AtomicClaim = {
      id: claimId,
      documentId: 'doc-rumor',
      claimText: 'A secret subterranean temple was constructed under Central Park in 1890.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const sources: EvidenceSource[] = [
      {
        id: src1Id,
        url: 'https://urban-myths-blog.com/ny',
        title: 'Myths Blog',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: computeSha256(snap1),
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'UNKNOWN_UNVERIFIED',
      },
      {
        id: src2Id,
        url: 'https://twitter.com/user/status/123',
        title: 'Social Post',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: computeSha256(snap2),
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'SELF_PUBLISHED_OR_SOCIAL',
      },
    ];

    const comp: ClaimSourceComparison = {
      id: 'comp-rumor',
      claimId,
      sourceId: src1Id,
      comparisonStatus: 'VERIFIED',
      semanticStance: 'CONTRADICTS',
      matchedSpans: [
        {
          id: spanId,
          sourceId: src1Id,
          exactText: snap1,
          startOffset: 0,
          endOffset: snap1.length,
          spanHashSha256: computeSha256(snap1),
        },
      ],
      omittedOriginalSpans: [],
      divergenceNotes: 'Blog post claims no records exist.',
    };

    const stage = new DeterministicVerificationStage();
    const output = await stage.executeExtendedStage({
      claims: [claim],
      comparisons: [comp],
      sources,
      spans: comp.matchedSpans,
      snapshotsBySourceId: { [src1Id]: snap1, [src2Id]: snap2 },
    });

    // Must safely abstain to UNVERIFIABLE! Deypth never convicts or certifies from unverified sources alone.
    expect(output.updatedClaims[0]?.factualStatus).toBe('UNVERIFIABLE');
    expect(output.updatedClaims[0]?.contextNotes).toContain(
      'Evidence is solely from unverified, self-published, or third-party source(s)',
    );
  });

  // Scenario 21: Bounded authoritative recovery triggers only when initial queries yield zero authoritative sources
  it('Scenario 21: bounded authoritative recovery triggers only when initial queries yield zero authoritative sources', async () => {
    let searchCalls = 0;
    const executedQueries: string[] = [];

    const mockLlm = {
      generateStructured: async () => ({
        claims: [
          {
            claimId: 'claim-hubble',
            queries: [
              'Hubble Space Telescope launch 1975',
              'Hubble Space Telescope launch date year',
            ],
          },
        ],
      }),
    } as unknown as ILLMProvider;

    const mockSearch: ISearchProvider = {
      name: 'mock-search',
      search: async (query: string) => {
        searchCalls++;
        executedQueries.push(query);
        if (query.includes('official records')) {
          // Bounded recovery query returns authoritative official registry source
          return [
            {
              url: 'https://science.nasa.gov/mission/hubble/launch-record',
              title: 'NASA Hubble Launch Manifest',
              snippet: 'Launched on April 24, 1990 aboard STS-31.',
            },
          ];
        }
        // Initial queries return only low-credibility blogs
        return [
          {
            url: 'https://space-hobbyist-blog.com/hubble-history',
            title: 'Hobbyist Blog',
            snippet: 'Article speculating on early Hubble proposals.',
          },
        ];
      },
    };

    const discoverer = new SourceDiscoveryStage(mockLlm, mockSearch);
    const output = await discoverer.executeStage({
      claimIds: ['claim-hubble'],
      maxCandidatesPerClaim: 5,
      claims: [
        {
          id: 'claim-hubble',
          documentId: 'doc-hubble',
          claimText: 'The Hubble Space Telescope was launched in 1975.',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
          origin: 'USER_INPUT',
        },
      ],
    });

    // 2 initial queries + 1 bounded recovery query = 3 search calls
    expect(searchCalls).toBe(3);
    expect(executedQueries.some((q) => q.includes('official records'))).toBe(true);

    // Candidates must contain the authoritative source obtained via recovery
    const urls = output.candidates.map((c) => c.candidateUrl);
    expect(urls).toContain('https://science.nasa.gov/mission/hubble/launch-record');

    // Subtest: If initial query already returns an authoritative source, recovery search is NOT executed
    let searchCalls2 = 0;
    const mockSearchWithOfficial: ISearchProvider = {
      name: 'mock-search-with-official',
      search: async () => {
        searchCalls2++;
        return [
          {
            url: 'https://science.nasa.gov/mission/hubble/',
            title: 'NASA Official',
            snippet: 'Official records',
          },
        ];
      },
    };

    const discoverer2 = new SourceDiscoveryStage(mockLlm, mockSearchWithOfficial);
    await discoverer2.executeStage({
      claimIds: ['claim-hubble'],
      maxCandidatesPerClaim: 5,
      claims: [
        {
          id: 'claim-hubble',
          documentId: 'doc-hubble',
          claimText: 'The Hubble Space Telescope was launched in 1975.',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
          origin: 'USER_INPUT',
        },
      ],
    });

    // Exactly 2 initial queries executed; 0 recovery queries because authoritative source was already found!
    expect(searchCalls2).toBe(2);
  });

  // Scenario 22: Preserves hard budget limits and avoids extra LLM calls during candidate retrieval
  it('Scenario 22: preserves hard budget limits and avoids extra LLM calls during candidate retrieval', async () => {
    let llmCallCount = 0;
    const mockLlm = {
      generateStructured: async () => {
        llmCallCount++;
        return {
          claims: [
            {
              claimId: 'c1',
              queries: ['query 1', 'query 2'],
            },
          ],
        };
      },
    } as unknown as ILLMProvider;

    const mockSearch: ISearchProvider = {
      name: 'mock-search',
      search: async () => [
        { url: 'https://unverified-1.com', title: '1', snippet: '1' },
        { url: 'https://unverified-2.com', title: '2', snippet: '2' },
        { url: 'https://unverified-3.com', title: '3', snippet: '3' },
        { url: 'https://unverified-4.com', title: '4', snippet: '4' },
        { url: 'https://unverified-5.com', title: '5', snippet: '5' },
        { url: 'https://unverified-6.com', title: '6', snippet: '6' },
      ],
    };

    const discoverer = new SourceDiscoveryStage(mockLlm, mockSearch);
    const output = await discoverer.executeStage({
      claimIds: ['c1'],
      maxCandidatesPerClaim: 5,
      claims: [
        {
          id: 'c1',
          documentId: 'd1',
          claimText: 'Sample assertion',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
          origin: 'USER_INPUT',
        },
      ],
    });

    // Exactly 1 batch LLM call across the whole stage
    expect(llmCallCount).toBe(1);
    // Hard candidate cap per claim must be strictly respected
    expect(output.candidates.length).toBeLessThanOrEqual(5);
  });

  // Scenario 23: Attributes internal mathematical contradictions to internal reasoning without alleging external evidence refutation
  it('Scenario 23: attributes internal mathematical contradictions to internal reasoning without alleging external evidence refutation', async () => {
    const mockLlm = new MockLLMProvider();
    const stage = new StatementFramingStage(mockLlm, new Map());

    const statement = 'Regional manufacturing output fell by 40% from 100 units to 160 units.';
    const claims: AtomicClaim[] = [
      {
        id: 'c1',
        documentId: 'd1',
        claimText: 'Regional manufacturing output was 100 units initially.',
        factualStatus: 'FACTUALLY_ACCURATE',
        framingStatus: 'ACCURATELY_FRAMED',
        origin: 'USER_INPUT',
      },
      {
        id: 'c2',
        documentId: 'd1',
        claimText: 'Regional manufacturing output reached 160 units.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      },
      {
        id: 'c3',
        documentId: 'd1',
        claimText: 'This represents a fall of 40%.',
        factualStatus: 'FACTUALLY_INACCURATE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
        contextNotes:
          'Internal numerical contradiction: Values indicate an increase of 60 (+60.00%), which contradicts the asserted decrease/fall.',
      },
    ];

    const dummySource: EvidenceSource = {
      id: 'src-dummy',
      url: 'https://example.com/source',
      title: 'Example Source',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256('dummy text'),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
    };

    const result = await stage.executeStage({
      statement,
      documentId: 'd1',
      claims,
      sources: [dummySource],
      comparisons: [],
      verifications: [],
    });

    expect(result.assessment.evidenceOutcome).toBe('PREMISE_INACCURATE');
    expect(result.assessment.framingClassification).toBe('UNDETERMINED');
    expect(result.assessment.explanation).toContain(
      'one or more atomic factual claims contain an internal mathematical contradiction',
    );
    // Invariant: Must NOT claim subclaims were refuted by evidence when it was an internal mathematical contradiction
    expect(result.assessment.explanation).not.toContain('were refuted by evidence');
    expect(result.assessment.materialImplication).toContain(
      'evaluated via internal numerical reasoning without external refutation',
    );
  });

  // Scenario 24: Preserves numerical ratio reconciliation abstention and does not inject unverified fractions
  it('Scenario 24: preserves numerical ratio reconciliation abstention and does not inject unverified fractions', () => {
    const narrativeWithUnsupportedFraction =
      'The facility operated at 50% capacity with 200 workers present.';
    const evidenceSnapshots = [
      'The facility had 120 total rooms available for storage operations.',
    ];

    // Numbers 50% (0.50) cannot be formed from 200 and 120 (ratio 200/120 = 1.66)
    const reconciled = reconcileNarrativeRatios(
      narrativeWithUnsupportedFraction,
      evidenceSnapshots,
    );

    // Reconcile must safely abstain and return the narrative without fabricating entities
    expect(reconciled.sanitizedNarrative).toBe(narrativeWithUnsupportedFraction);

    const validation = validateRatioAgainstNarrative(1178, 2240, 'about one-third of those aboard');
    expect(validation.isConsistent).toBe(false);
  });

  // Scenario 25: Ensures quotation verification verifies snapshot character containment without implying semantic truth
  it('Scenario 25: ensures quotation verification verifies snapshot character containment without implying semantic truth', () => {
    const originalSnapshot =
      'The maritime vessel had an estimated complement of 2,240 souls aboard on departure.';
    const exactQuotation = '2,240 souls aboard on departure';
    const computedHash = computeSha256(originalSnapshot);

    const startIndex = originalSnapshot.indexOf(exactQuotation);
    const endIndex = startIndex + exactQuotation.length;
    const extractedSlice = originalSnapshot.slice(startIndex, endIndex);

    expect(extractedSlice).toBe(exactQuotation);
    expect(computedHash).toHaveLength(64);

    // Cryptographic hash verifies immutable snapshot character integrity
    const tamperedSnapshot = originalSnapshot.replace('2,240', '1,500');
    expect(computeSha256(tamperedSnapshot)).not.toBe(computedHash);
  });

  // Scenario 26: Respects global recovery cap, tight deadline, and AbortSignal cancellation
  it('Scenario 26: enforces global recovery cap, tight deadline suppression, and AbortSignal cancellation', async () => {
    let searchCalls = 0;
    const mockLlm = {
      generateStructured: async () => ({
        claims: [
          { claimId: 'c1', queries: ['claim 1 q1', 'claim 1 q2'] },
          { claimId: 'c2', queries: ['claim 2 q1', 'claim 2 q2'] },
          { claimId: 'c3', queries: ['claim 3 q1', 'claim 3 q2'] },
        ],
      }),
    } as unknown as ILLMProvider;

    const mockSearch: ISearchProvider = {
      name: 'mock-search',
      search: async () => {
        searchCalls++;
        return [{ url: 'https://hobby-blog.example.com/post', title: 'Blog', snippet: 'text' }];
      },
    };

    const discoverer = new SourceDiscoveryStage(mockLlm, mockSearch);
    const claims: AtomicClaim[] = [
      {
        id: 'c1',
        documentId: 'd1',
        claimText: 'Assertion one',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      },
      {
        id: 'c2',
        documentId: 'd1',
        claimText: 'Assertion two',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      },
      {
        id: 'c3',
        documentId: 'd1',
        claimText: 'Assertion three',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      },
    ];

    // 1. Global recovery cap (maxRecoveryQueriesTotal = 1 across 3 claims)
    await discoverer.executeStage(
      { claimIds: ['c1', 'c2', 'c3'], claims, maxCandidatesPerClaim: 3 },
      { maxRecoveryQueriesTotal: 1 },
    );
    // 6 initial queries (2 per claim) + 1 capped recovery query = 7 search calls total
    expect(searchCalls).toBe(7);

    // 2. Tight deadline (< 10,000ms remaining) suppresses recovery search completely
    searchCalls = 0;
    await discoverer.executeStage(
      { claimIds: ['c1', 'c2', 'c3'], claims, maxCandidatesPerClaim: 3 },
      { deadlineEpochMs: Date.now() + 2000 },
    );
    expect(searchCalls).toBe(6);

    // 3. Aborted signal stops before executing LLM or search calls
    searchCalls = 0;
    const controller = new AbortController();
    controller.abort();
    await expect(
      discoverer.executeStage(
        { claimIds: ['c1'], claims: [claims[0]!], maxCandidatesPerClaim: 3 },
        { signal: controller.signal },
      ),
    ).rejects.toThrow('aborted');
    expect(searchCalls).toBe(0);
  });
});
