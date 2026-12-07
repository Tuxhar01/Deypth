import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PgJobRepository, type ClaimInput } from '../src/repositories/pg-job-repo';
import { createAcceptanceDatabase, insertTestUser, type TestDatabaseContext } from './test-utils';

const T0 = new Date('2026-12-06T10:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

const LIMITS = { maxActivePerOwner: 3, maxDailyAttemptsPerOwner: 10 };
const claimInput = (now: Date, overrides: Partial<ClaimInput> = {}): ClaimInput => ({
  workerId: 'worker-a',
  now,
  leaseMs: 30_000,
  maxRunning: 1,
  globalDailyAttemptLimit: 100,
  reservedModelRequests: 14,
  ...overrides,
});

describe('Durable job queue (pg-mem)', () => {
  let ctx: TestDatabaseContext;
  let jobs: PgJobRepository;

  beforeEach(async () => {
    ctx = await createAcceptanceDatabase();
    await ctx.runner.runMigrations();
    await insertTestUser(ctx.client, 'alice');
    await insertTestUser(ctx.client, 'bob');
    jobs = new PgJobRepository(ctx.client);
  });
  afterEach(async () => {
    await ctx.cleanup();
  });

  const submit = (owner: string, key: string, text = 'The Eiffel Tower is 330 metres tall.') =>
    jobs.submit({
      ownerId: owner,
      investigationId: crypto.randomUUID(),
      idempotencyKey: key,
      inputText: text,
      maxAttempts: 2,
      deadlineAt: at(15 * 60_000),
      now: T0,
      ...LIMITS,
    });

  it('creates an owned investigation and a queued job', async () => {
    const out = await submit('alice', 'k1');
    expect(out.kind).toBe('CREATED');
    if (out.kind !== 'CREATED') return;
    expect(out.job.state).toBe('QUEUED');
    expect(out.job.attemptCount).toBe(0);
    const inv = await ctx.client.query<{ owner_id: string; access_mode: string }>(
      'SELECT owner_id, access_mode FROM investigations WHERE id = $1;',
      [out.job.investigationId],
    );
    expect(inv.rows[0]).toEqual({ owner_id: 'alice', access_mode: 'OWNER' });
  });

  it('replays an idempotent submission and rejects key reuse with a different body', async () => {
    const first = await submit('alice', 'same-key');
    const replay = await submit('alice', 'same-key');
    expect(replay.kind).toBe('EXISTING');
    if (first.kind === 'CREATED' && replay.kind === 'EXISTING') {
      expect(replay.job.investigationId).toBe(first.job.investigationId);
    }
    const conflict = await submit('alice', 'same-key', 'A different statement.');
    expect(conflict.kind).toBe('IDEMPOTENCY_CONFLICT');

    // The same key belongs to each owner separately.
    const otherOwner = await submit('bob', 'same-key');
    expect(otherOwner.kind).toBe('CREATED');
    const count = await ctx.client.query<{ n: number }>(
      'SELECT COUNT(*) AS n FROM investigation_jobs;',
    );
    expect(Number(count.rows[0]!.n)).toBe(2);
  });

  it('rejects a duplicate idempotency key at the database level', async () => {
    // Concurrent duplicate submission is exercised against real PostgreSQL in
    // postgres-integration.test.ts; pg-mem cannot model concurrent transactions.
    const first = await submit('alice', 'race-key');
    if (first.kind !== 'CREATED') throw new Error('expected created');
    const otherId = crypto.randomUUID();
    await ctx.client.query(
      `INSERT INTO investigations (id, target_claim_or_event, status, owner_id, access_mode)
       VALUES ($1, 'x', 'CREATED', 'alice', 'OWNER');`,
      [otherId],
    );
    await expect(
      ctx.client.query(
        `INSERT INTO investigation_jobs (investigation_id, owner_id, idempotency_key, request_fingerprint,
           input_text, state, attempt_count, max_attempts, lease_token, deadline_at)
         VALUES ($1, 'alice', 'race-key', $2, 'x', 'QUEUED', 0, 1, 0, NOW());`,
        [otherId, 'b'.repeat(64)],
      ),
    ).rejects.toThrow();
  });

  it('enforces the per-owner active and daily limits', async () => {
    for (const k of ['a', 'b', 'c']) expect((await submit('alice', k)).kind).toBe('CREATED');
    expect((await submit('alice', 'd')).kind).toBe('ACTIVE_LIMIT');
    expect((await submit('bob', 'a')).kind).toBe('CREATED');

    const tight = await jobs.submit({
      ownerId: 'bob',
      investigationId: crypto.randomUUID(),
      idempotencyKey: 'tight',
      inputText: 'x',
      maxAttempts: 1,
      deadlineAt: at(60_000),
      now: T0,
      maxActivePerOwner: 10,
      maxDailyAttemptsPerOwner: 1,
    });
    expect(tight.kind).toBe('DAILY_LIMIT');
  });

  it('claims each job at most once under concurrent claimers', async () => {
    const created = await submit('alice', 'only');
    expect(created.kind).toBe('CREATED');
    const outcomes = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        jobs.claimNext(claimInput(T0, { workerId: `w${i}`, maxRunning: 10 })),
      ),
    );
    const claimed = outcomes.filter((o) => o.kind === 'CLAIMED');
    expect(claimed).toHaveLength(1);
    const ledger = await ctx.client.query<{ n: number }>(
      'SELECT COUNT(*) AS n FROM provider_dispatch_ledger;',
    );
    expect(Number(ledger.rows[0]!.n)).toBe(1);
  });

  it('spreads several jobs across concurrent claimers without double claims', async () => {
    for (const k of ['j1', 'j2', 'j3']) await submit('alice', k);
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        jobs.claimNext(claimInput(T0, { workerId: `w${i}`, maxRunning: 8 })),
      ),
    );
    const ids = outcomes.flatMap((o) => (o.kind === 'CLAIMED' ? [o.job.investigationId] : []));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(3);
  });

  it('never exceeds maxRunning or the global allowance under truly concurrent claimers', async (testCtx) => {
    // The emulator is single-threaded; this needs real concurrent transactions.
    if (!ctx.isRealPostgres) testCtx.skip();
    for (let i = 0; i < 6; i++) await submit(i % 2 ? 'alice' : 'bob', `cc-${i}`);
    const capacity = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        jobs.claimNext(claimInput(T0, { workerId: `w${i}`, maxRunning: 2 })),
      ),
    );
    expect(capacity.filter((o) => o.kind === 'CLAIMED')).toHaveLength(2);

    const allowance = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        jobs.claimNext(
          claimInput(at(1000), { workerId: `v${i}`, maxRunning: 50, globalDailyAttemptLimit: 3 }),
        ),
      ),
    );
    // Two attempts already used; only one more may be admitted, the rest fail without dispatch.
    expect(allowance.filter((o) => o.kind === 'CLAIMED')).toHaveLength(1);
    const ledger = await ctx.client.query<{ n: string }>(
      'SELECT COUNT(*) AS n FROM provider_dispatch_ledger;',
    );
    expect(Number(ledger.rows[0]!.n)).toBe(3);
  });

  it('bounds concurrency: no claim while maxRunning leases are live', async () => {
    await submit('alice', 'j1');
    await submit('alice', 'j2');
    expect((await jobs.claimNext(claimInput(T0))).kind).toBe('CLAIMED');
    expect((await jobs.claimNext(claimInput(at(1000)))).kind).toBe('AT_CAPACITY');
  });

  it('records dispatch intent at full reservation before the attempt runs', async () => {
    await submit('alice', 'j1');
    const out = await jobs.claimNext(claimInput(T0));
    expect(out.kind).toBe('CLAIMED');
    if (out.kind !== 'CLAIMED') return;
    expect(out.job.inputText).toContain('Eiffel');
    const row = await ctx.client.query<{
      outcome: string;
      reserved_model_requests: number;
      accounted_model_requests: number;
      lease_token: number;
    }>(
      'SELECT outcome, reserved_model_requests, accounted_model_requests, lease_token FROM provider_dispatch_ledger WHERE id = $1;',
      [out.job.ledgerEntryId],
    );
    expect(row.rows[0]).toMatchObject({
      outcome: 'DISPATCHED',
      reserved_model_requests: 14,
      accounted_model_requests: 14,
    });
    expect(Number(row.rows[0]!.lease_token)).toBe(out.job.leaseToken);
  });

  it('extends the lease on heartbeat and rejects a stale lease token', async () => {
    await submit('alice', 'j1');
    const out = await jobs.claimNext(claimInput(T0));
    if (out.kind !== 'CLAIMED') throw new Error('expected claim');
    const hb = await jobs.heartbeat({
      investigationId: out.job.investigationId,
      leaseToken: out.job.leaseToken,
      now: at(10_000),
      leaseMs: 30_000,
      currentStage: 'SOURCE_DISCOVERY',
      stageProgress: [
        { stage: 'INPUT_INGESTION', status: 'COMPLETED', startedAt: T0.toISOString() },
      ],
    });
    expect(hb).toEqual({ ok: true, cancelRequested: false });
    const job = await jobs.findForOwner('alice', out.job.investigationId);
    expect(job?.leaseExpiresAt).toBe(at(40_000).toISOString());
    expect(job?.currentStage).toBe('SOURCE_DISCOVERY');
    expect(job?.stageProgress).toHaveLength(1);

    const stale = await jobs.heartbeat({
      investigationId: out.job.investigationId,
      leaseToken: out.job.leaseToken + 7,
      now: at(11_000),
      leaseMs: 30_000,
    });
    expect(stale.ok).toBe(false);
  });

  it('recovers a crashed attempt, retries once, then marks the job INTERRUPTED', async () => {
    await submit('alice', 'j1');
    const first = await jobs.claimNext(claimInput(T0));
    if (first.kind !== 'CLAIMED') throw new Error('expected claim');

    // Worker crashes: no heartbeat. Lease expires at T0+30s.
    const notYet = await jobs.recoverStale(at(29_000));
    expect(notYet.requeued).toHaveLength(0);
    const rec1 = await jobs.recoverStale(at(31_000));
    expect(rec1.requeued).toEqual([first.job.investigationId]);

    const second = await jobs.claimNext(claimInput(at(32_000), { workerId: 'worker-b' }));
    if (second.kind !== 'CLAIMED') throw new Error('expected second claim');
    expect(second.job.attemptCount).toBe(2);
    expect(second.job.leaseToken).toBe(first.job.leaseToken + 1);

    // The first worker wakes up and tries to finish: fenced out.
    const staleCompletion = await ctx.client.transaction((s) =>
      jobs.completeAttempt(s, {
        investigationId: first.job.investigationId,
        leaseToken: first.job.leaseToken,
        state: 'COMPLETED',
        errorCode: null,
        now: at(33_000),
        stageProgress: [],
      }),
    );
    expect(staleCompletion).toBe(false);

    const rec2 = await jobs.recoverStale(at(63_000));
    expect(rec2.interrupted).toEqual([first.job.investigationId]);
    const job = await jobs.findForOwner('alice', first.job.investigationId);
    expect(job?.state).toBe('INTERRUPTED');
    expect(job?.errorCode).toBe('LEASE_EXPIRED');
    expect(job?.finishedAt).not.toBeNull();

    // Both uncertain attempts stay accounted at full reservation.
    const usage = await jobs.usageForOwner('alice', at(64_000));
    expect(usage).toEqual({ attempts: 2, uncertainAttempts: 2, accountedModelRequests: 28 });
    expect((await jobs.claimNext(claimInput(at(65_000)))).kind).toBe('NONE');
  });

  it('settles the ledger with observed counts after a fenced completion', async () => {
    await submit('alice', 'j1');
    const out = await jobs.claimNext(claimInput(T0));
    if (out.kind !== 'CLAIMED') throw new Error('expected claim');
    await ctx.client.transaction(async (s) => {
      const ok = await jobs.completeAttempt(s, {
        investigationId: out.job.investigationId,
        leaseToken: out.job.leaseToken,
        state: 'PARTIAL_FAILURE',
        errorCode: null,
        now: at(5_000),
        stageProgress: [
          { stage: 'INPUT_INGESTION', status: 'COMPLETED', startedAt: T0.toISOString() },
        ],
      });
      expect(ok).toBe(true);
      await jobs.settleLedger(s, {
        ledgerEntryId: out.job.ledgerEntryId,
        observedModelRequests: 6,
        observedSearchRequests: 3,
        now: at(5_000),
      });
    });
    const usage = await jobs.usageForOwner('alice', at(6_000));
    expect(usage).toEqual({ attempts: 1, uncertainAttempts: 0, accountedModelRequests: 6 });
    const job = await jobs.findForOwner('alice', out.job.investigationId);
    expect(job?.state).toBe('PARTIAL_FAILURE');
    expect(job?.leaseOwner).toBeNull();
    // Terminal states are final: recovery and claiming leave the job alone.
    await jobs.recoverStale(at(120_000));
    expect((await jobs.findForOwner('alice', out.job.investigationId))?.state).toBe(
      'PARTIAL_FAILURE',
    );
  });

  it('cancels queued jobs immediately and flags running jobs for their worker', async () => {
    const q = await submit('alice', 'queued');
    const r = await submit('alice', 'running');
    if (q.kind !== 'CREATED' || r.kind !== 'CREATED') throw new Error('expected created');
    // Claim the oldest (queued one) first, then cancel the other while queued.
    const claimed = await jobs.claimNext(claimInput(T0));
    if (claimed.kind !== 'CLAIMED') throw new Error('expected claim');
    const runningId = claimed.job.investigationId;
    const queuedId =
      runningId === q.job.investigationId ? r.job.investigationId : q.job.investigationId;

    expect(
      await jobs.requestCancel({ ownerId: 'alice', investigationId: queuedId, now: at(1) }),
    ).toEqual({
      state: 'CANCELLED',
      cancelRequested: true,
    });
    expect(
      await jobs.requestCancel({ ownerId: 'alice', investigationId: runningId, now: at(2) }),
    ).toEqual({ state: 'RUNNING', cancelRequested: true });

    const hb = await jobs.heartbeat({
      investigationId: runningId,
      leaseToken: claimed.job.leaseToken,
      now: at(3),
      leaseMs: 30_000,
    });
    expect(hb).toEqual({ ok: true, cancelRequested: true });

    // If the worker dies with cancellation pending, recovery cancels rather than retries.
    const rec = await jobs.recoverStale(at(40_000));
    expect(rec.cancelled).toEqual([runningId]);
    expect((await jobs.findForOwner('alice', runningId))?.state).toBe('CANCELLED');
  });

  it('never lets another owner read, list or cancel a job', async () => {
    const out = await submit('alice', 'private');
    if (out.kind !== 'CREATED') throw new Error('expected created');
    const id = out.job.investigationId;
    expect(await jobs.findForOwner('bob', id)).toBeNull();
    expect(
      await jobs.requestCancel({ ownerId: 'bob', investigationId: id, now: at(1) }),
    ).toBeNull();
    expect(await jobs.listForOwner('bob', { limit: 50 })).toHaveLength(0);
    expect((await jobs.findForOwner('alice', id))?.state).toBe('QUEUED');
    const listed = await jobs.listForOwner('alice', { limit: 50 });
    expect(listed.map((j) => j.investigationId)).toEqual([id]);
  });

  it('fails queued jobs whose deadline passed', async () => {
    const out = await submit('alice', 'slow');
    if (out.kind !== 'CREATED') throw new Error('expected created');
    const rec = await jobs.recoverStale(at(16 * 60_000));
    expect(rec.expiredQueued).toEqual([out.job.investigationId]);
    const job = await jobs.findForOwner('alice', out.job.investigationId);
    expect(job?.state).toBe('FAILED');
    expect(job?.errorCode).toBe('QUEUE_DEADLINE_EXCEEDED');
  });

  it('fails a job instead of running it when the durable global allowance is spent', async () => {
    await submit('alice', 'j1');
    await submit('bob', 'j2');
    const first = await jobs.claimNext(
      claimInput(T0, { globalDailyAttemptLimit: 1, maxRunning: 5 }),
    );
    expect(first.kind).toBe('CLAIMED');
    const second = await jobs.claimNext(
      claimInput(at(1000), { globalDailyAttemptLimit: 1, maxRunning: 5 }),
    );
    expect(second.kind).toBe('ALLOWANCE_EXHAUSTED');
    if (second.kind !== 'ALLOWANCE_EXHAUSTED') return;
    const row = await ctx.client.query<{ state: string; error_code: string }>(
      'SELECT state, error_code FROM investigation_jobs WHERE investigation_id = $1;',
      [second.failedInvestigationId],
    );
    expect(row.rows[0]).toEqual({ state: 'FAILED', error_code: 'GLOBAL_ALLOWANCE_EXHAUSTED' });
    // No ledger row was written for the job that did not run.
    const ledger = await ctx.client.query<{ n: number }>(
      'SELECT COUNT(*) AS n FROM provider_dispatch_ledger WHERE investigation_id = $1;',
      [second.failedInvestigationId],
    );
    expect(Number(ledger.rows[0]!.n)).toBe(0);
  });

  it('rejects invalid job rows at the database level', async () => {
    const out = await submit('alice', 'j1');
    if (out.kind !== 'CREATED') throw new Error('expected created');
    await expect(
      ctx.client.query(
        `UPDATE investigation_jobs SET state = 'DONE' WHERE investigation_id = $1;`,
        [out.job.investigationId],
      ),
    ).rejects.toThrow();
    // RUNNING without a lease is not representable.
    await expect(
      ctx.client.query(
        `UPDATE investigation_jobs SET state = 'RUNNING' WHERE investigation_id = $1;`,
        [out.job.investigationId],
      ),
    ).rejects.toThrow();
    // A job cannot point at an investigation owned by someone else.
    await expect(
      ctx.client.query(
        `INSERT INTO investigation_jobs (investigation_id, owner_id, idempotency_key, request_fingerprint,
           input_text, state, attempt_count, max_attempts, lease_token, deadline_at)
         VALUES ($1, 'bob', 'steal', $2, 'x', 'QUEUED', 0, 1, 0, NOW());`,
        [out.job.investigationId, 'a'.repeat(64)],
      ),
    ).rejects.toThrow();
  });
});
