import { describe, expect, it } from 'vitest';
import { createTestDatabase } from './test-utils';

describe('Database Migration Engine', () => {
  it('applies migrations from an empty database', async () => {
    const { client, runner, cleanup } = await createTestDatabase();
    try {
      // 1. Initial run on empty database
      const result1 = await runner.runMigrations();
      expect(result1.applied.length).toBeGreaterThan(0);
      expect(result1.applied[0]).toContain('initial_schema');
      expect(result1.alreadyApplied).toHaveLength(0);

      // Verify schema_migrations table was populated
      const applied = await runner.getAppliedVersions();
      expect(applied.has(1)).toBe(true);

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
    } finally {
      await cleanup();
    }
  });
});
