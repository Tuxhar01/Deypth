import { beforeEach, describe, expect, it } from 'vitest';
import { createRepositories, SnapshotImmutabilityError } from '../src/repositories';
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
});
