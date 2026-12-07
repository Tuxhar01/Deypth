/**
 * Real PostgreSQL integration suite. Opt-in: runs only when TEST_DATABASE_URL points at a
 * disposable PostgreSQL database (local or a Neon branch). Each test works in its own schema,
 * dropped afterwards. Never reads DATABASE_URL.
 *
 *   $env:TEST_DATABASE_URL='postgresql://postgres:<password>@localhost:5432/deypth_test'
 *   pnpm exec vitest run packages/db/tests/postgres-integration.test.ts
 */
import crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as tls from 'node:tls';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolvePoolSettings } from '../src/config';
import { PgJobRepository } from '../src/repositories/pg-job-repo';
import { PgWorkspaceRepository } from '../src/repositories/pg-workspace-repo';
import { createRealPostgresDatabase, insertTestUser, type TestDatabaseContext } from './test-utils';

const enabled = !!process.env['TEST_DATABASE_URL'];

describe.skipIf(!enabled)('Real PostgreSQL integration', () => {
  let ctx: TestDatabaseContext;

  beforeEach(async () => {
    // Fresh schema per test: these tests roll migrations back and forward.
    const created = await createRealPostgresDatabase({ fresh: true });
    if (!created) throw new Error('TEST_DATABASE_URL is not a PostgreSQL URL');
    ctx = created;
    await ctx.runner.runMigrations();
    await insertTestUser(ctx.client, 'alice');
    await insertTestUser(ctx.client, 'bob');
  });
  afterEach(async () => {
    await ctx?.cleanup();
  });

  it('applies all migrations with checksums and verifies cleanly', async () => {
    expect((await ctx.runner.verify()).pending).toEqual([]);
    const applied = await ctx.runner.getAppliedMigrations();
    expect(applied.every((a) => a.checksum && a.checksum.length === 64)).toBe(true);
  });

  it('connects over TLS with a verified certificate and rejects an untrusted CA', async () => {
    const conn = await ctx.pool!.connect();
    const stream = (
      conn as unknown as { connection: { stream: { encrypted?: boolean; authorized?: boolean } } }
    ).connection.stream;
    expect(stream.encrypted).toBe(true);
    expect(stream.authorized).toBe(true);
    conn.release();

    // Trust only a public root unrelated to the server's chain: verification must fail.
    const unrelated = tls.rootCertificates.find(
      (pem) =>
        !/ISRG|Let's Encrypt|Amazon|Starfield|DigiCert|GlobalSign/i.test(
          new crypto.X509Certificate(pem).subject,
        ),
    )!;
    const settings = resolvePoolSettings({
      DATABASE_URL: process.env['TEST_DATABASE_URL'],
      NODE_ENV: 'production',
      DB_SSL_CA: unrelated,
    })!;
    expect(settings.ssl).toMatchObject({ rejectUnauthorized: true });
    const strict = new Pool({ ...settings, max: 1, connectionTimeoutMillis: 20_000 });
    strict.on('error', () => undefined);
    await expect(strict.query('SELECT 1')).rejects.toThrow(/certificate|self.signed|issuer/i);
    await strict.end();
  });

  it('serializes concurrent duplicate submissions into one job', async () => {
    const jobs = new PgJobRepository(ctx.client);
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        jobs.submit({
          ownerId: 'alice',
          investigationId: crypto.randomUUID(),
          idempotencyKey: 'race',
          inputText: 'same body',
          maxAttempts: 1,
          deadlineAt: new Date(Date.now() + 60_000),
          now: new Date(),
          maxActivePerOwner: 10,
          maxDailyAttemptsPerOwner: 10,
        }),
      ),
    );
    const kinds = results.map((r) => (r.status === 'fulfilled' ? r.value.kind : 'REJECTED'));
    expect(kinds.filter((k) => k === 'CREATED')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'EXISTING')).toHaveLength(5);
  });

  it('claims each job once under truly concurrent claimers', async () => {
    const jobs = new PgJobRepository(ctx.client);
    for (let i = 0; i < 4; i++) {
      await jobs.submit({
        ownerId: i % 2 ? 'alice' : 'bob',
        investigationId: crypto.randomUUID(),
        idempotencyKey: `k${i}`,
        inputText: `body ${i}`,
        maxAttempts: 1,
        deadlineAt: new Date(Date.now() + 60_000),
        now: new Date(),
        maxActivePerOwner: 10,
        maxDailyAttemptsPerOwner: 10,
      });
    }
    const now = new Date();
    const outcomes = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        jobs.claimNext({
          workerId: `w${i}`,
          now,
          leaseMs: 30_000,
          maxRunning: 12,
          globalDailyAttemptLimit: 100,
          reservedModelRequests: 5,
        }),
      ),
    );
    const ids = outcomes.flatMap((o) => (o.kind === 'CLAIMED' ? [o.job.investigationId] : []));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(4);
    const ledger = await ctx.client.query<{ n: string }>(
      'SELECT COUNT(*) AS n FROM provider_dispatch_ledger;',
    );
    expect(Number(ledger.rows[0]!.n)).toBe(4);
  });

  it('deletes an account through every cascade', async () => {
    const jobs = new PgJobRepository(ctx.client);
    const id = crypto.randomUUID();
    await jobs.submit({
      ownerId: 'alice',
      investigationId: id,
      idempotencyKey: 'k',
      inputText: 'x',
      maxAttempts: 1,
      deadlineAt: new Date(Date.now() + 60_000),
      now: new Date(),
      maxActivePerOwner: 10,
      maxDailyAttemptsPerOwner: 10,
    });
    const result = await new PgWorkspaceRepository(ctx.client).deleteAccount('alice');
    expect(result.deleted).toBe(true);
    const left = await ctx.client.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM investigations WHERE id = $1;`,
      [id],
    );
    expect(Number(left.rows[0]!.n)).toBe(0);
  });

  it('rolls back 012 to 004 and re-applies them', async () => {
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
      await ctx.client.query(fs.readFileSync(path.join(rollbackDir, file), 'utf8'));
    }
    expect(await ctx.runner.getAppliedVersions()).toEqual(new Set([1, 2, 3]));
    const again = await ctx.runner.runMigrations();
    expect(again.applied).toHaveLength(9);
  });
});
