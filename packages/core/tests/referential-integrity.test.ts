import { describe, expect, it } from 'vitest';
import type { InvestigationState } from '../src/index';
import { validateInvestigationReferentialIntegrity } from '../src/index';

describe('Cross-Record Referential Integrity Validator', () => {
  const docId = '11111111-1111-4111-8111-111111111111';
  const claimId1 = '22222222-2222-4222-8222-222222222222';
  const claimId2 = '33333333-3333-4333-8333-333333333333';
  const sourceId = '44444444-4444-4444-8444-444444444444';
  const spanId = '55555555-5555-4555-8555-555555555555';
  const gapId = '66666666-6666-4666-8666-666666666666';
  const verifId = '77777777-7777-4777-8777-777777777777';
  const citationId = '88888888-8888-4888-8888-888888888888';
  const eventId = '99999999-9999-4999-8999-999999999999';

  function createValidState(): InvestigationState {
    return {
      documents: [
        {
          id: docId,
          inputId: '00000000-0000-4000-8000-000000000000',
          mimeType: 'text/plain',
          rawContent: 'Sample document text.',
          contentHashSha256: 'a'.repeat(64),
          origin: 'USER_INPUT',
          ingestedAt: new Date().toISOString(),
        },
      ],
      claims: [
        {
          id: claimId1,
          documentId: docId,
          claimText: 'Gas prices rose 100%.',
          confidence: { auditRationale: 'Extracted' },
        },
        {
          id: claimId2,
          documentId: docId,
          claimText: 'Pandemic trough was April 2020.',
          confidence: { auditRationale: 'Extracted' },
        },
      ],
      relationships: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          sourceClaimId: claimId2,
          targetClaimId: claimId1,
          type: 'QUALIFIES',
          rationale: 'Establishes the pandemic baseline.',
        },
      ],
      sources: [
        {
          id: sourceId,
          url: 'https://eia.gov/petroleum/gas-prices',
          title: 'EIA Weekly Petroleum Status Report',
          publishedAt: '2022-06-15T12:00:00Z',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
          lineage: {
            sourceId,
            originalPublisher: 'U.S. Energy Information Administration',
            corroborationStatus: 'INDEPENDENT_PRIMARY',
            independenceAnalysisRationale: 'Official government energy statistics bureau.',
            isCircularReporting: false,
            syndicationChain: [],
          },
        },
      ],
      evidenceSpans: [
        {
          id: spanId,
          sourceId,
          exactText: 'gasoline prices reached $5.00/gal following pandemic low of $1.87/gal',
          startOffset: 100,
          endOffset: 169,
          spanHashSha256: 'c'.repeat(64),
        },
      ],
      contextGaps: [
        {
          id: gapId,
          claimId: claimId1,
          category: 'OMITTED_TIME_PERIODS',
          gapDescription: 'Omitted historical pandemic context and global crude price cycle.',
          originalEvidenceSpanId: spanId,
          severity: 'HIGH',
        },
      ],
      verifications: [
        {
          id: verifId,
          spanId,
          status: 'EXACT_MATCH_VERIFIED',
          expectedHashSha256: 'c'.repeat(64),
          verifiedAt: new Date().toISOString(),
          auditLog: 'Exact match verified.',
        },
      ],
      citations: [
        {
          id: citationId,
          claimId: claimId1,
          evidenceSpanId: spanId,
          sourceId,
          verificationStatus: 'EXACT_MATCH_VERIFIED',
          verificationRecordId: verifId,
        },
      ],
      timelineEvents: [
        {
          id: eventId,
          eventDate: '2020-04-20',
          eventDescription: 'Oil prices collapse during pandemic lockdown.',
          relatedClaimIds: [claimId2],
          evidenceSpanIds: [spanId],
          chronologicalOrderIndex: 0,
        },
      ],
    };
  }

  it('validates a complete, referentially sound investigation state', () => {
    const state = createValidState();
    const result = validateInvestigationReferentialIntegrity(state);

    expect(result.isValid).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it('detects duplicate entity IDs across different models', () => {
    const state = createValidState();
    // Force claimId1 to collide with sourceId
    if (state.claims?.[0]) {
      state.claims[0].id = sourceId;
    }

    const result = validateInvestigationReferentialIntegrity(state);
    expect(result.isValid).toBe(false);
    expect(result.violations.some((v) => v.code === 'DUPLICATE_ENTITY_ID')).toBe(true);
  });

  it('detects broken claim -> document reference', () => {
    const state = createValidState();
    if (state.claims?.[0]) {
      state.claims[0].documentId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    }

    const result = validateInvestigationReferentialIntegrity(state);
    expect(result.isValid).toBe(false);
    expect(result.violations.some((v) => v.code === 'BROKEN_DOCUMENT_REFERENCE')).toBe(true);
  });

  it('detects self-referencing and broken claim relationships', () => {
    const state = createValidState();
    state.relationships = [
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        sourceClaimId: claimId1,
        targetClaimId: claimId1, // Self reference!
        type: 'CONTRADICTS',
        rationale: 'Self contradiction',
      },
      {
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        sourceClaimId: claimId1,
        targetClaimId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', // Non-existent target
        type: 'SUPPORTS',
        rationale: 'Supports phantom claim',
      },
    ];

    const result = validateInvestigationReferentialIntegrity(state);
    expect(result.isValid).toBe(false);
    expect(result.violations.some((v) => v.code === 'SELF_REFERENCING_RELATIONSHIP')).toBe(true);
    expect(result.violations.some((v) => v.code === 'BROKEN_TARGET_CLAIM_REFERENCE')).toBe(true);
  });

  it('detects broken evidence span references and inverted offsets', () => {
    const state = createValidState();
    state.evidenceSpans = [
      {
        id: spanId,
        sourceId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', // Missing source
        exactText: 'text',
        startOffset: 100,
        endOffset: 50, // Inverted!
        spanHashSha256: 'c'.repeat(64),
      },
    ];

    const result = validateInvestigationReferentialIntegrity(state);
    expect(result.isValid).toBe(false);
    expect(result.violations.some((v) => v.code === 'BROKEN_SOURCE_REFERENCE')).toBe(true);
    expect(result.violations.some((v) => v.code === 'INVALID_SPAN_OFFSETS')).toBe(true);
  });

  it('detects broken context gap references to missing claims or spans', () => {
    const state = createValidState();
    state.contextGaps = [
      {
        id: gapId,
        claimId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', // Missing claim
        category: 'MISSING_QUALIFIERS',
        gapDescription: 'Missing conditional clause',
        originalEvidenceSpanId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', // Missing span
        severity: 'HIGH',
      },
    ];

    const result = validateInvestigationReferentialIntegrity(state);
    expect(result.isValid).toBe(false);
    expect(result.violations.some((v) => v.code === 'BROKEN_CLAIM_REFERENCE')).toBe(true);
    expect(result.violations.some((v) => v.code === 'BROKEN_EVIDENCE_SPAN_REFERENCE')).toBe(true);
  });

  it('rejects citations claiming EXACT_MATCH_VERIFIED without a verification record', () => {
    const state = createValidState();
    state.citations = [
      {
        id: citationId,
        claimId: claimId1,
        evidenceSpanId: spanId,
        sourceId,
        verificationStatus: 'EXACT_MATCH_VERIFIED',
        verificationRecordId: undefined, // Missing verification record!
      },
    ];

    const result = validateInvestigationReferentialIntegrity(state);
    expect(result.isValid).toBe(false);
    expect(result.violations.some((v) => v.code === 'UNVERIFIED_CITATION_CLAIMING_VERIFIED')).toBe(
      true,
    );
  });

  it('detects status mismatch between citation claim and underlying verification record', () => {
    const state = createValidState();
    // Set underlying verifier status to HASH_MISMATCH
    if (state.verifications?.[0]) {
      state.verifications[0].status = 'HASH_MISMATCH';
    }

    const result = validateInvestigationReferentialIntegrity(state);
    expect(result.isValid).toBe(false);
    expect(result.violations.some((v) => v.code === 'STATUS_MISMATCH_WITH_VERIFIER')).toBe(true);
  });

  it('flags invalid independence assertions when circular reporting is present', () => {
    const state = createValidState();
    if (state.sources?.[0]?.lineage) {
      state.sources[0].lineage.corroborationStatus = 'INDEPENDENT_CORROBORATION';
      state.sources[0].lineage.isCircularReporting = true; // Incompatible with independent corroboration!
    }

    const result = validateInvestigationReferentialIntegrity(state);
    expect(result.isValid).toBe(false);
    expect(result.violations.some((v) => v.code === 'INVALID_INDEPENDENCE_ASSERTION')).toBe(true);
  });

  it('detects broken timeline event references to non-existent claims or spans', () => {
    const state = createValidState();
    state.timelineEvents = [
      {
        id: eventId,
        eventDate: '2024-01-01',
        eventDescription: 'Sample timeline event',
        relatedClaimIds: ['ffffffff-ffff-4fff-8fff-ffffffffffff'], // Non-existent claim
        evidenceSpanIds: ['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'], // Non-existent span
        chronologicalOrderIndex: 0,
      },
    ];

    const result = validateInvestigationReferentialIntegrity(state);
    expect(result.isValid).toBe(false);
    expect(result.violations.some((v) => v.code === 'BROKEN_TIMELINE_CLAIM_REFERENCE')).toBe(true);
    expect(result.violations.some((v) => v.code === 'BROKEN_TIMELINE_SPAN_REFERENCE')).toBe(true);
  });
});
