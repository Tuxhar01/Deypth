import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PgJobRepository } from '../src/repositories/pg-job-repo';
import { PgReportRepository, ReportIntegrityError } from '../src/repositories/pg-report-repo';
import {
  hashShareToken,
  PgWorkspaceRepository,
  MAX_SHARE_LIFETIME_DAYS,
} from '../src/repositories/pg-workspace-repo';
import { createAcceptanceDatabase, insertTestUser, type TestDatabaseContext } from './test-utils';

const T0 = new Date('2026-12-06T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (ms: number) => new Date(T0.getTime() + ms);

describe('Workspace ownership, sharing, deletion and retention (pg-mem)', () => {
  let ctx: TestDatabaseContext;
  let workspace: PgWorkspaceRepository;
  let jobs: PgJobRepository;

  beforeEach(async () => {
    ctx = await createAcceptanceDatabase();
    await ctx.runner.runMigrations();
    await insertTestUser(ctx.client, 'alice');
    await insertTestUser(ctx.client, 'bob');
    workspace = new PgWorkspaceRepository(ctx.client);
    jobs = new PgJobRepository(ctx.client);
  });
  afterEach(async () => {
    await ctx.cleanup();
  });

  async function ownedInvestigationWithReport(owner: string, now = T0): Promise<string> {
    const id = crypto.randomUUID();
    const out = await jobs.submit({
      ownerId: owner,
      investigationId: id,
      idempotencyKey: `k-${id}`,
      inputText: 'Statement',
      maxAttempts: 1,
      deadlineAt: new Date(now.getTime() + 60_000),
      now,
      maxActivePerOwner: 50,
      maxDailyAttemptsPerOwner: 50,
    });
    if (out.kind !== 'CREATED') throw new Error('expected created');
    await new PgReportRepository(ctx.client).saveReport({
      investigationId: id,
      reportSchemaVersion: '2.0.0',
      recordFormatVersion: 1,
      behaviorVersion: 'test',
      deploymentCommit: null,
      reportStatus: 'COMPLETED',
      hasSufficientEvidence: true,
      evidenceComplete: true,
      technicalNoticeCodes: [],
      budget: null,
      responseDocument: { investigationId: id, status: 'COMPLETED' },
    });
    return id;
  }

  it('creates expiring share tokens, stores only their hash, and resolves them until expiry', async () => {
    const id = await ownedInvestigationWithReport('alice');
    const created = await workspace.createShare({
      ownerId: 'alice',
      investigationId: id,
      lifetimeDays: 7,
      now: T0,
    });
    expect(created).not.toBeNull();
    const token = created!.token;
    expect(token.length).toBeGreaterThanOrEqual(43);

    const stored = await ctx.client.query<{ token_hash: string }>(
      'SELECT token_hash FROM share_tokens;',
    );
    expect(stored.rows[0]!.token_hash).toBe(hashShareToken(token));
    expect(JSON.stringify(stored.rows)).not.toContain(token);

    expect(await workspace.resolveShare(token, at(DAY))).toEqual({ investigationId: id });
    expect(await workspace.resolveShare(token, at(7 * DAY + 1))).toBeNull();
    expect(await workspace.resolveShare('not-a-token', at(DAY))).toBeNull();
  });

  it('revokes shares and refuses revocation or creation by another owner', async () => {
    const id = await ownedInvestigationWithReport('alice');
    const created = await workspace.createShare({
      ownerId: 'alice',
      investigationId: id,
      lifetimeDays: 1,
      now: T0,
    });
    expect(
      await workspace.createShare({
        ownerId: 'bob',
        investigationId: id,
        lifetimeDays: 1,
        now: T0,
      }),
    ).toBeNull();
    expect(
      await workspace.revokeShare({
        ownerId: 'bob',
        investigationId: id,
        shareId: created!.share.id,
        now: at(1),
      }),
    ).toBe(false);
    expect(await workspace.resolveShare(created!.token, at(2))).not.toBeNull();
    expect(
      await workspace.revokeShare({
        ownerId: 'alice',
        investigationId: id,
        shareId: created!.share.id,
        now: at(3),
      }),
    ).toBe(true);
    expect(await workspace.resolveShare(created!.token, at(4))).toBeNull();
    expect(await workspace.listShares('bob', id)).toHaveLength(0);
    expect((await workspace.listShares('alice', id))[0]!.revokedAt).not.toBeNull();
  });

  it('bounds share lifetime and requires a report', async () => {
    const id = await ownedInvestigationWithReport('alice');
    await expect(
      workspace.createShare({
        ownerId: 'alice',
        investigationId: id,
        lifetimeDays: MAX_SHARE_LIFETIME_DAYS + 1,
        now: T0,
      }),
    ).rejects.toThrow(RangeError);
    const noReport = crypto.randomUUID();
    await jobs.submit({
      ownerId: 'alice',
      investigationId: noReport,
      idempotencyKey: 'no-report',
      inputText: 'x',
      maxAttempts: 1,
      deadlineAt: at(60_000),
      now: T0,
      maxActivePerOwner: 50,
      maxDailyAttemptsPerOwner: 50,
    });
    expect(
      await workspace.createShare({
        ownerId: 'alice',
        investigationId: noReport,
        lifetimeDays: 1,
        now: T0,
      }),
    ).toBeNull();
  });

  it('deletes only owned investigations and cascades job, report and shares', async () => {
    const id = await ownedInvestigationWithReport('alice');
    await workspace.createShare({
      ownerId: 'alice',
      investigationId: id,
      lifetimeDays: 1,
      now: T0,
    });

    expect(await workspace.deleteOwnedInvestigation('bob', id)).toBe(false);
    expect(await workspace.findOwnedInvestigation('alice', id)).not.toBeNull();

    expect(await workspace.deleteOwnedInvestigation('alice', id)).toBe(true);
    for (const table of [
      'investigations',
      'investigation_jobs',
      'investigation_reports',
      'share_tokens',
    ]) {
      const col = table === 'investigations' ? 'id' : 'investigation_id';
      const res = await ctx.client.query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = $1;`,
        [id],
      );
      expect(Number(res.rows[0]!.n), table).toBe(0);
    }
  });

  it('deletes an account with all of its data and leaves other users untouched', async () => {
    const aliceId = await ownedInvestigationWithReport('alice');
    const bobId = await ownedInvestigationWithReport('bob');
    await ctx.client.query(
      `INSERT INTO auth_sessions (id, user_id, token, expires_at) VALUES ('s1', 'alice', 'tok-a', $1);`,
      [at(DAY).toISOString()],
    );
    await ctx.client.query(
      `INSERT INTO auth_accounts (id, user_id, account_id, provider_id) VALUES ('a1', 'alice', 'gh-1', 'github');`,
    );
    const claim = await jobs.claimNext({
      workerId: 'w',
      now: T0,
      leaseMs: 1000,
      maxRunning: 5,
      globalDailyAttemptLimit: 100,
      reservedModelRequests: 3,
    });
    expect(claim.kind).toBe('CLAIMED');

    const result = await workspace.deleteAccount('alice');
    expect(result).toEqual({ deleted: true, investigations: 1 });
    for (const [table, col] of [
      ['auth_users', 'id'],
      ['auth_sessions', 'user_id'],
      ['auth_accounts', 'user_id'],
      ['investigations', 'owner_id'],
      ['investigation_jobs', 'owner_id'],
      ['share_tokens', 'owner_id'],
      ['provider_dispatch_ledger', 'owner_id'],
    ] as const) {
      const res = await ctx.client.query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = 'alice';`,
      );
      expect(Number(res.rows[0]!.n), table).toBe(0);
    }
    expect(await workspace.findOwnedInvestigation('alice', aliceId)).toBeNull();
    expect(await workspace.findOwnedInvestigation('bob', bobId)).not.toBeNull();
    expect((await workspace.deleteAccount('alice')).deleted).toBe(false);
  });

  it('keeps ledger accounting when an investigation is deleted', async () => {
    const id = await ownedInvestigationWithReport('alice');
    const claim = await jobs.claimNext({
      workerId: 'w',
      now: T0,
      leaseMs: 1000,
      maxRunning: 5,
      globalDailyAttemptLimit: 100,
      reservedModelRequests: 9,
    });
    expect(claim.kind).toBe('CLAIMED');
    await workspace.deleteOwnedInvestigation('alice', id);
    const usage = await jobs.usageForOwner('alice', at(1000));
    expect(usage.attempts).toBe(1);
    expect(usage.accountedModelRequests).toBe(9);
  });

  const POLICY = {
    unsavedRetentionDays: 7,
    legacyRetentionDays: 7,
    ledgerRetentionDays: 35,
    shareRetentionDays: 30,
  };

  async function finish(id: string, when: Date) {
    await ctx.client.query(
      `UPDATE investigation_jobs SET state = 'COMPLETED', finished_at = $2 WHERE investigation_id = $1;`,
      [id, when.toISOString()],
    );
  }

  it('expires unsaved investigations after seven days and keeps saved ones until deletion', async () => {
    const oldUnsaved = await ownedInvestigationWithReport('alice', at(-8 * DAY));
    const oldSaved = await ownedInvestigationWithReport('alice', at(-400 * DAY));
    const recentUnsaved = await ownedInvestigationWithReport('alice', at(-6 * DAY));
    const bobOldUnsaved = await ownedInvestigationWithReport('bob', at(-8 * DAY));
    for (const id of [oldUnsaved, oldSaved, recentUnsaved, bobOldUnsaved])
      await finish(id, at(-6 * DAY));
    const saved = await workspace.setSaved({
      ownerId: 'alice',
      investigationId: oldSaved,
      saved: true,
      now: at(-399 * DAY),
    });
    expect(saved?.savedAt).not.toBeNull();
    // Saving is owner-scoped.
    expect(
      await workspace.setSaved({
        ownerId: 'bob',
        investigationId: recentUnsaved,
        saved: true,
        now: T0,
      }),
    ).toBeNull();

    const share = await workspace.createShare({
      ownerId: 'alice',
      investigationId: oldSaved,
      lifetimeDays: 1,
      now: at(-2 * DAY),
    });

    const result = await workspace.purgeExpired(T0, POLICY);
    expect(result.unsavedInvestigations).toBe(2);
    expect(await workspace.findOwnedInvestigation('alice', oldUnsaved)).toBeNull();
    expect(await workspace.findOwnedInvestigation('bob', bobOldUnsaved)).toBeNull();
    expect(await workspace.findOwnedInvestigation('alice', recentUnsaved)).not.toBeNull();
    expect((await workspace.findOwnedInvestigation('alice', oldSaved))?.savedAt).not.toBeNull();
    // The share on the saved investigation expires on its own schedule.
    expect(await workspace.resolveShare(share!.token, T0)).toBeNull();
    expect(await workspace.findOwnedInvestigation('alice', oldSaved)).not.toBeNull();

    // Unsaving brings an old investigation under the unsaved period again.
    await workspace.setSaved({
      ownerId: 'alice',
      investigationId: oldSaved,
      saved: false,
      now: T0,
    });
    await workspace.purgeExpired(T0, POLICY);
    expect(await workspace.findOwnedInvestigation('alice', oldSaved)).toBeNull();
  });

  it('never purges investigations with a queued or running job', async () => {
    const queued = crypto.randomUUID();
    await jobs.submit({
      ownerId: 'bob',
      investigationId: queued,
      idempotencyKey: 'active-old',
      inputText: 'x',
      maxAttempts: 1,
      deadlineAt: at(60_000),
      now: at(-100 * DAY),
      maxActivePerOwner: 50,
      maxDailyAttemptsPerOwner: 50,
    });
    const running = await ownedInvestigationWithReport('alice', at(-30 * DAY));
    await ctx.client.query(
      `UPDATE investigation_jobs SET state = 'RUNNING', lease_owner = 'w', lease_expires_at = $2 WHERE investigation_id = $1;`,
      [running, at(60_000).toISOString()],
    );
    const result = await workspace.purgeExpired(T0, POLICY);
    expect(result.unsavedInvestigations).toBe(0);
    expect(await workspace.findOwnedInvestigation('bob', queued)).not.toBeNull();
    expect(await workspace.findOwnedInvestigation('alice', running)).not.toBeNull();
  });

  it('expires anonymous demo records and stale sessions; demo records cannot be saved', async () => {
    const legacyId = crypto.randomUUID();
    await ctx.client.query(
      `INSERT INTO investigations (id, target_claim_or_event, status, created_at, updated_at)
       VALUES ($1, 'legacy', 'COMPLETED', $2, $2);`,
      [legacyId, at(-8 * DAY).toISOString()],
    );
    await expect(
      ctx.client.query(`UPDATE investigations SET saved_at = NOW() WHERE id = $1;`, [legacyId]),
    ).rejects.toThrow();
    await ctx.client.query(
      `INSERT INTO auth_sessions (id, user_id, token, expires_at) VALUES ('old', 'bob', 'old-tok', $1);`,
      [at(-1).toISOString()],
    );
    const result = await workspace.purgeExpired(T0, POLICY);
    expect(result.legacyInvestigations).toBe(1);
    expect(result.expiredSessions).toBe(1);
  });
  it('detects a stored report that no longer matches its digest', async () => {
    const id = await ownedInvestigationWithReport('alice');
    const reports = new PgReportRepository(ctx.client);
    const loaded = await reports.findReport(id);
    expect(loaded?.responseDocument).toEqual({ investigationId: id, status: 'COMPLETED' });

    await ctx.client.query(
      `UPDATE investigation_reports SET response_document = $2 WHERE investigation_id = $1;`,
      [id, JSON.stringify({ investigationId: id, status: 'FAILED' })],
    );
    await expect(reports.findReport(id)).rejects.toBeInstanceOf(ReportIntegrityError);
  });

  it('refuses a second report for the same investigation', async () => {
    const id = await ownedInvestigationWithReport('alice');
    await expect(
      new PgReportRepository(ctx.client).saveReport({
        investigationId: id,
        reportSchemaVersion: '2.0.0',
        recordFormatVersion: 1,
        behaviorVersion: 'test',
        deploymentCommit: null,
        reportStatus: 'FAILED',
        hasSufficientEvidence: false,
        evidenceComplete: false,
        technicalNoticeCodes: [],
        budget: null,
        responseDocument: {},
      }),
    ).rejects.toThrow();
  });

  it('rejects password credentials and inconsistent ownership at the database level', async () => {
    await expect(
      ctx.client.query(
        `INSERT INTO auth_accounts (id, user_id, account_id, provider_id, password)
         VALUES ('p1', 'alice', 'alice', 'credential', 'hunter2');`,
      ),
    ).rejects.toThrow();
    await expect(
      ctx.client.query(
        `INSERT INTO investigations (id, target_claim_or_event, status, access_mode)
         VALUES ($1, 'x', 'CREATED', 'OWNER');`,
        [crypto.randomUUID()],
      ),
    ).rejects.toThrow();
    await expect(
      ctx.client.query(
        `INSERT INTO investigations (id, target_claim_or_event, status, owner_id, access_mode)
         VALUES ($1, 'x', 'CREATED', 'alice', 'LEGACY_TOKEN');`,
        [crypto.randomUUID()],
      ),
    ).rejects.toThrow();
  });

  it('does not double-count RUNNING jobs against the daily attempt allowance', async () => {
    // 2 settled ledger attempts + 1 RUNNING job (already in ledger) = 3/5 used.
    for (let i = 0; i < 2; i++) {
      const id = crypto.randomUUID();
      await jobs.submit({
        ownerId: 'alice',
        investigationId: id,
        idempotencyKey: `done-${i}`,
        inputText: `done ${i}`,
        maxAttempts: 2,
        deadlineAt: at(60_000),
        now: T0,
        maxActivePerOwner: 2,
        maxDailyAttemptsPerOwner: 5,
      });
      await jobs.claimNext({
        workerId: 'w1',
        now: T0,
        leaseMs: 30_000,
        maxRunning: 2,
        globalDailyAttemptLimit: 25,
        reservedModelRequests: 5,
      });
      await ctx.client.query(
        `UPDATE investigation_jobs SET state = 'COMPLETED', lease_owner = NULL, lease_expires_at = NULL, finished_at = $2 WHERE investigation_id = $1;`,
        [id, T0.toISOString()],
      );
    }
    const runningId = crypto.randomUUID();
    await jobs.submit({
      ownerId: 'alice',
      investigationId: runningId,
      idempotencyKey: 'running-1',
      inputText: 'running 1',
      maxAttempts: 2,
      deadlineAt: at(60_000),
      now: T0,
      maxActivePerOwner: 2,
      maxDailyAttemptsPerOwner: 5,
    });
    const claimed = await jobs.claimNext({
      workerId: 'w1',
      now: T0,
      leaseMs: 30_000,
      maxRunning: 2,
      globalDailyAttemptLimit: 25,
      reservedModelRequests: 5,
    });
    expect(claimed.kind).toBe('CLAIMED');

    // Now 3/5 ledger entries exist, 1 job is RUNNING (active=1, queued=0).
    // Submitting a 4th check must succeed (usedCount = 3 + 0 = 3 < 5, active = 1 < 2).
    const fourth = await jobs.submit({
      ownerId: 'alice',
      investigationId: crypto.randomUUID(),
      idempotencyKey: 'fourth-1',
      inputText: 'fourth 1',
      maxAttempts: 2,
      deadlineAt: at(60_000),
      now: T0,
      maxActivePerOwner: 2,
      maxDailyAttemptsPerOwner: 5,
    });
    expect(fourth.kind).toBe('CREATED');

    // Submitting a 5th while 2 are active (1 RUNNING + 1 QUEUED) hits ACTIVE_LIMIT, not DAILY_LIMIT.
    const fifth = await jobs.submit({
      ownerId: 'alice',
      investigationId: crypto.randomUUID(),
      idempotencyKey: 'fifth-1',
      inputText: 'fifth 1',
      maxAttempts: 2,
      deadlineAt: at(60_000),
      now: T0,
      maxActivePerOwner: 2,
      maxDailyAttemptsPerOwner: 5,
    });
    expect(fifth.kind).toBe('ACTIVE_LIMIT');
  });
});
