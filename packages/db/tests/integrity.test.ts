import { beforeEach, describe, expect, it } from 'vitest';
import {
  CitationVerificationMismatchError,
  createRepositories,
  InvalidVerifiedGapError,
  RecordCollisionError,
  SnapshotImmutabilityError,
} from '../src/repositories';
import { createTestDatabase, type TestDatabaseContext } from './test-utils';

describe('Database Evidence Integrity & Relational Invariants', () => {
  let dbCtx: TestDatabaseContext;
  let repos: ReturnType<typeof createRepositories>;

  const invId1 = '11111111-1111-4111-8111-111111111111';
  const invId2 = '22222222-2222-4222-8222-222222222222';
  const docId1 = '33333333-3333-4333-8333-333333333333';
  const claimId1 = '44444444-4444-4444-8444-444444444444';
  const claimId2 = '55555555-5555-4555-8555-555555555555';
  const sourceId1 = '66666666-6666-4666-8666-666666666666';
  const sourceId2 = '77777777-7777-4777-8777-777777777777';
  const spanId1 = '88888888-8888-4888-8888-888888888888';
  const verifId1 = '99999999-9999-4999-8999-999999999999';
  const citationId1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const citationId2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  beforeEach(async () => {
    dbCtx = await createTestDatabase();
    await dbCtx.runner.runMigrations();
    repos = createRepositories(dbCtx.client);

    // Seed Investigation 1
    await repos.investigations.createInvestigation({
      id: invId1,
      targetClaimOrEvent: 'Investigation 1 Target Event',
      status: 'IN_PROGRESS',
      metadata: {},
    });

    // Seed Investigation 2
    await repos.investigations.createInvestigation({
      id: invId2,
      targetClaimOrEvent: 'Investigation 2 Target Event',
      status: 'IN_PROGRESS',
      metadata: {},
    });
  });

  it('rejects foreign key violation when document references non-existent investigation', async () => {
    await expect(
      dbCtx.client.query(
        `INSERT INTO input_documents (id, investigation_id, raw_content, content_hash_sha256, source_type, created_at)
         VALUES ($1, $2, $3, $4, $5, NOW());`,
        [docId1, '00000000-0000-4000-8000-000000000000', 'Content', 'a'.repeat(64), 'USER_INPUT'],
      ),
    ).rejects.toThrow();
  });

  it('rejects cross-investigation reference when comparison pairs claim and source from different investigations', async () => {
    // Claim belongs to Investigation 1
    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId1,
          claimText: 'Claim belonging to investigation 1',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ],
      invId1,
    );

    // Source belongs to Investigation 2
    await repos.evidence.saveSource(
      {
        id: sourceId2,
        url: 'https://example.com/source-in-inv2',
        title: 'Source in Investigation 2',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'b'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      },
      invId2,
    );

    // Attempt to insert comparison in Investigation 1 referencing sourceId2 (from Investigation 2)
    // The composite foreign key (source_id, investigation_id) must reject this cross-investigation leak!
    await expect(
      dbCtx.client.query(
        `INSERT INTO claim_source_comparisons (
           id, investigation_id, claim_id, source_id, divergence_notes, comparison_status, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, NOW());`,
        [
          'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          invId1,
          claimId1,
          sourceId2, // Source from Investigation 2!
          'Attempted cross-investigation comparison',
          'VERIFIED',
        ],
      ),
    ).rejects.toThrow();
  });

  it('prohibits snapshot mutation attempts once stored and verified', async () => {
    // Seed Source in Investigation 1
    await repos.evidence.saveSource(
      {
        id: sourceId1,
        url: 'https://sec.gov/filing',
        title: 'Official SEC Filing',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'a'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      },
      invId1,
    );

    // Store initial snapshot
    await repos.evidence.saveSnapshot(
      sourceId1,
      'Original untampered snapshot text',
      'a'.repeat(64),
    );

    // Idempotent write with identical content and hash succeeds
    await expect(
      repos.evidence.saveSnapshot(sourceId1, 'Original untampered snapshot text', 'a'.repeat(64)),
    ).resolves.toBeUndefined();

    // Attempt to mutate stored snapshot with altered content or hash throws SnapshotImmutabilityError
    await expect(
      repos.evidence.saveSnapshot(
        sourceId1,
        'Tampered snapshot content with altered figures',
        'c'.repeat(64),
      ),
    ).rejects.toThrow(SnapshotImmutabilityError);
  });

  it('rejects verified citation without required verification record (database CHECK constraint)', async () => {
    // Seed claim and source in Investigation 1
    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId1,
          claimText: 'Tested claim text',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ],
      invId1,
    );

    await repos.evidence.saveSource(
      {
        id: sourceId1,
        url: 'https://sec.gov/filing',
        title: 'Official Filing',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'a'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      },
      invId1,
    );

    await repos.evidence.saveEvidenceSpans([
      {
        id: spanId1,
        sourceId: sourceId1,
        exactText: 'Tested claim span text',
        startOffset: 0,
        endOffset: 22,
        spanHashSha256: 'd'.repeat(64),
      },
    ]);

    // Insert citation with verification_status = EXACT_MATCH_VERIFIED but verification_record_id = NULL
    // Database check constraint chk_citation_verified_record_required MUST reject this!
    await expect(
      dbCtx.client.query(
        `INSERT INTO citations (
           id, investigation_id, claim_id, source_id, evidence_span_id,
           verification_record_id, verification_status, created_at
         ) VALUES ($1, $2, $3, $4, $5, NULL, 'EXACT_MATCH_VERIFIED', NOW());`,
        [citationId1, invId1, claimId1, sourceId1, spanId1],
      ),
    ).rejects.toThrow();
  });

  it('rejects reusing a single verification record across multiple citations (database UNIQUE constraint)', async () => {
    // Seed claim, source, span
    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId1,
          claimText: 'Claim 1',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
        {
          id: claimId2,
          claimText: 'Claim 2',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ],
      invId1,
    );

    await repos.evidence.saveSource(
      {
        id: sourceId1,
        url: 'https://sec.gov/filing',
        title: 'Official Filing',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'a'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      },
      invId1,
    );

    await repos.evidence.saveEvidenceSpans([
      {
        id: spanId1,
        sourceId: sourceId1,
        exactText: 'Exact span text',
        startOffset: 0,
        endOffset: 15,
        spanHashSha256: 'e'.repeat(64),
      },
    ]);

    // Save verification record
    await repos.verifications.saveVerificationRecords([
      {
        id: verifId1,
        spanId: spanId1,
        sourceId: sourceId1,
        snapshotHashSha256: 'a'.repeat(64),
        status: 'EXACT_MATCH_VERIFIED',
        matchType: 'EXACT',
        calculatedHashSha256: 'e'.repeat(64),
        expectedHashSha256: 'e'.repeat(64),
        verifiedAt: new Date().toISOString(),
        auditLog: 'Exact match verified',
      },
    ]);

    // First citation uses verifId1 -> succeeds
    await repos.verifications.saveCitations(
      [
        {
          id: citationId1,
          claimId: claimId1,
          sourceId: sourceId1,
          evidenceSpanId: spanId1,
          verificationRecordId: verifId1,
          verificationStatus: 'EXACT_MATCH_VERIFIED',
        },
      ],
      invId1,
    );

    // Attempt second citation reusing same verifId1 -> rejected by uq_citation_verif_record
    await expect(
      dbCtx.client.query(
        `INSERT INTO citations (
           id, investigation_id, claim_id, source_id, evidence_span_id,
           verification_record_id, verification_status, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 'EXACT_MATCH_VERIFIED', NOW());`,
        [citationId2, invId1, claimId2, sourceId1, spanId1, verifId1],
      ),
    ).rejects.toThrow();
  });

  it('rejects claim with populated calibrated band when calibration status is UNCALIBRATED (database CHECK constraint)', async () => {
    // Database constraint chk_claim_confidence_calibration prevents asserting calibrated bands when uncalibrated
    await expect(
      dbCtx.client.query(
        `INSERT INTO atomic_claims (
           id, investigation_id, claim_text, factual_status, framing_status,
           confidence_calibrated_band, confidence_calibration_status, created_at
         ) VALUES ($1, $2, $3, 'UNVERIFIABLE', 'UNDETERMINED', 'HIGH', 'UNCALIBRATED', NOW());`,
        [
          'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          invId1,
          'Uncalibrated assertion claiming high confidence',
        ],
      ),
    ).rejects.toThrow();
  });

  it('rejects verified context gap lacking required evidence references (database CHECK constraint)', async () => {
    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId1,
          claimText: 'Tested claim text',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ],
      invId1,
    );

    // Attempt to insert gap with is_verified = TRUE but missing presented_span_id or comparison_id
    await expect(
      dbCtx.client.query(
        `INSERT INTO missing_context_gaps (
           id, investigation_id, claim_id, category, gap_description,
           presented_context, original_source_context, severity, is_verified, created_at
         ) VALUES ($1, $2, $3, 'MISSING_QUALIFIERS', 'Description', 'Pres', 'Orig', 'HIGH', TRUE, NOW());`,
        ['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', invId1, claimId1],
      ),
    ).rejects.toThrow();
  });

  it('rejects cross-investigation claim relationships (Question 7 regression)', async () => {
    // Claim 1 in Investigation 1
    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId1,
          claimText: 'Claim 1 in Inv 1',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ],
      invId1,
    );

    // Claim 2 in Investigation 2
    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId2,
          claimText: 'Claim 2 in Inv 2',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ],
      invId2,
    );

    // Attempting to create relationship in Inv 1 where target_claim_id belongs to Inv 2 must fail!
    await expect(
      repos.documentsAndClaims.saveClaimRelationships(
        [
          {
            id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            sourceClaimId: claimId1,
            targetClaimId: claimId2,
            type: 'CONTRADICTS',
            rationale: 'Attempted cross-investigation relationship',
          },
        ],
        invId1,
      ),
    ).rejects.toThrow();
  });

  it('rejects verified citation when verification record belongs to a different span or source (Question 1 regression)', async () => {
    // Setup Claim, Source 1, Span 1, Span 2
    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId1,
          claimText: 'Claim 1',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ],
      invId1,
    );

    await repos.evidence.saveSource(
      {
        id: sourceId1,
        url: 'https://example.com/source1',
        title: 'Source 1',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'a'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      },
      invId1,
    );

    const spanId2 = '88888888-8888-4888-8888-888888888889';

    await repos.evidence.saveEvidenceSpans([
      {
        id: spanId1,
        sourceId: sourceId1,
        exactText: 'Span 1 text',
        startOffset: 0,
        endOffset: 11,
        spanHashSha256: '1'.repeat(64),
      },
      {
        id: spanId2,
        sourceId: sourceId1,
        exactText: 'Span 2 text',
        startOffset: 12,
        endOffset: 23,
        spanHashSha256: '2'.repeat(64),
      },
    ]);

    // Create verification record strictly for Span 2
    await repos.verifications.saveVerificationRecords([
      {
        id: verifId1,
        spanId: spanId2,
        sourceId: sourceId1,
        snapshotHashSha256: 'a'.repeat(64),
        status: 'EXACT_MATCH_VERIFIED',
        matchType: 'EXACT',
        calculatedHashSha256: '2'.repeat(64),
        expectedHashSha256: '2'.repeat(64),
        verifiedAt: new Date().toISOString(),
        auditLog: 'Verified Span 2',
      },
    ]);

    // Attempt to save citation for Span 1 using verification record issued for Span 2
    await expect(
      repos.verifications.saveCitations(
        [
          {
            id: citationId1,
            claimId: claimId1,
            sourceId: sourceId1,
            evidenceSpanId: spanId1, // Mismatch! Verification record is for spanId2
            verificationRecordId: verifId1,
            verificationStatus: 'EXACT_MATCH_VERIFIED',
          },
        ],
        invId1,
      ),
    ).rejects.toThrow(CitationVerificationMismatchError);
  });

  it('rejects verified context gap when comparison belongs to a different claim (Question 2 regression)', async () => {
    // Setup Claim 1 and Claim 2 in Inv 1
    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId1,
          claimText: 'Claim 1',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
        {
          id: claimId2,
          claimText: 'Claim 2',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ],
      invId1,
    );

    await repos.evidence.saveSource(
      {
        id: sourceId1,
        url: 'https://example.com/source1',
        title: 'Source 1',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'a'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      },
      invId1,
    );

    const spanIdPres = '88888888-8888-4888-8888-888888888881';
    const spanIdOrig = '88888888-8888-4888-8888-888888888882';

    await repos.evidence.saveEvidenceSpans([
      {
        id: spanIdPres,
        sourceId: sourceId1,
        exactText: 'Pres',
        startOffset: 0,
        endOffset: 4,
        spanHashSha256: '3'.repeat(64),
      },
      {
        id: spanIdOrig,
        sourceId: sourceId1,
        exactText: 'Orig',
        startOffset: 5,
        endOffset: 9,
        spanHashSha256: '4'.repeat(64),
      },
    ]);

    // Comparison is created for Claim 2
    const compIdForClaim2 = '99999999-9999-4999-8999-999999999992';
    await repos.comparisonsAndGaps.saveComparisons(
      [
        {
          id: compIdForClaim2,
          claimId: claimId2, // Belongs to claim 2!
          sourceId: sourceId1,
          divergenceNotes: 'Comparison for claim 2',
          comparisonStatus: 'VERIFIED',
          matchedSpans: [],
          omittedOriginalSpans: [],
        },
      ],
      invId1,
    );

    // Save verification records for spans
    await repos.verifications.saveVerificationRecords([
      {
        id: 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa',
        spanId: spanIdPres,
        sourceId: sourceId1,
        snapshotHashSha256: 'a'.repeat(64),
        status: 'EXACT_MATCH_VERIFIED',
        matchType: 'EXACT',
        calculatedHashSha256: '3'.repeat(64),
        expectedHashSha256: '3'.repeat(64),
        verifiedAt: new Date().toISOString(),
        auditLog: 'Pres verified',
      },
      {
        id: 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb',
        spanId: spanIdOrig,
        sourceId: sourceId1,
        snapshotHashSha256: 'a'.repeat(64),
        status: 'EXACT_MATCH_VERIFIED',
        matchType: 'EXACT',
        calculatedHashSha256: '4'.repeat(64),
        expectedHashSha256: '4'.repeat(64),
        verifiedAt: new Date().toISOString(),
        auditLog: 'Orig verified',
      },
    ]);

    // Context gap for Claim 1 attempting to link compIdForClaim2 must fail!
    await expect(
      repos.comparisonsAndGaps.saveContextGaps(
        [
          {
            id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            claimId: claimId1, // Gap is for Claim 1
            comparisonId: compIdForClaim2, // Comparison belongs to Claim 2!
            category: 'MISSING_QUALIFIERS',
            gapDescription: 'Mismatched claim comparison gap',
            presentedContext: 'Pres',
            originalSourceContext: 'Orig',
            presentedSpanRef: spanIdPres,
            originalEvidenceSpanId: spanIdOrig,
            severity: 'HIGH',
            isVerified: true,
          },
        ],
        invId1,
      ),
    ).rejects.toThrow(InvalidVerifiedGapError);
  });

  it('rejects verified context gap when evidence spans lack successful verification records (Question 2 regression)', async () => {
    // Setup Claim 1, Source 1, Comparison for Claim 1
    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId1,
          claimText: 'Claim 1',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ],
      invId1,
    );

    await repos.evidence.saveSource(
      {
        id: sourceId1,
        url: 'https://example.com/source1',
        title: 'Source 1',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'a'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      },
      invId1,
    );

    const spanIdPres = '88888888-8888-4888-8888-888888888883';
    const spanIdOrig = '88888888-8888-4888-8888-888888888884';

    await repos.evidence.saveEvidenceSpans([
      {
        id: spanIdPres,
        sourceId: sourceId1,
        exactText: 'Pres',
        startOffset: 0,
        endOffset: 4,
        spanHashSha256: '5'.repeat(64),
      },
      {
        id: spanIdOrig,
        sourceId: sourceId1,
        exactText: 'Orig',
        startOffset: 5,
        endOffset: 9,
        spanHashSha256: '6'.repeat(64),
      },
    ]);

    const compId = '99999999-9999-4999-8999-999999999993';
    await repos.comparisonsAndGaps.saveComparisons(
      [
        {
          id: compId,
          claimId: claimId1,
          sourceId: sourceId1,
          divergenceNotes: 'Comparison for claim 1',
          comparisonStatus: 'VERIFIED',
          matchedSpans: [],
          omittedOriginalSpans: [],
        },
      ],
      invId1,
    );

    // Spans have NO verification records!
    await expect(
      repos.comparisonsAndGaps.saveContextGaps(
        [
          {
            id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            claimId: claimId1,
            comparisonId: compId,
            category: 'MISSING_QUALIFIERS',
            gapDescription: 'Gap with unverified spans',
            presentedContext: 'Pres',
            originalSourceContext: 'Orig',
            presentedSpanRef: spanIdPres,
            originalEvidenceSpanId: spanIdOrig,
            severity: 'HIGH',
            isVerified: true, // Marked verified without verified spans!
          },
        ],
        invId1,
      ),
    ).rejects.toThrow(InvalidVerifiedGapError);
  });

  it('rejects silent overwrite when re-saving existing document with different content (Question 6 regression)', async () => {
    const docId = '33333333-3333-4333-8333-333333333334';
    await repos.documentsAndClaims.saveDocument(
      {
        id: docId,
        inputId: '12345678-1234-4234-8234-123456789012',
        mimeType: 'text/plain',
        rawContent: 'Original document content',
        contentHashSha256: 'a'.repeat(64),
        origin: 'USER_INPUT',
        ingestedAt: new Date().toISOString(),
      },
      invId1,
    );

    // Idempotent retry with identical content succeeds
    await expect(
      repos.documentsAndClaims.saveDocument(
        {
          id: docId,
          inputId: '12345678-1234-4234-8234-123456789012',
          mimeType: 'text/plain',
          rawContent: 'Original document content',
          contentHashSha256: 'a'.repeat(64),
          origin: 'USER_INPUT',
          ingestedAt: new Date().toISOString(),
        },
        invId1,
      ),
    ).resolves.toBeUndefined();

    // Attempting to overwrite docId with different content must be rejected
    await expect(
      repos.documentsAndClaims.saveDocument(
        {
          id: docId,
          inputId: '12345678-1234-4234-8234-123456789012',
          mimeType: 'text/plain',
          rawContent: 'Altered document content',
          contentHashSha256: 'b'.repeat(64),
          origin: 'USER_INPUT',
          ingestedAt: new Date().toISOString(),
        },
        invId1,
      ),
    ).rejects.toThrow(RecordCollisionError);
  });

  it('rejects silent overwrite when re-saving existing claim with different claim text (Question 6 regression)', async () => {
    const claimId = '44444444-4444-4444-8444-444444444445';
    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId,
          claimText: 'Original claim text',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ],
      invId1,
    );

    // Attempt to mutate claim text using the same claimId must be rejected
    await expect(
      repos.documentsAndClaims.saveClaims(
        [
          {
            id: claimId,
            claimText: 'Completely altered claim proposition text',
            factualStatus: 'UNVERIFIABLE',
            framingStatus: 'UNDETERMINED',
          },
        ],
        invId1,
      ),
    ).rejects.toThrow(RecordCollisionError);
  });

  it('rejects silent overwrite when re-saving existing evidence span with different text (Question 6 regression)', async () => {
    await repos.evidence.saveSource(
      {
        id: sourceId1,
        url: 'https://example.com/source1',
        title: 'Source 1',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'a'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      },
      invId1,
    );

    const spanId = '88888888-8888-4888-8888-888888888885';
    await repos.evidence.saveEvidenceSpans([
      {
        id: spanId,
        sourceId: sourceId1,
        exactText: 'Original span text',
        startOffset: 0,
        endOffset: 18,
        spanHashSha256: '7'.repeat(64),
      },
    ]);

    // Attempt to alter span text using same spanId must be rejected
    await expect(
      repos.evidence.saveEvidenceSpans([
        {
          id: spanId,
          sourceId: sourceId1,
          exactText: 'Altered span text',
          startOffset: 0,
          endOffset: 17,
          spanHashSha256: '8'.repeat(64),
        },
      ]),
    ).rejects.toThrow(RecordCollisionError);
  });
});
