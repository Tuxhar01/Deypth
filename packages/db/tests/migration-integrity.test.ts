import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeMigrationChecksum,
  MigrationIntegrityError,
  MigrationRunner,
} from '../src/migrations/runner';
import { createMemoryDatabase, type TestDatabaseContext } from './test-utils';

function writeMigrations(dir: string, files: Record<string, string>): void {
  for (const [name, sql] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), sql);
}

describe('Migration integrity', () => {
  let ctx: TestDatabaseContext;
  let dir: string;

  beforeEach(async () => {
    ctx = await createMemoryDatabase();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deypth-mig-'));
  });
  afterEach(async () => {
    await ctx.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('records a checksum for every applied production migration', async () => {
    await ctx.runner.runMigrations();
    const applied = await ctx.runner.getAppliedMigrations();
    const files = ctx.runner.loadMigrationFiles();
    expect(applied.map((a) => a.version)).toEqual(files.map((f) => f.version));
    for (const file of files) {
      expect(applied.find((a) => a.version === file.version)?.checksum).toBe(
        computeMigrationChecksum(file.sql),
      );
    }
    expect((await ctx.runner.verify()).pending).toEqual([]);
  });

  it('normalizes line endings so CRLF and LF checkouts agree', () => {
    expect(computeMigrationChecksum('SELECT 1;\r\nSELECT 2;\r\n')).toBe(
      computeMigrationChecksum('SELECT 1;\nSELECT 2;\n'),
    );
  });

  it('refuses to run when an applied migration was edited', async () => {
    writeMigrations(dir, { '001_a.sql': 'CREATE TABLE t1 (id INT);' });
    const runner = new MigrationRunner(ctx.client, dir);
    await runner.runMigrations();
    writeMigrations(dir, {
      '001_a.sql': 'CREATE TABLE t1 (id INT, extra TEXT);',
      '002_b.sql': 'CREATE TABLE t2 (id INT);',
    });
    const err = await runner.runMigrations().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MigrationIntegrityError);
    expect((err as MigrationIntegrityError).code).toBe('CHECKSUM_MISMATCH');
    // Nothing after the mismatch was applied.
    expect(await runner.getAppliedVersions()).toEqual(new Set([1]));
    await expect(runner.verify()).rejects.toBeInstanceOf(MigrationIntegrityError);
  });

  it('refuses to run when the database has a migration this build does not know', async () => {
    writeMigrations(dir, {
      '001_a.sql': 'CREATE TABLE t1 (id INT);',
      '002_b.sql': 'CREATE TABLE t2 (id INT);',
    });
    const runner = new MigrationRunner(ctx.client, dir);
    await runner.runMigrations();
    fs.rmSync(path.join(dir, '002_b.sql'));
    const err = await runner.runMigrations().catch((e: unknown) => e);
    expect((err as MigrationIntegrityError).code).toBe('UNKNOWN_APPLIED_VERSION');
  });

  it('rejects version gaps and duplicates in the migration files', () => {
    writeMigrations(dir, {
      '001_a.sql': 'SELECT 1;',
      '003_c.sql': 'SELECT 1;',
    });
    expect(() => new MigrationRunner(ctx.client, dir).loadMigrationFiles()).toThrow(
      MigrationIntegrityError,
    );
  });

  it('ignores the rollback subdirectory', () => {
    const files = ctx.runner.loadMigrationFiles();
    expect(files.every((f) => !f.name.includes('down'))).toBe(true);
    const rollbackDir = path.join(__dirname, '../src/migrations/rollback');
    expect(fs.existsSync(rollbackDir)).toBe(true);
  });

  it('adopts checksums for databases migrated before checksums existed', async () => {
    writeMigrations(dir, { '001_a.sql': 'CREATE TABLE t1 (id INT);' });
    await ctx.client.query(`
      CREATE TABLE schema_migrations (
        version INT PRIMARY KEY, name VARCHAR(255) NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`);
    await ctx.client.query('CREATE TABLE t1 (id INT);');
    await ctx.client.query(`INSERT INTO schema_migrations (version, name) VALUES (1, 'a');`);

    const runner = new MigrationRunner(ctx.client, dir);
    const result = await runner.runMigrations();
    expect(result.applied).toEqual([]);
    expect(result.adoptedChecksums).toEqual(['1_a']);
    const applied = await runner.getAppliedMigrations();
    expect(applied[0]!.checksum).toBe(computeMigrationChecksum('CREATE TABLE t1 (id INT);'));
  });

  it('rollback scripts undo 012 to 004 in reverse order', async () => {
    await ctx.runner.runMigrations();
    const rollbackDir = path.join(__dirname, '../src/migrations/rollback');
    for (const file of [
      '012_workspace_dossiers.down.sql',
      '011_editorial_review.down.sql',
      '010_narrative_compare.down.sql',
      '009_analysis_modules.down.sql',
      '008_submitted_documents.down.sql',
      '007_saved_investigations.down.sql',
      '006_jobs_and_sharing.down.sql',
      '005_report_fidelity.down.sql',
      '004_identity_and_ownership.down.sql',
    ]) {
      const sql = fs.readFileSync(path.join(rollbackDir, file), 'utf8');
      // The emulator runs the statements without the explicit BEGIN/COMMIT wrapper.
      await ctx.client.query(sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, ''));
    }
    expect(await ctx.runner.getAppliedVersions()).toEqual(new Set([1, 2, 3]));
    const tables = await ctx.client.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';",
    );
    const names = new Set(tables.rows.map((r) => r.table_name));
    expect(names.has('auth_users')).toBe(false);
    expect(names.has('investigation_jobs')).toBe(false);
    expect(names.has('investigation_reports')).toBe(false);
    // Re-applying after rollback is covered against real PostgreSQL in
    // postgres-integration.test.ts. pg-mem keeps dropped index names and cannot re-create them.
  });

  it('the 010 rollback removes comparisons, their verifications and those verifications’ Challenges', async () => {
    await ctx.runner.runMigrations();
    const ids = {
      comparison: '10000000-0000-4000-8000-000000000001',
      verification: '10000000-0000-4000-8000-000000000002',
      challenge: '10000000-0000-4000-8000-000000000003',
      unrelated: '10000000-0000-4000-8000-000000000004',
    };
    const q = (sql: string, params: unknown[] = []) => ctx.client.query(sql, params);
    await q(`INSERT INTO auth_users (id, name, email) VALUES ('u1', 'U', 'u1@example.test');`);
    const kinds: Array<[string, string]> = [
      [ids.comparison, 'COMPARE'],
      [ids.verification, 'INVESTIGATION'],
      [ids.challenge, 'CHALLENGE'],
      [ids.unrelated, 'INVESTIGATION'],
    ];
    for (const [id, kind] of kinds) {
      await q(
        `INSERT INTO investigations (id, target_claim_or_event, owner_id, access_mode) VALUES ($1, 'x', 'u1', 'OWNER');`,
        [id],
      );
      await q(
        `INSERT INTO investigation_jobs (investigation_id, owner_id, idempotency_key, request_fingerprint, input_text, max_attempts, deadline_at, job_kind)
         VALUES ($1, 'u1', $1, $2, 'x', 2, NOW(), $3);`,
        [id, 'f'.repeat(64), kind],
      );
    }
    await q(
      `INSERT INTO comparison_verifications (child_investigation_id, comparison_id, owner_id, claim_ids) VALUES ($1, $2, 'u1', '[]'::jsonb);`,
      [ids.verification, ids.comparison],
    );
    await q(
      `INSERT INTO investigation_challenges (child_investigation_id, parent_investigation_id, owner_id, target_claim_id, mode, request)
       VALUES ($1, $2, 'u1', $3, 'COUNTEREVIDENCE', '{}'::jsonb);`,
      [ids.challenge, ids.verification, ids.unrelated],
    );
    const sql = fs.readFileSync(
      path.join(__dirname, '../src/migrations/rollback/010_narrative_compare.down.sql'),
      'utf8',
    );
    await ctx.client.query(sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, ''));
    const left = await ctx.client.query<{ id: string }>('SELECT id FROM investigations;');
    expect(left.rows.map((r) => r.id)).toEqual([ids.unrelated]);
    const jobs = await ctx.client.query<{ investigation_id: string }>(
      'SELECT investigation_id FROM investigation_jobs;',
    );
    expect(jobs.rows.map((r) => r.investigation_id)).toEqual([ids.unrelated]);
    expect((await ctx.runner.getAppliedVersions()).has(10)).toBe(false);
  });

  it('rolls back a failing migration without recording it', async () => {
    writeMigrations(dir, {
      '001_a.sql': 'CREATE TABLE t1 (id INT);',
      '002_b.sql': 'CREATE TABLE t2 (id INT); INSERT INTO missing_table VALUES (1);',
    });
    const runner = new MigrationRunner(ctx.client, dir);
    await expect(runner.runMigrations()).rejects.toThrow();
    expect(await runner.getAppliedVersions()).toEqual(new Set([1]));
  });
});
