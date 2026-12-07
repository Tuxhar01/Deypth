import { describe, expect, it } from 'vitest';
import type { ClaimSourceComparison, StatementFramingAssessment } from '@ghostwriter/core';
import { createTestDatabase } from './test-utils';
import { PgComparisonGapRepository } from '../src/repositories/pg-verification-repo';
import { PgInvestigationRepository } from '../src/repositories/pg-investigation-repo';

describe('Database Migration Engine', () => {
  it('applies migrations in sequence from an empty database (001 through 011)', async () => {
    const { client, runner, cleanup } = await createTestDatabase();
    try {
      // 1. Initial run on empty database
      const result1 = await runner.runMigrations();
      expect(result1.applied.length).toBe(11);
      expect(result1.applied[0]).toContain('initial_schema');
      expect(result1.applied[1]).toContain('framing_metadata');
      expect(result1.applied[2]).toContain('statement_framing');
      expect(result1.alreadyApplied).toHaveLength(0);

      // Verify schema_migrations table was populated with all three versions
      const applied = await runner.getAppliedVersions();
      expect(applied.has(1)).toBe(true);
      expect(applied.has(2)).toBe(true);
      expect(applied.has(3)).toBe(true);

      // Verify essential tables exist
      const res = await client.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';",
      );
      const tables = new Set(res.rows.map((r) => r.table_name));

      expect(tables.has('investigations')).toBe(true);
      expect(tables.has('input_documents')).toBe(true);
      expect(tables.has('atomic_claims')).toBe(true);
      expect(tables.has('claim_relationships')).toBe(true);
      expect(tables.has('evidence_sources')).toBe(true);
      expect(tables.has('source_snapshots')).toBe(true);
      expect(tables.has('evidence_spans')).toBe(true);
      expect(tables.has('claim_source_comparisons')).toBe(true);
      expect(tables.has('deterministic_verification_records')).toBe(true);
      expect(tables.has('citations')).toBe(true);
      expect(tables.has('missing_context_gaps')).toBe(true);
      expect(tables.has('pipeline_runs')).toBe(true);
      expect(tables.has('pipeline_stages')).toBe(true);
      expect(tables.has('schema_migrations')).toBe(true);

      // Verify column framing_metadata exists on claim_source_comparisons
      const colRes = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns 
         WHERE table_name = 'claim_source_comparisons' AND column_name = 'framing_metadata';`,
      );
      expect(colRes.rows).toHaveLength(1);

      // Verify column statement_framing exists on investigations
      const colRes2 = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns 
         WHERE table_name = 'investigations' AND column_name = 'statement_framing';`,
      );
      expect(colRes2.rows).toHaveLength(1);
    } finally {
      await cleanup();
    }
  });

  it('reapplies migrations safely without errors (idempotent)', async () => {
    const { runner, cleanup } = await createTestDatabase();
    try {
      // First run
      const firstRun = await runner.runMigrations();
      expect(firstRun.applied.length).toBeGreaterThan(0);

      // Second run immediately following
      const secondRun = await runner.runMigrations();
      expect(secondRun.applied).toHaveLength(0);
      expect(secondRun.alreadyApplied.length).toBe(firstRun.applied.length);

      // Third run
      const thirdRun = await runner.runMigrations();
      expect(thirdRun.applied).toHaveLength(0);
      expect(thirdRun.alreadyApplied.length).toBe(firstRun.applied.length);
    } finally {
      await cleanup();
    }
  });

  it('upgrades an existing 001-only database to 002 preserving legacy data and compatibility', async () => {
    const { client, runner, cleanup } = await createTestDatabase();
    try {
      const allFiles = runner.loadMigrationFiles();
      const mig001Only = allFiles.filter((f) => f.version === 1);

      // Step 1: Simulate existing database with only migration 001 applied
      const step1Result = await runner.runMigrations(mig001Only);
      expect(step1Result.applied).toHaveLength(1);
      expect(step1Result.applied[0]).toContain('initial_schema');

      const appliedAfterStep1 = await runner.getAppliedVersions();
      expect(appliedAfterStep1.has(1)).toBe(true);
      expect(appliedAfterStep1.has(2)).toBe(false);

      // Step 2: Seed legacy data created under migration 001
      const invId = '11111111-1111-4111-8111-111111111111';
      const claimId = '22222222-2222-4222-8222-222222222222';
      const sourceId = '33333333-3333-4333-8333-333333333333';
      const legacyCompId = '44444444-4444-4444-8444-444444444444';

      await client.query(
        `INSERT INTO investigations (id, target_claim_or_event, status, created_at, updated_at) 
         VALUES ($1, 'Legacy test', 'COMPLETED', NOW(), NOW());`,
        [invId],
      );
      await client.query(
        `INSERT INTO atomic_claims (id, investigation_id, claim_text, origin)
         VALUES ($1, $2, 'Legacy claim text', 'USER_INPUT');`,
        [claimId, invId],
      );
      await client.query(
        `INSERT INTO evidence_sources (id, investigation_id, url, title, snapshot_hash_sha256)
         VALUES ($1, $2, 'https://example.com/legacy', 'Legacy Source', $3);`,
        [sourceId, invId, 'a'.repeat(64)],
      );
      // Legacy insert into claim_source_comparisons without framing_metadata column
      await client.query(
        `INSERT INTO claim_source_comparisons (
           id, investigation_id, claim_id, source_id, divergence_notes,
           comparison_status, is_enforced, matched_span_ids, omitted_span_ids, origin, created_at
         ) VALUES ($1, $2, $3, $4, $5, 'VERIFIED', true, '[]'::jsonb, '[]'::jsonb, 'MODEL_GENERATED', NOW());`,
        [
          legacyCompId,
          invId,
          claimId,
          sourceId,
          'Legacy divergence notes without framing metadata',
        ],
      );

      // Step 3: Upgrade database by running all migrations (executing migrations 002 through 011)
      const step2Result = await runner.runMigrations();
      expect(step2Result.applied).toHaveLength(10);
      expect(step2Result.applied[0]).toContain('framing_metadata');
      expect(step2Result.applied[1]).toContain('statement_framing');
      expect(step2Result.alreadyApplied).toHaveLength(1);
      expect(step2Result.alreadyApplied[0]).toContain('initial_schema');

      const appliedAfterStep2 = await runner.getAppliedVersions();
      expect(appliedAfterStep2.has(1)).toBe(true);
      expect(appliedAfterStep2.has(2)).toBe(true);
      expect(appliedAfterStep2.has(3)).toBe(true);

      // Step 4: Verify legacy record has NULL framing_metadata and is read seamlessly via repository
      const repo = new PgComparisonGapRepository(client);
      const comps = await repo.findComparisonsByInvestigationId(invId);
      expect(comps).toHaveLength(1);
      expect(comps[0]?.id).toBe(legacyCompId);
      expect(comps[0]?.framingMetadata).toBeUndefined();
      expect(comps[0]?.divergenceNotes).toBe('Legacy divergence notes without framing metadata');

      // Step 5: Save a new comparison with typed framingMetadata
      const newCompId = '55555555-5555-4555-8555-555555555555';
      const newComp: ClaimSourceComparison = {
        id: newCompId,
        claimId,
        sourceId,
        matchedSpans: [],
        omittedOriginalSpans: [],
        divergenceNotes: 'Supporting statement with verified omission.',
        comparisonStatus: 'VERIFIED',
        semanticStance: 'SUPPORTS',
        framingMetadata: {
          proposedFraming: 'MISLEADING_OMISSION',
          hasMaterialOmission: true,
          omissionExplanation: 'Omitted vital qualifications.',
          sourceId,
          omittedQuotation: 'Crucial qualification quote.',
          verificationOutcome: 'VERIFIED_MATERIAL_OMISSION',
          isVerified: true,
        },
        origin: 'MODEL_GENERATED',
      };

      await repo.saveComparisons([newComp], invId);

      // Step 6: Verify both legacy and typed comparisons are retrieved accurately
      const allComps = await repo.findComparisonsByInvestigationId(invId);
      expect(allComps).toHaveLength(2);

      const retrievedLegacy = allComps.find((c) => c.id === legacyCompId);
      expect(retrievedLegacy).toBeDefined();
      expect(retrievedLegacy?.framingMetadata).toBeUndefined();

      const retrievedNew = allComps.find((c) => c.id === newCompId);
      expect(retrievedNew).toBeDefined();
      expect(retrievedNew?.framingMetadata).toBeDefined();
      expect(retrievedNew?.framingMetadata?.hasMaterialOmission).toBe(true);
      expect(retrievedNew?.framingMetadata?.proposedFraming).toBe('MISLEADING_OMISSION');
      expect(retrievedNew?.framingMetadata?.omissionExplanation).toBe(
        'Omitted vital qualifications.',
      );
      expect(retrievedNew?.framingMetadata?.verificationOutcome).toBe('VERIFIED_MATERIAL_OMISSION');
      expect(retrievedNew?.framingMetadata?.isVerified).toBe(true);

      // Step 7: Verify saving and loading investigation with statementFraming
      const invRepo = new PgInvestigationRepository(client);
      const invWithFramingId = '66666666-6666-4666-8666-666666666666';
      const mockStatementFraming: StatementFramingAssessment = {
        id: '77777777-7777-4777-8777-777777777777',
        statement: 'Test statement for framing persistence',
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Crucial context omitted.',
        evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
        supportingSourceIds: [sourceId],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'MISLEADING_OMISSION',
        explanation: 'Verified omission of vital safety capacity context.',
        isVerified: true,
        semanticSupportVerified: true,
        contextualCoverageStatus: 'ADEQUATE',
        contextualConflictDetected: false,
      };

      await invRepo.createInvestigation({
        id: invWithFramingId,
        targetClaimOrEvent: 'Test statement for framing persistence',
        status: 'COMPLETED',
        metadata: {},
        statementFraming: mockStatementFraming,
      });

      const retrievedInv = await invRepo.findInvestigationById(invWithFramingId);
      expect(retrievedInv).toBeDefined();
      expect(retrievedInv?.statementFraming).toBeDefined();
      expect(retrievedInv?.statementFraming?.framingClassification).toBe('MISLEADING_OMISSION');
      expect(retrievedInv?.statementFraming?.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
      expect(retrievedInv?.statementFraming?.isVerified).toBe(true);

      // Step 8: Verify idempotency after upgrade (running again applies 0)
      const step3Result = await runner.runMigrations();
      expect(step3Result.applied).toHaveLength(0);
      expect(step3Result.alreadyApplied).toHaveLength(11);
    } finally {
      await cleanup();
    }
  });
});
