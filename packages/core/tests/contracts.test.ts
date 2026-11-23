import { describe, expect, it } from 'vitest';
import {
  ClaimExtractionInputSchema,
  ClaimExtractionOutputSchema,
  ClaimRelationshipAnalysisInputSchema,
  ClaimRelationshipAnalysisOutputSchema,
  ClaimSourceComparisonInputSchema,
  ClaimSourceComparisonOutputSchema,
  DeterministicVerificationInputSchema,
  DeterministicVerificationOutputSchema,
  EvidenceCollectionInputSchema,
  EvidenceCollectionOutputSchema,
  InputIngestionInputSchema,
  InputIngestionOutputSchema,
  MissingContextDetectionInputSchema,
  MissingContextDetectionOutputSchema,
  ReportReconstructionInputSchema,
  ReportReconstructionOutputSchema,
  SourceDiscoveryInputSchema,
  SourceDiscoveryOutputSchema,
  SourceQualityAnalysisInputSchema,
  SourceQualityAnalysisOutputSchema,
} from '../src/index';

describe('10-Stage Pipeline Input and Output Contracts', () => {
  const sampleDocId = '11111111-1111-4111-8111-111111111111';
  const sampleClaimId1 = '22222222-2222-4222-8222-222222222222';
  const sampleClaimId2 = '33333333-3333-4333-8333-333333333333';
  const sampleSourceId = '44444444-4444-4444-8444-444444444444';
  const sampleSpanId = '55555555-5555-4555-8555-555555555555';
  const sampleGapId = '66666666-6666-4666-8666-666666666666';
  const sampleVerifId = '77777777-7777-4777-8777-777777777777';
  const sampleCitationId = '88888888-8888-4888-8888-888888888888';
  const sampleInputId = '99999999-9999-4999-8999-999999999999';

  it('Stage 1: Input Ingestion Contract validates input ingestion and output document', () => {
    const inputPayload = {
      input: {
        id: sampleInputId,
        type: 'text',
        rawContent: 'Economic figures circulating on social media claim jobs declined by 10%.',
        receivedAt: new Date().toISOString(),
      },
    };
    const validatedInput = InputIngestionInputSchema.parse(inputPayload);
    expect(validatedInput.input.type).toBe('text');

    const outputPayload = {
      document: {
        id: sampleDocId,
        inputId: sampleInputId,
        mimeType: 'text/plain',
        rawContent: inputPayload.input.rawContent,
        contentHashSha256: 'a'.repeat(64),
        origin: 'USER_INPUT',
        ingestedAt: new Date().toISOString(),
      },
    };
    const validatedOutput = InputIngestionOutputSchema.parse(outputPayload);
    expect(validatedOutput.document.id).toBe(sampleDocId);
  });

  it('Stage 2: Claim Extraction Contract validates document ID and extracted claims', () => {
    const stageInput = {
      documentId: sampleDocId,
      rawContent: 'Economic figures claim jobs declined by 10%.',
    };
    expect(ClaimExtractionInputSchema.parse(stageInput).documentId).toBe(sampleDocId);

    const stageOutput = {
      documentId: sampleDocId,
      claims: [
        {
          id: sampleClaimId1,
          documentId: sampleDocId,
          claimText: 'Jobs declined by 10%.',
          factualStatus: 'PARTIALLY_ACCURATE',
          framingStatus: 'MISLEADING_OMISSION',
          confidence: {
            auditRationale: 'Extracted from primary circulating paragraph.',
          },
        },
      ],
    };
    const validated = ClaimExtractionOutputSchema.parse(stageOutput);
    expect(validated.claims).toHaveLength(1);
    expect(validated.claims[0]?.claimText).toBe('Jobs declined by 10%.');
  });

  it('Stage 3: Claim Relationship Analysis Contract validates claims and resulting edges', () => {
    const stageInput = {
      documentId: sampleDocId,
      claims: [
        {
          id: sampleClaimId1,
          documentId: sampleDocId,
          claimText: 'Jobs declined by 10%.',
          confidence: { auditRationale: 'Primary claim' },
        },
        {
          id: sampleClaimId2,
          documentId: sampleDocId,
          claimText: 'Decline was confined to temporary seasonal workers in July.',
          confidence: { auditRationale: 'Qualifying claim' },
        },
      ],
    };
    expect(ClaimRelationshipAnalysisInputSchema.parse(stageInput).claims).toHaveLength(2);

    const stageOutput = {
      documentId: sampleDocId,
      relationships: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          sourceClaimId: sampleClaimId2,
          targetClaimId: sampleClaimId1,
          type: 'QUALIFIES',
          rationale: 'Claim 2 restricts the population of Claim 1 to seasonal workers.',
        },
      ],
    };
    const validated = ClaimRelationshipAnalysisOutputSchema.parse(stageOutput);
    expect(validated.relationships[0]?.type).toBe('QUALIFIES');
  });

  it('Stage 4: Source Discovery Contract validates candidate discovery outputs', () => {
    const stageInput = {
      claimIds: [sampleClaimId1],
      claims: [
        {
          id: sampleClaimId1,
          documentId: sampleDocId,
          claimText: 'Jobs declined by 10%.',
          confidence: { auditRationale: 'Target claim' },
        },
      ],
      maxCandidatesPerClaim: 3,
    };
    expect(SourceDiscoveryInputSchema.parse(stageInput).maxCandidatesPerClaim).toBe(3);

    const stageOutput = {
      candidates: [
        {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          claimId: sampleClaimId1,
          queryUsed: 'BLS monthly employment statistics July decline',
          candidateUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          searchEngineRank: 1,
          snippet: 'Total nonfarm payroll employment changed little in July (+114,000)...',
          discoveredAt: new Date().toISOString(),
        },
      ],
    };
    const validated = SourceDiscoveryOutputSchema.parse(stageOutput);
    expect(validated.candidates[0]?.searchEngineRank).toBe(1);
  });

  it('Stage 5: Evidence Collection Contract validates URL input and evidence snapshot output', () => {
    const stageInput = {
      candidateUrls: ['https://www.bls.gov/news.release/empsit.nr0.htm'],
      timeoutMs: 10000,
    };
    expect(EvidenceCollectionInputSchema.parse(stageInput).candidateUrls).toHaveLength(1);

    const stageOutput = {
      sources: [
        {
          id: sampleSourceId,
          url: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          title: 'Employment Situation Summary',
          publishedAt: '2024-08-02T12:30:00Z',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ],
      errors: [],
    };
    const validated = EvidenceCollectionOutputSchema.parse(stageOutput);
    expect(validated.sources[0]?.trustTier).toBe('PRIMARY_OFFICIAL');
  });

  it('Stage 6: Source Quality & Lineage Analysis Contract validates lineage and authority', () => {
    const stageInput = {
      sources: [
        {
          id: sampleSourceId,
          url: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          title: 'Employment Situation Summary',
          publishedAt: '2024-08-02T12:30:00Z',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ],
    };
    expect(SourceQualityAnalysisInputSchema.parse(stageInput).sources).toHaveLength(1);

    const stageOutput = {
      lineageRecords: [
        {
          sourceId: sampleSourceId,
          originalPublisher: 'Bureau of Labor Statistics',
          syndicationChain: [],
          isCircularReporting: false,
          corroborationStatus: 'INDEPENDENT_PRIMARY',
          independenceAnalysisRationale: 'Primary statistical agency source.',
        },
      ],
      qualityClassifications: [
        {
          sourceId: sampleSourceId,
          trustTier: 'PRIMARY_OFFICIAL',
          domainVerification: 'OFFICIAL_DOMAIN',
          hasEditorialProcess: true,
          classificationRationale: 'Official federal statistical agency domain.',
        },
      ],
    };
    const validated = SourceQualityAnalysisOutputSchema.parse(stageOutput);
    expect(validated.lineageRecords[0]?.corroborationStatus).toBe('INDEPENDENT_PRIMARY');
  });

  it('Stage 7: Claim-Source Comparison Contract validates cross-examination outputs', () => {
    const stageInput = {
      claims: [
        {
          id: sampleClaimId1,
          documentId: sampleDocId,
          claimText: 'Jobs declined by 10%.',
        },
      ],
      sources: [
        {
          id: sampleSourceId,
          url: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          title: 'Employment Situation Summary',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
        },
      ],
    };
    expect(ClaimSourceComparisonInputSchema.parse(stageInput).claims).toHaveLength(1);

    const stageOutput = {
      comparisons: [
        {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          claimId: sampleClaimId1,
          sourceId: sampleSourceId,
          matchedSpans: [],
          omittedOriginalSpans: [
            {
              id: sampleSpanId,
              sourceId: sampleSourceId,
              exactText: 'total employment rose by 114,000 across all nonfarm sectors',
              startOffset: 120,
              endOffset: 179,
              spanHashSha256: 'c'.repeat(64),
            },
          ],
          divergenceNotes:
            'Circulating claim asserts 10% drop but official source reports +114,000.',
        },
      ],
    };
    const validated = ClaimSourceComparisonOutputSchema.parse(stageOutput);
    expect(validated.comparisons[0]?.omittedOriginalSpans).toHaveLength(1);
  });

  it('Stage 8: Missing Context Detection Contract validates context-gap outputs', () => {
    const stageInput = {
      claims: [
        {
          id: sampleClaimId1,
          documentId: sampleDocId,
          claimText: 'Jobs declined by 10%.',
        },
      ],
      comparisons: [
        {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          claimId: sampleClaimId1,
          sourceId: sampleSourceId,
          matchedSpans: [],
          omittedOriginalSpans: [],
          divergenceNotes: 'Divergence noted',
        },
      ],
      sources: [
        {
          id: sampleSourceId,
          url: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          title: 'Employment Situation Summary',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
        },
      ],
    };
    expect(MissingContextDetectionInputSchema.parse(stageInput).comparisons).toHaveLength(1);

    const stageOutput = {
      contextGaps: [
        {
          id: sampleGapId,
          claimId: sampleClaimId1,
          category: 'CHANGED_DENOMINATORS',
          gapDescription: 'Substituted youth seasonal jobs for total national employment.',
          presentedContext: 'Jobs declined by 10%.',
          originalSourceContext:
            'Total national employment rose +114,000; seasonal youth jobs dipped.',
          originalEvidenceSpanId: sampleSpanId,
          severity: 'CRITICAL',
          confidence: {
            auditRationale: 'Identified through statistical denominator shift.',
          },
        },
      ],
    };
    const validated = MissingContextDetectionOutputSchema.parse(stageOutput);
    expect(validated.contextGaps[0]?.category).toBe('CHANGED_DENOMINATORS');
  });

  it('Stage 9: Deterministic Verification Contract validates exact verification & citations', () => {
    const stageInput = {
      spans: [
        {
          id: sampleSpanId,
          sourceId: sampleSourceId,
          exactText: 'total employment rose by 114,000 across all nonfarm sectors',
          startOffset: 120,
          endOffset: 179,
          spanHashSha256: 'c'.repeat(64),
        },
      ],
      snapshotsBySourceId: {
        [sampleSourceId]: 'total employment rose by 114,000 across all nonfarm sectors',
      },
    };
    expect(DeterministicVerificationInputSchema.parse(stageInput).spans).toHaveLength(1);

    const stageOutput = {
      verifications: [
        {
          id: sampleVerifId,
          spanId: sampleSpanId,
          sourceId: sampleSourceId,
          snapshotHashSha256: 'b'.repeat(64),
          status: 'EXACT_MATCH_VERIFIED',
          matchType: 'EXACT',
          calculatedHashSha256: 'c'.repeat(64),
          expectedHashSha256: 'c'.repeat(64),
          verifiedAt: new Date().toISOString(),
          auditLog: 'Span offsets [120, 179] and SHA-256 match snapshot.',
        },
      ],
      citations: [
        {
          id: sampleCitationId,
          claimId: sampleClaimId1,
          evidenceSpanId: sampleSpanId,
          sourceId: sampleSourceId,
          verificationStatus: 'EXACT_MATCH_VERIFIED',
          verificationRecordId: sampleVerifId,
        },
      ],
    };
    const validated = DeterministicVerificationOutputSchema.parse(stageOutput);
    expect(validated.verifications[0]?.status).toBe('EXACT_MATCH_VERIFIED');
    expect(validated.citations[0]?.verificationRecordId).toBe(sampleVerifId);
  });

  it('Stage 10: Report Reconstruction Contract validates complete investigation report', () => {
    const stageInput = {
      inputId: sampleInputId,
      documentId: sampleDocId,
      claims: [
        {
          id: sampleClaimId1,
          documentId: sampleDocId,
          claimText: 'Jobs declined by 10%.',
          factualStatus: 'FACTUALLY_INACCURATE',
          framingStatus: 'DISTORTED_DENOMINATOR',
          confidence: { auditRationale: 'Comprehensive audit' },
        },
      ],
      relationships: [],
      sources: [
        {
          id: sampleSourceId,
          url: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          title: 'Employment Situation Summary',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
        },
      ],
      evidenceSpans: [
        {
          id: sampleSpanId,
          sourceId: sampleSourceId,
          exactText: 'total employment rose by 114,000 across all nonfarm sectors',
          startOffset: 120,
          endOffset: 179,
          spanHashSha256: 'c'.repeat(64),
        },
      ],
      contextGaps: [
        {
          id: sampleGapId,
          claimId: sampleClaimId1,
          category: 'CHANGED_DENOMINATORS',
          gapDescription: 'Substituted youth seasonal jobs for total national employment.',
          originalEvidenceSpanId: sampleSpanId,
          severity: 'CRITICAL',
        },
      ],
      verifications: [
        {
          id: sampleVerifId,
          spanId: sampleSpanId,
          sourceId: sampleSourceId,
          snapshotHashSha256: 'b'.repeat(64),
          status: 'EXACT_MATCH_VERIFIED',
          matchType: 'EXACT',
          calculatedHashSha256: 'c'.repeat(64),
          expectedHashSha256: 'c'.repeat(64),
          verifiedAt: new Date().toISOString(),
          auditLog: 'Verified',
        },
      ],
      citations: [
        {
          id: sampleCitationId,
          claimId: sampleClaimId1,
          evidenceSpanId: sampleSpanId,
          sourceId: sampleSourceId,
          verificationStatus: 'EXACT_MATCH_VERIFIED',
          verificationRecordId: sampleVerifId,
        },
      ],
      hasSufficientEvidence: true,
      uncertaintyNotes: 'No significant uncertainty remaining on official jobs figures.',
    };

    expect(ReportReconstructionInputSchema.parse(stageInput).hasSufficientEvidence).toBe(true);

    const stageOutput = {
      report: {
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        inputId: sampleInputId,
        documentId: sampleDocId,
        generatedAt: new Date().toISOString(),
        executiveSummary:
          'Investigation demonstrates circulating claim altered statistical denominator.',
        claims: stageInput.claims,
        relationships: stageInput.relationships,
        sources: stageInput.sources,
        evidenceSpans: stageInput.evidenceSpans,
        contextGaps: stageInput.contextGaps,
        verifications: stageInput.verifications,
        citations: stageInput.citations,
        hasSufficientEvidence: true,
        uncertaintyNotes: stageInput.uncertaintyNotes,
      },
    };

    const validated = ReportReconstructionOutputSchema.parse(stageOutput);
    expect(validated.report.hasSufficientEvidence).toBe(true);
    expect(validated.report.citations).toHaveLength(1);
  });
});
