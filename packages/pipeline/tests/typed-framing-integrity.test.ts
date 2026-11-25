import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  ComparisonFramingMetadata,
  EvidenceSource,
  EvidenceSpan,
} from '@ghostwriter/core';
import { extractFramingMetadata } from '@ghostwriter/core';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { ComparisonEnforcementEngine, DeterministicSpanVerifier } from '@ghostwriter/verification';
import { DeterministicVerificationStage } from '../src/stages/deterministic-verification';
import { MissingContextDetectionStage } from '../src/stages/missing-context-detection';
import { InvestigationPipeline } from '../src/investigation-pipeline';

function computeSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('Phase 2D.2: Typed Framing Contracts and Integrity', () => {
  const spanVerifier = new DeterministicSpanVerifier();
  const comparisonEnforcer = new ComparisonEnforcementEngine(spanVerifier);

  const officialSourceUrl = 'https://nationalarchives.gov.uk/titanic-record';
  const sourceText =
    'The Titanic was equipped with 20 lifeboats, exceeding the Board of Trade regulations. ' +
    'However, total lifeboat capacity was only 1,178 people, far short of the roughly 2,224 passengers and crew aboard.';
  const snapshotHash = computeSha256(sourceText);

  const matchedQuote = 'The Titanic was equipped with 20 lifeboats';
  const matchedStart = sourceText.indexOf(matchedQuote);
  const matchedEnd = matchedStart + matchedQuote.length;

  const omittedQuote =
    'total lifeboat capacity was only 1,178 people, far short of the roughly 2,224 passengers and crew aboard';
  const omittedStart = sourceText.indexOf(omittedQuote);
  const omittedEnd = omittedStart + omittedQuote.length;

  function createBaseFixtures() {
    const claimId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();

    const claim: AtomicClaim = {
      id: claimId,
      documentId: crypto.randomUUID(),
      claimText: 'The Titanic carried 20 lifeboats.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const source: EvidenceSource = {
      id: sourceId,
      url: officialSourceUrl,
      title: 'National Archives: Titanic Inquiry',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: snapshotHash,
      trustTier: 'PRIMARY_OFFICIAL',
    };

    const matchedSpan: EvidenceSpan = {
      id: crypto.randomUUID(),
      sourceId,
      startOffset: matchedStart,
      endOffset: matchedEnd,
      exactText: matchedQuote,
      spanHashSha256: computeSha256(matchedQuote),
    };

    const omittedSpan: EvidenceSpan = {
      id: crypto.randomUUID(),
      sourceId,
      startOffset: omittedStart,
      endOffset: omittedEnd,
      exactText: omittedQuote,
      spanHashSha256: computeSha256(omittedQuote),
    };

    return { claimId, sourceId, claim, source, matchedSpan, omittedSpan };
  }

  // 1. Verified material omission
  it('1. Verified material omission -> FACTUALLY_ACCURATE with MISLEADING_OMISSION and clean context gap', async () => {
    const { claim, source, matchedSpan, omittedSpan } = createBaseFixtures();

    const framingMetadata: ComparisonFramingMetadata = {
      proposedFraming: 'MISLEADING_OMISSION',
      hasMaterialOmission: true,
      omissionExplanation: 'Lifeboat capacity was severely inadequate for total passengers.',
      sourceId: source.id,
      omittedQuotation: omittedQuote,
      verifiedSpanId: omittedSpan.id,
      verifiedSpan: omittedSpan,
      verificationOutcome: 'VERIFIED_MATERIAL_OMISSION',
      isVerified: true,
    };

    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: [omittedSpan],
      divergenceNotes: 'Supporting statement with material capacity omission.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      framingMetadata,
      origin: 'MODEL_GENERATED',
    };

    // Stage 8: Missing Context Detection
    const gapStage = new MissingContextDetectionStage();
    const { contextGaps } = await gapStage.executeStage({
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
    });

    expect(contextGaps).toHaveLength(1);
    expect(contextGaps[0]?.gapDescription).toBe(
      'Lifeboat capacity was severely inadequate for total passengers.',
    );
    expect(contextGaps[0]?.category).toBe('MISSING_QUALIFIERS');

    // Stage 9: Deterministic Verification
    const verifStage = new DeterministicVerificationStage();
    const result = await verifStage.executeExtendedStage({
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
      spans: [matchedSpan, omittedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });

    const updatedClaim = result.updatedClaims[0]!;
    expect(updatedClaim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(updatedClaim.framingStatus).toBe('MISLEADING_OMISSION');
  });

  // 2. Proposed omission with nonexistent quote
  it('2. Proposed omission with nonexistent quote -> rejects omission, does NOT yield MISLEADING_OMISSION', async () => {
    const { claim, source, matchedSpan } = createBaseFixtures();

    const framingMetadata: ComparisonFramingMetadata = {
      proposedFraming: 'MISLEADING_OMISSION',
      hasMaterialOmission: true,
      omissionExplanation: 'Hallucinated claim that ships required 50 lifeboats.',
      sourceId: source.id,
      omittedQuotation: 'Ships were required to carry at least 50 lifeboats by law.',
      verificationOutcome: 'UNVERIFIED_NONEXISTENT_QUOTE',
      isVerified: false,
    };

    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: [], // Empty because quote was not in snapshot
      divergenceNotes: 'Supporting with unverified omission.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      framingMetadata,
      origin: 'MODEL_GENERATED',
    };

    const gapStage = new MissingContextDetectionStage();
    const { contextGaps } = await gapStage.executeStage({
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
    });
    expect(contextGaps).toHaveLength(0);

    const verifStage = new DeterministicVerificationStage();
    const result = await verifStage.executeExtendedStage({
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
      spans: [matchedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });

    const updatedClaim = result.updatedClaims[0]!;
    expect(updatedClaim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(updatedClaim.framingStatus).not.toBe('MISLEADING_OMISSION');
  });

  // 3. Incorrect source ID
  it('3. Incorrect source ID -> rejected by enforcement and deterministic verification', async () => {
    const { claim, source, matchedSpan, omittedSpan } = createBaseFixtures();
    const differentSourceId = crypto.randomUUID();

    // Adversarial framing metadata referencing a different source
    const framingMetadata: ComparisonFramingMetadata = {
      proposedFraming: 'MISLEADING_OMISSION',
      hasMaterialOmission: true,
      omissionExplanation: 'Cross-source omission injection attempt.',
      sourceId: differentSourceId, // Different source ID!
      omittedQuotation: omittedQuote,
      verifiedSpanId: omittedSpan.id,
      verifiedSpan: omittedSpan,
      verificationOutcome: 'VERIFIED_MATERIAL_OMISSION',
      isVerified: true,
    };

    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: [omittedSpan],
      divergenceNotes: 'Comparison with mismatched framing source ID.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      framingMetadata,
      origin: 'MODEL_GENERATED',
    };

    // Test ComparisonEnforcementEngine
    const enforceResult = comparisonEnforcer.enforceComparison(comparison, {
      claims: new Map([[claim.id, claim]]),
      sources: new Map([[source.id, source]]),
      snapshots: new Map([[source.id, sourceText]]),
    });

    expect(enforceResult.reasons.some((r) => r.includes('sourceId'))).toBe(true);
    expect(comparison.framingMetadata?.isVerified).toBe(false);
    expect(comparison.framingMetadata?.verificationOutcome).toBe('UNVERIFIED_SOURCE_MISMATCH');

    // Test DeterministicVerificationStage
    const verifStage = new DeterministicVerificationStage();
    const result = await verifStage.executeExtendedStage({
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
      spans: [matchedSpan, omittedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });

    expect(result.updatedClaims[0]?.framingStatus).not.toBe('MISLEADING_OMISSION');
  });

  // 4. Incorrect snapshot hash
  it('4. Incorrect snapshot hash -> span verification fails and framing judgments withdrawn', async () => {
    const { claim, source, matchedSpan, omittedSpan } = createBaseFixtures();
    // Tamper source snapshot hash
    const corruptedSource: EvidenceSource = {
      ...source,
      snapshotHashSha256: 'f'.repeat(64),
    };

    const framingMetadata: ComparisonFramingMetadata = {
      proposedFraming: 'MISLEADING_OMISSION',
      hasMaterialOmission: true,
      omissionExplanation: 'Tampered hash test.',
      sourceId: source.id,
      omittedQuotation: omittedQuote,
      verifiedSpanId: omittedSpan.id,
      verifiedSpan: omittedSpan,
      verificationOutcome: 'VERIFIED_MATERIAL_OMISSION',
      isVerified: true,
    };

    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: [omittedSpan],
      divergenceNotes: 'Comparison with corrupted snapshot hash.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      framingMetadata,
      origin: 'MODEL_GENERATED',
    };

    const verifStage = new DeterministicVerificationStage();
    const result = await verifStage.executeExtendedStage({
      claims: [claim],
      sources: [corruptedSource],
      comparisons: [comparison],
      spans: [matchedSpan, omittedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });

    const updatedClaim = result.updatedClaims[0]!;
    expect(updatedClaim.factualStatus).toBe('UNVERIFIABLE');
    expect(updatedClaim.framingStatus).toBe('UNDETERMINED');
  });

  // 5. Incorrect span offsets
  it('5. Incorrect span offsets -> span verification fails, cannot produce MISLEADING_OMISSION', async () => {
    const { claim, source, matchedSpan } = createBaseFixtures();

    // Invalid offsets pointing out of bounds or to wrong text
    const badOmittedSpan: EvidenceSpan = {
      id: crypto.randomUUID(),
      sourceId: source.id,
      startOffset: 10,
      endOffset: 25,
      exactText: 'Nonexistent text that does not match offsets at 10..25',
      spanHashSha256: computeSha256('Nonexistent text that does not match offsets at 10..25'),
    };

    const framingMetadata: ComparisonFramingMetadata = {
      proposedFraming: 'MISLEADING_OMISSION',
      hasMaterialOmission: true,
      omissionExplanation: 'Incorrect offsets test.',
      sourceId: source.id,
      omittedQuotation: badOmittedSpan.exactText,
      verifiedSpanId: badOmittedSpan.id,
      verifiedSpan: badOmittedSpan,
      verificationOutcome: 'VERIFIED_MATERIAL_OMISSION',
      isVerified: true,
    };

    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: [badOmittedSpan],
      divergenceNotes: 'Comparison with bad omitted span offsets.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      framingMetadata,
      origin: 'MODEL_GENERATED',
    };

    const verifStage = new DeterministicVerificationStage();
    const result = await verifStage.executeExtendedStage({
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
      spans: [matchedSpan, badOmittedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });

    const updatedClaim = result.updatedClaims[0]!;
    expect(updatedClaim.framingStatus).not.toBe('MISLEADING_OMISSION');
  });

  // 6. Unsupported or insufficient evidence
  it('6. Unsupported or insufficient evidence -> UNVERIFIABLE and UNDETERMINED framing', async () => {
    const { claim, source, matchedSpan, omittedSpan } = createBaseFixtures();

    const framingMetadata: ComparisonFramingMetadata = {
      proposedFraming: 'MISLEADING_OMISSION',
      hasMaterialOmission: true,
      omissionExplanation: 'Omission proposed on insufficient evidence.',
      sourceId: source.id,
      omittedQuotation: omittedQuote,
      verifiedSpanId: omittedSpan.id,
      verifiedSpan: omittedSpan,
      verificationOutcome: 'VERIFIED_MATERIAL_OMISSION',
      isVerified: true,
    };

    // Stance is INSUFFICIENT
    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: [omittedSpan],
      divergenceNotes: 'Insufficient evidence comparison.',
      comparisonStatus: 'INSUFFICIENT_EVIDENCE',
      semanticStance: 'INSUFFICIENT',
      framingMetadata,
      origin: 'MODEL_GENERATED',
    };

    const verifStage = new DeterministicVerificationStage();
    const result = await verifStage.executeExtendedStage({
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
      spans: [matchedSpan, omittedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });

    const updatedClaim = result.updatedClaims[0]!;
    expect(updatedClaim.factualStatus).toBe('UNVERIFIABLE');
    expect(updatedClaim.framingStatus).toBe('UNDETERMINED');
  });

  // 7. No framing metadata
  it('7. No framing metadata -> FACTUALLY_ACCURATE with UNDETERMINED framing (not silently converted to ACCURATELY_FRAMED)', async () => {
    const { claim, source, matchedSpan } = createBaseFixtures();

    // Clean comparison with no framing metadata and no framing markers
    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: [],
      divergenceNotes: 'Confirmed facts without framing assessment.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      origin: 'MODEL_GENERATED',
    };

    const verifStage = new DeterministicVerificationStage();
    const result = await verifStage.executeExtendedStage({
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
      spans: [matchedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });

    const updatedClaim = result.updatedClaims[0]!;
    expect(updatedClaim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(updatedClaim.framingStatus).toBe('UNDETERMINED');
  });

  // 8. Contradictory factual evidence
  it('8. Contradictory factual evidence -> FACTUALLY_INACCURATE and UNDETERMINED framing (inaccurate is never misleading omission)', async () => {
    const { claim, source, matchedSpan, omittedSpan } = createBaseFixtures();

    const framingMetadata: ComparisonFramingMetadata = {
      proposedFraming: 'MISLEADING_OMISSION',
      hasMaterialOmission: true,
      omissionExplanation: 'Omission asserted on refuting source.',
      sourceId: source.id,
      omittedQuotation: omittedQuote,
      verifiedSpanId: omittedSpan.id,
      verifiedSpan: omittedSpan,
      verificationOutcome: 'VERIFIED_MATERIAL_OMISSION',
      isVerified: true,
    };

    // Stance is CONTRADICTS
    const comparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: [omittedSpan],
      divergenceNotes: 'Contradictory source evidence.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'CONTRADICTS',
      framingMetadata,
      origin: 'MODEL_GENERATED',
    };

    const verifStage = new DeterministicVerificationStage();
    const result = await verifStage.executeExtendedStage({
      claims: [claim],
      sources: [source],
      comparisons: [comparison],
      spans: [matchedSpan, omittedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });

    const updatedClaim = result.updatedClaims[0]!;
    expect(updatedClaim.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(updatedClaim.framingStatus).toBe('UNDETERMINED');
  });

  // 9. Factual verdict invariance
  it('9. Factual verdict invariance -> framing metadata variations never alter the factual status', async () => {
    const { claim, source, matchedSpan, omittedSpan } = createBaseFixtures();

    const makeComparison = (framingMeta?: ComparisonFramingMetadata): ClaimSourceComparison => ({
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: framingMeta?.hasMaterialOmission ? [omittedSpan] : [],
      divergenceNotes: 'Supporting comparison.',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      framingMetadata: framingMeta,
      origin: 'MODEL_GENERATED',
    });

    const verifStage = new DeterministicVerificationStage();

    // Variant A: Accurately framed
    const compA = makeComparison({
      proposedFraming: 'ACCURATELY_FRAMED',
      hasMaterialOmission: false,
      sourceId: source.id,
      verificationOutcome: 'ACCURATELY_FRAMED',
      isVerified: false,
    });
    const resA = await verifStage.executeExtendedStage({
      claims: [{ ...claim }],
      sources: [source],
      comparisons: [compA],
      spans: [matchedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });
    expect(resA.updatedClaims[0]?.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(resA.updatedClaims[0]?.framingStatus).toBe('ACCURATELY_FRAMED');

    // Variant B: Misleading omission
    const compB = makeComparison({
      proposedFraming: 'MISLEADING_OMISSION',
      hasMaterialOmission: true,
      omissionExplanation: 'Omission note',
      sourceId: source.id,
      omittedQuotation: omittedQuote,
      verifiedSpanId: omittedSpan.id,
      verifiedSpan: omittedSpan,
      verificationOutcome: 'VERIFIED_MATERIAL_OMISSION',
      isVerified: true,
    });
    const resB = await verifStage.executeExtendedStage({
      claims: [{ ...claim }],
      sources: [source],
      comparisons: [compB],
      spans: [matchedSpan, omittedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });
    expect(resB.updatedClaims[0]?.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(resB.updatedClaims[0]?.framingStatus).toBe('MISLEADING_OMISSION');

    // Variant C: No framing metadata
    const compC = makeComparison(undefined);
    const resC = await verifStage.executeExtendedStage({
      claims: [{ ...claim }],
      sources: [source],
      comparisons: [compC],
      spans: [matchedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });
    expect(resC.updatedClaims[0]?.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(resC.updatedClaims[0]?.framingStatus).toBe('UNDETERMINED');
  });

  // 10. Backward compatibility for existing persisted data
  it('10. Backward compatibility -> parses legacy markers in divergenceNotes seamlessly', async () => {
    const { claim, source, matchedSpan, omittedSpan } = createBaseFixtures();

    const legacyComparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: [omittedSpan],
      divergenceNotes:
        'Supporting evidence [FRAMING:MISLEADING_OMISSION] [MATERIAL_OMISSION: Titanic lifeboats carried only 1178 people.]',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      // No framingMetadata field!
      origin: 'MODEL_GENERATED',
    };

    // Verify extractFramingMetadata
    const extracted = extractFramingMetadata(legacyComparison);
    expect(extracted).toBeDefined();
    expect(extracted?.hasMaterialOmission).toBe(true);
    expect(extracted?.proposedFraming).toBe('MISLEADING_OMISSION');
    expect(extracted?.omissionExplanation).toBe('Titanic lifeboats carried only 1178 people.');
    expect(extracted?.isVerified).toBe(true);

    // Verify deterministic verification recognizes legacy omission
    const verifStage = new DeterministicVerificationStage();
    const result = await verifStage.executeExtendedStage({
      claims: [claim],
      sources: [source],
      comparisons: [legacyComparison],
      spans: [matchedSpan, omittedSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });

    const updatedClaim = result.updatedClaims[0]!;
    expect(updatedClaim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(updatedClaim.framingStatus).toBe('MISLEADING_OMISSION');
  });

  // 11. Tamper Resistance
  it('11. Tamper resistance -> forged isVerified:true on non-matching or invalid span CANNOT produce MISLEADING_OMISSION', async () => {
    const { claim, source, matchedSpan } = createBaseFixtures();

    // Attacker crafts a forged span with fake text and fake hash
    const fakeSpan: EvidenceSpan = {
      id: crypto.randomUUID(),
      sourceId: source.id,
      startOffset: 0,
      endOffset: 50,
      exactText: 'This text definitely does not exist in the snapshot!',
      spanHashSha256: computeSha256('This text definitely does not exist in the snapshot!'),
    };

    const forgedMetadata: ComparisonFramingMetadata = {
      proposedFraming: 'MISLEADING_OMISSION',
      hasMaterialOmission: true,
      omissionExplanation: 'Forged omission payload',
      sourceId: source.id,
      omittedQuotation: fakeSpan.exactText,
      verifiedSpanId: fakeSpan.id,
      verifiedSpan: fakeSpan,
      verificationOutcome: 'VERIFIED_MATERIAL_OMISSION', // Tampered!
      isVerified: true, // Tampered!
    };

    const maliciousComparison: ClaimSourceComparison = {
      id: crypto.randomUUID(),
      claimId: claim.id,
      sourceId: source.id,
      matchedSpans: [matchedSpan],
      omittedOriginalSpans: [fakeSpan],
      divergenceNotes: 'Malicious comparison [FRAMING:MISLEADING_OMISSION]',
      comparisonStatus: 'VERIFIED',
      semanticStance: 'SUPPORTS',
      framingMetadata: forgedMetadata,
      origin: 'MODEL_GENERATED',
    };

    const verifStage = new DeterministicVerificationStage();
    const result = await verifStage.executeExtendedStage({
      claims: [claim],
      sources: [source],
      comparisons: [maliciousComparison],
      spans: [matchedSpan, fakeSpan],
      snapshotsBySourceId: { [source.id]: sourceText },
    });

    const updatedClaim = result.updatedClaims[0]!;
    // Must NOT be MISLEADING_OMISSION because the span verification failed!
    expect(updatedClaim.framingStatus).not.toBe('MISLEADING_OMISSION');
  });

  // 12. Full Pipeline Integration
  it('12. Full pipeline integration -> produces typed framingMetadata and verified context gap', async () => {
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
            queries: ['Titanic lifeboats Board of Trade'],
          };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: matchedQuote,
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: true,
            materialOmissionExplanation: 'Omitted total capacity of 1,178 people.',
            framingCategory: 'MISLEADING_OMISSION',
            omittedContext: omittedQuote,
            divergenceNotes:
              'Source directly confirms lifeboat count while providing material deficiency context.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'Titanic Record', url: officialSourceUrl, snippet: matchedQuote },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [officialSourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);

    expect(result.report.claims).toHaveLength(1);
    const claim = result.report.claims[0]!;
    expect(claim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(claim.framingStatus).toBe('MISLEADING_OMISSION');

    // Verify context gaps
    expect(result.report.contextGaps).toHaveLength(1);
    const gap = result.report.contextGaps[0]!;
    expect(gap.gapDescription).toBe('Omitted total capacity of 1,178 people.');
  });
});
