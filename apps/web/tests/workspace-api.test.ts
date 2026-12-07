import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { PgJobRepository } from '@ghostwriter/db';
import { InvestigationResponseSchema, type InvestigationResponse } from '../src/lib/api-types';
import { setSessionResolverForTesting, type AuthenticatedPrincipal } from '../src/lib/auth/session';
import { setDatabaseClientForTesting } from '../src/lib/db-client';
import {
  resetConcurrencyForTesting,
  runInvestigationAttempt,
} from '../src/lib/investigation-service';
import { JobRunner, type JobRunnerConfig } from '../src/lib/jobs/job-runner';
import {
  cancelInvestigation,
  createShare,
  deleteAccount,
  deleteInvestigation,
  getAccount,
  getInvestigationReport,
  getInvestigationStatus,
  getSharedReport,
  listInvestigations,
  listShares,
  revokeShare,
  setBackgroundSchedulerForTesting,
  setInvestigationSaved,
  setJobRunnerForTesting,
  submitInvestigation,
  type ServiceResponse,
} from '../src/lib/jobs/workspace-service';
import { GET as getStatusRoute } from '../src/app/api/workspace/investigations/[id]/route';
import { POST as submitRoute } from '../src/app/api/workspace/investigations/route';
import {
  applyEnv,
  AUTH_TEST_ENV,
  createFixturePipeline,
  createWorkspaceDb,
  WEBB_STATEMENT,
  type FixtureOutcome,
  type WorkspaceDb,
} from './helpers/phase6-fixtures';

const ORIGIN = 'http://localhost:3000';
const NOW = Date.now();

function principal(userId: string, overrides: Partial<AuthenticatedPrincipal> = {}) {
  return {
    userId,
    sessionId: `sess-${userId}`,
    sessionCreatedAt: new Date(NOW - 60_000).toISOString(),
    sessionExpiresAt: new Date(NOW + 86_400_000).toISOString(),
    email: `${userId}@example.test`,
    name: userId,
    isAllowed: true,
    ...overrides,
  };
}

const SESSIONS: Record<string, AuthenticatedPrincipal> = {
  'valid-alice': principal('alice'),
  'valid-bob': principal('bob'),
  'stale-alice': principal('alice', {
    sessionCreatedAt: new Date(NOW - 3 * 86_400_000).toISOString(),
  }),
  'blocked-carol': principal('carol', { isAllowed: false }),
};

/** Deterministic resolver standing in for the Better Auth cookie lookup. */
const resolver = async (headers: Headers) => {
  const cookie = headers.get('cookie') ?? '';
  const match = cookie.match(/deypth\.session_token=([^;]+)/);
  return match ? (SESSIONS[match[1]!] ?? null) : null;
};

function headersFor(session: string | null, extra: Record<string, string> = {}): Headers {
  const h = new Headers({ origin: ORIGIN, 'content-type': 'application/json', ...extra });
  if (session) h.set('cookie', `deypth.session_token=${session}`);
  return h;
}

const body = <T>(res: ServiceResponse) => res.body as T;

describe('Authenticated workspace API, ownership and durable jobs', () => {
  let db: WorkspaceDb;
  let restoreEnv: () => void;
  let pending: Promise<void>[];
  let outcome: FixtureOutcome;
  let runner: JobRunner;
  const config: JobRunnerConfig = {
    leaseMs: 2_000,
    heartbeatMs: 20,
    maxRunning: 1,
    globalDailyAttemptLimit: 100,
    reservedModelRequests: 14,
    attemptDeadlineMs: 60_000,
    retention: {
      unsavedRetentionDays: 7,
      legacyRetentionDays: 7,
      ledgerRetentionDays: 35,
      shareRetentionDays: 30,
    },
    purgeIntervalMs: 60 * 60_000,
  };

  const makeRunner = (
    overrides: Partial<ConstructorParameters<typeof JobRunner>[0]> = {},
  ): JobRunner =>
    new JobRunner({
      client: db.client,
      config,
      acquireSlot: () => true,
      releaseSlot: () => undefined,
      executeAttempt: (job, ctx) =>
        runInvestigationAttempt({
          text: job.inputText,
          requestId: `test-${job.investigationId}`,
          investigationId: job.investigationId,
          signal: ctx.signal,
          deadlineMs: ctx.deadlineMs,
          onStageEvent: ctx.onStageEvent,
          options: { pipeline: createFixturePipeline(outcome) },
        }),
      workerId: 'test-worker',
      ...overrides,
    });

  const drained = async () => {
    while (pending.length > 0) await Promise.all(pending.splice(0));
  };

  const submit = async (session: string, key: string, text = WEBB_STATEMENT, extra = {}) =>
    submitInvestigation({
      method: 'POST',
      headers: headersFor(session, { 'idempotency-key': key }),
      rawBody: JSON.stringify({ text, ...extra }),
    });

  beforeEach(async () => {
    resetConcurrencyForTesting();
    restoreEnv = applyEnv(AUTH_TEST_ENV);
    db = await createWorkspaceDb();
    setDatabaseClientForTesting(db.client);
    setSessionResolverForTesting(resolver);
    pending = [];
    setBackgroundSchedulerForTesting((task) => {
      pending.push(task());
    });
    outcome = 'complete';
    runner = makeRunner();
    setJobRunnerForTesting(runner);
  });

  afterEach(async () => {
    await drained();
    setJobRunnerForTesting(undefined);
    setBackgroundSchedulerForTesting(null);
    setSessionResolverForTesting(null);
    setDatabaseClientForTesting(null);
    await db.cleanup();
    restoreEnv();
  });

  it('runs a submitted investigation to completion with real persisted stage progress', async () => {
    const res = await submit('valid-alice', 'key-0001');
    expect(res.status).toBe(202);
    const job = body<{ investigationId: string; state: string }>(res);
    expect(job.state).toBe('QUEUED');

    await drained();

    const status = await getInvestigationStatus({
      headers: headersFor('valid-alice'),
      id: job.investigationId,
    });
    const s = body<{
      state: string;
      attemptCount: number;
      reportAvailable: boolean;
      reportStatus: string;
      stages: Array<{ stage: string; status: string }>;
    }>(status);
    expect(s.state).toBe('COMPLETED');
    expect(s.attemptCount).toBe(1);
    expect(s.reportAvailable).toBe(true);
    expect(s.reportStatus).toBe('COMPLETED');
    // Stage names come from the pipeline itself; there are no estimated percentages.
    expect(s.stages.map((x) => x.stage)).toContain('CLAIM_EXTRACTION');
    expect(s.stages.map((x) => x.stage)).toContain('REPORT_RECONSTRUCTION');
    expect(s.stages.every((x) => x.status === 'COMPLETED' || x.status === 'SKIPPED')).toBe(true);
    expect(JSON.stringify(s)).not.toMatch(/percent/i);

    const report = await getInvestigationReport({
      headers: headersFor('valid-alice'),
      id: job.investigationId,
    });
    expect(report.status).toBe(200);
    const doc = body<InvestigationResponse>(report);
    expect(InvestigationResponseSchema.safeParse(doc).success).toBe(true);
    expect(doc.investigationId).toBe(job.investigationId);
    expect(doc.status).toBe('COMPLETED');
    expect(doc.accessToken).toBeUndefined();
    expect(doc.persisted).toBe(true);
    expect(doc.citations.length).toBeGreaterThan(0);
  });

  it('requires a session, rejects forged sessions and blocked accounts', async () => {
    expect((await submit('forged-token', 'key-0002')).status).toBe(401);
    expect((await listInvestigations({ headers: headersFor(null) })).status).toBe(401);
    const blocked = await listInvestigations({ headers: headersFor('blocked-carol') });
    expect(blocked.status).toBe(403);
    expect(body<{ error: string }>(blocked).error).toBe('ACCOUNT_NOT_ALLOWED');
  });

  it('refuses cross-origin mutations (CSRF)', async () => {
    const evil = await submitInvestigation({
      method: 'POST',
      headers: headersFor('valid-alice', {
        origin: 'https://evil.example',
        'idempotency-key': 'key-0003',
      }),
      rawBody: JSON.stringify({ text: WEBB_STATEMENT }),
    });
    expect(evil.status).toBe(403);
    const h = headersFor('valid-alice', { 'idempotency-key': 'key-0004' });
    h.delete('origin');
    const missing = await submitInvestigation({
      method: 'POST',
      headers: h,
      rawBody: JSON.stringify({ text: 'x' }),
    });
    expect(missing.status).toBe(403);
    h.set('sec-fetch-site', 'same-origin');
    const sameSite = await submitInvestigation({
      method: 'POST',
      headers: h,
      rawBody: JSON.stringify({ text: 'x' }),
    });
    expect(sameSite.status).toBe(202);
  });

  it('is idempotent per key and rejects a reused key with a different body', async () => {
    const first = await submit('valid-alice', 'idem-key-1');
    const replay = await submit('valid-alice', 'idem-key-1');
    expect(first.status).toBe(202);
    expect(replay.status).toBe(200);
    expect(body<{ investigationId: string; replayed: boolean }>(replay)).toMatchObject({
      investigationId: body<{ investigationId: string }>(first).investigationId,
      replayed: true,
    });
    expect((await submit('valid-alice', 'idem-key-1', 'Something else')).status).toBe(409);
    expect(
      (
        await submitInvestigation({
          method: 'POST',
          headers: headersFor('valid-alice'),
          rawBody: JSON.stringify({ text: 'x' }),
        })
      ).status,
    ).toBe(400);
  });

  it('ignores a client-supplied owner id', async () => {
    const res = await submit('valid-alice', 'owner-key-1', WEBB_STATEMENT, {
      ownerId: 'bob',
      owner_id: 'bob',
    });
    const id = body<{ investigationId: string }>(res).investigationId;
    const row = await db.client.query<{ owner_id: string }>(
      'SELECT owner_id FROM investigations WHERE id = $1;',
      [id],
    );
    expect(row.rows[0]!.owner_id).toBe('alice');
    expect((await getInvestigationStatus({ headers: headersFor('valid-bob'), id })).status).toBe(
      404,
    );
  });

  it('prevents IDOR: another user sees exactly what a missing id looks like', async () => {
    const res = await submit('valid-alice', 'idor-key-1');
    const id = body<{ investigationId: string }>(res).investigationId;
    await drained();
    const missing = '00000000-0000-4000-8000-000000000123';

    const probes = async (target: string) => [
      await getInvestigationStatus({ headers: headersFor('valid-bob'), id: target }),
      await getInvestigationReport({ headers: headersFor('valid-bob'), id: target }),
      await cancelInvestigation({ method: 'POST', headers: headersFor('valid-bob'), id: target }),
      await listShares({ headers: headersFor('valid-bob'), id: target }),
      await createShare({
        method: 'POST',
        headers: headersFor('valid-bob'),
        id: target,
        rawBody: '',
      }),
      await deleteInvestigation({ method: 'DELETE', headers: headersFor('valid-bob'), id: target }),
    ];
    const foreign = await probes(id);
    const absent = await probes(missing);
    expect(foreign.map((r) => [r.status, r.body])).toEqual(absent.map((r) => [r.status, r.body]));
    expect(foreign.every((r) => r.status === 404)).toBe(true);

    // Alice's investigation is untouched and Bob's list is empty.
    expect((await getInvestigationReport({ headers: headersFor('valid-alice'), id })).status).toBe(
      200,
    );
    expect(
      body<{ items: unknown[] }>(await listInvestigations({ headers: headersFor('valid-bob') }))
        .items,
    ).toHaveLength(0);
    // Non-UUID ids are also plain 404s.
    expect(
      (await getInvestigationStatus({ headers: headersFor('valid-bob'), id: "1' OR '1'='1" }))
        .status,
    ).toBe(404);
  });

  it('shares a report with an expiring token, serves it by header only, and revokes it', async () => {
    const id = body<{ investigationId: string }>(
      await submit('valid-alice', 'share-key-1'),
    ).investigationId;
    await drained();
    const created = await createShare({
      method: 'POST',
      headers: headersFor('valid-alice'),
      id,
      rawBody: JSON.stringify({ lifetimeDays: 3 }),
    });
    expect(created.status).toBe(201);
    const share = body<{ id: string; token: string; sharePath: string; expiresAt: string }>(
      created,
    );
    expect(share.sharePath).toBe(`/shared#${share.token}`);

    const viaHeader = await getSharedReport({
      headers: new Headers({ 'x-share-token': share.token }),
    });
    expect(viaHeader.status).toBe(200);
    expect(body<InvestigationResponse>(viaHeader).investigationId).toBe(id);
    expect(viaHeader.headers?.['Referrer-Policy']).toBe('no-referrer');
    expect((await getSharedReport({ headers: new Headers() })).status).toBe(404);

    expect(
      (
        await revokeShare({
          method: 'DELETE',
          headers: headersFor('valid-bob'),
          id,
          shareId: share.id,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await revokeShare({
          method: 'DELETE',
          headers: headersFor('valid-alice'),
          id,
          shareId: share.id,
        })
      ).status,
    ).toBe(204);
    expect(
      (await getSharedReport({ headers: new Headers({ 'x-share-token': share.token }) })).status,
    ).toBe(404);
  });

  it('deletes an investigation with its report and shares', async () => {
    const id = body<{ investigationId: string }>(
      await submit('valid-alice', 'del-key-01'),
    ).investigationId;
    await drained();
    const share = body<{ token: string }>(
      await createShare({ method: 'POST', headers: headersFor('valid-alice'), id, rawBody: '' }),
    );
    expect(
      (await deleteInvestigation({ method: 'DELETE', headers: headersFor('valid-alice'), id }))
        .status,
    ).toBe(204);
    expect((await getInvestigationStatus({ headers: headersFor('valid-alice'), id })).status).toBe(
      404,
    );
    expect(
      (await getSharedReport({ headers: new Headers({ 'x-share-token': share.token }) })).status,
    ).toBe(404);
    for (const table of [
      'investigation_reports',
      'citations',
      'evidence_sources',
      'atomic_claims',
    ]) {
      const n = await db.client.query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM ${table} WHERE investigation_id = $1;`,
        [id],
      );
      expect(Number(n.rows[0]!.n), table).toBe(0);
    }
  });

  it('deletes an account only with confirmation and a fresh session', async () => {
    await submit('valid-alice', 'acct-key-1');
    await drained();
    expect(
      (await deleteAccount({ method: 'DELETE', headers: headersFor('valid-alice') })).status,
    ).toBe(400);
    const stale = await deleteAccount({
      method: 'DELETE',
      headers: headersFor('stale-alice', { 'x-confirm-delete': 'DELETE MY ACCOUNT' }),
    });
    expect(stale.status).toBe(403);
    const ok = await deleteAccount({
      method: 'DELETE',
      headers: headersFor('valid-alice', { 'x-confirm-delete': 'DELETE MY ACCOUNT' }),
    });
    expect(ok.status).toBe(200);
    expect(body<{ investigationsDeleted: number }>(ok).investigationsDeleted).toBe(1);
    const users = await db.client.query<{ id: string }>('SELECT id FROM auth_users;');
    expect(users.rows.map((r) => r.id)).toEqual(['bob']);
  });

  it('cancels a running job through the worker heartbeat', async () => {
    let release: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      release = resolve;
    });
    setJobRunnerForTesting(
      makeRunner({
        executeAttempt: (job, ctx) =>
          runInvestigationAttempt({
            text: job.inputText,
            requestId: 'cancel-test',
            investigationId: job.investigationId,
            signal: ctx.signal,
            deadlineMs: ctx.deadlineMs,
            onStageEvent: ctx.onStageEvent,
            options: {
              pipeline: createFixturePipeline('complete', {
                onComparison: async () => {
                  release();
                  await new Promise((r) => setTimeout(r, 400));
                },
              }),
            },
          }),
      }),
    );
    const id = body<{ investigationId: string }>(
      await submit('valid-alice', 'cancel-key-1'),
    ).investigationId;
    await started;
    const cancel = await cancelInvestigation({
      method: 'POST',
      headers: headersFor('valid-alice'),
      id,
    });
    expect(body<{ state: string; cancelRequested: boolean }>(cancel)).toMatchObject({
      state: 'RUNNING',
      cancelRequested: true,
    });
    await drained();
    const s = body<{ state: string }>(
      await getInvestigationStatus({ headers: headersFor('valid-alice'), id }),
    );
    expect(s.state).toBe('CANCELLED');
  });

  it('cancels a queued job immediately', async () => {
    setBackgroundSchedulerForTesting(() => undefined); // keep it queued
    const id = body<{ investigationId: string }>(
      await submit('valid-alice', 'cancel-key-2'),
    ).investigationId;
    const res = await cancelInvestigation({
      method: 'POST',
      headers: headersFor('valid-alice'),
      id,
    });
    expect(body<{ state: string }>(res).state).toBe('CANCELLED');
  });

  it('preserves a partial result as PARTIAL_FAILURE and does not retry it', async () => {
    outcome = 'partial';
    const id = body<{ investigationId: string }>(
      await submit('valid-alice', 'partial-key'),
    ).investigationId;
    await drained();
    const s = body<{ state: string; attemptCount: number; reportStatus: string }>(
      await getInvestigationStatus({ headers: headersFor('valid-alice'), id }),
    );
    expect(s).toMatchObject({
      state: 'PARTIAL_FAILURE',
      attemptCount: 1,
      reportStatus: 'PARTIAL_FAILURE',
    });
    const doc = body<InvestigationResponse>(
      await getInvestigationReport({ headers: headersFor('valid-alice'), id }),
    );
    expect(doc.status).toBe('PARTIAL_FAILURE');
    expect(doc.technicalNotices?.map((n) => n.code)).toContain('PROVIDER_UNAVAILABLE');
  });

  it('records a technical failure as FAILED with no fabricated report and full reservation', async () => {
    outcome = 'failed';
    const id = body<{ investigationId: string }>(
      await submit('valid-alice', 'failed-key'),
    ).investigationId;
    await drained();
    const s = body<{ state: string; errorCode: string; reportAvailable: boolean }>(
      await getInvestigationStatus({ headers: headersFor('valid-alice'), id }),
    );
    expect(s).toMatchObject({
      state: 'FAILED',
      errorCode: 'UPSTREAM_PROVIDER_UNAVAILABLE',
      reportAvailable: false,
    });
    const report = await getInvestigationReport({ headers: headersFor('valid-alice'), id });
    expect(report.status).toBe(409);
    const ledger = await db.client.query<{ outcome: string; accounted_model_requests: number }>(
      'SELECT outcome, accounted_model_requests FROM provider_dispatch_ledger WHERE investigation_id = $1;',
      [id],
    );
    expect(ledger.rows[0]).toEqual({ outcome: 'SETTLED', accounted_model_requests: 14 });
  });

  it('recovers a crashed attempt, retries it, and accounts for both attempts', async () => {
    setBackgroundSchedulerForTesting(() => undefined);
    const id = body<{ investigationId: string }>(
      await submit('valid-alice', 'crash-key-1'),
    ).investigationId;
    // A worker claims the job and dies before doing anything else.
    const jobs = new PgJobRepository(db.client);
    const t0 = new Date();
    const claim = await jobs.claimNext({
      workerId: 'dead-worker',
      now: t0,
      leaseMs: 1_000,
      maxRunning: 1,
      globalDailyAttemptLimit: 100,
      reservedModelRequests: 14,
    });
    expect(claim.kind).toBe('CLAIMED');

    // Later, a request triggers a drain on a healthy worker whose clock is past the lease.
    const later = makeRunner({ clock: () => new Date(t0.getTime() + 5_000) });
    await later.drain();

    const s = body<{ state: string; attemptCount: number }>(
      await getInvestigationStatus({ headers: headersFor('valid-alice'), id }),
    );
    expect(s).toMatchObject({ state: 'COMPLETED', attemptCount: 2 });
    const ledger = await db.client.query<{ attempt_number: number; outcome: string }>(
      'SELECT attempt_number, outcome FROM provider_dispatch_ledger WHERE investigation_id = $1 ORDER BY attempt_number;',
      [id],
    );
    expect(ledger.rows).toEqual([
      { attempt_number: 1, outcome: 'UNCERTAIN' },
      { attempt_number: 2, outcome: 'SETTLED' },
    ]);
    const account = body<{ usage: { attemptsLast24h: number; uncertainAttemptsLast24h: number } }>(
      await getAccount({ headers: headersFor('valid-alice') }),
    );
    expect(account.usage).toMatchObject({ attemptsLast24h: 2, uncertainAttemptsLast24h: 1 });
  });

  it('repeated process restarts cannot repeat inference beyond maxAttempts or reset usage', async () => {
    const restore = applyEnv({
      JOB_MAX_ATTEMPTS: '2',
      WORKSPACE_DAILY_ATTEMPTS_PER_USER: '2',
      WORKSPACE_MAX_ACTIVE_JOBS_PER_USER: '5',
    });
    try {
      setBackgroundSchedulerForTesting(() => undefined);
      const id = body<{ investigationId: string }>(
        await submit('valid-alice', 'restart-key'),
      ).investigationId;
      let executions = 0;
      // Each "process" starts work and is then killed: the attempt never completes.
      const killedProcess = (offsetMs: number) =>
        makeRunner({
          clock: () => new Date(Date.now() + offsetMs),
          executeAttempt: (_job, ctx) => {
            executions++;
            return new Promise((resolve) =>
              ctx.signal.addEventListener(
                'abort',
                () =>
                  resolve({
                    kind: 'ERROR',
                    status: 499,
                    errorCode: 'KILLED',
                    body: { error: 'KILLED', message: 'killed', requestId: 'k' },
                  }),
                { once: true },
              ),
            );
          },
        });
      const running: Promise<void>[] = [];
      const zombies: JobRunner[] = [];
      const jobRow = async () =>
        (
          await db.client.query<{ state: string; lease_token: string }>(
            'SELECT state, lease_token FROM investigation_jobs WHERE investigation_id = $1;',
            [id],
          )
        ).rows[0]!;
      try {
        for (let restart = 0; restart < 5; restart++) {
          // A fresh runner (new process) with a clock past every previous lease.
          const runner = killedProcess(restart * 60_000);
          zombies.push(runner);
          const before = await jobRow();
          // The previous process is never told anything: it is a zombie whose next heartbeat
          // finds its lease gone and stops, writing nothing.
          running.push(runner.drain());
          // Wait until this process has either claimed the job or found nothing to run.
          for (let i = 0; i < 100; i++) {
            const now = await jobRow();
            if (
              now.lease_token !== before.lease_token ||
              !['QUEUED', 'RUNNING'].includes(now.state)
            ) {
              break;
            }
            if (runner.runningCount === 0 && i > 20) break;
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        // One more drain after the last lease expired.
        await makeRunner({ clock: () => new Date(Date.now() + 10 * 60_000) }).drain();
      } finally {
        for (const z of zombies) z.abortAll('TEST_END');
        await Promise.allSettled(running);
      }

      expect(executions).toBe(2);
      const s = body<{ state: string; attemptCount: number }>(
        await getInvestigationStatus({ headers: headersFor('valid-alice'), id }),
      );
      expect(s.attemptCount).toBe(2);
      expect(['INTERRUPTED', 'FAILED']).toContain(s.state);
      const ledger = await db.client.query<{ n: string }>(
        'SELECT COUNT(*) AS n FROM provider_dispatch_ledger WHERE investigation_id = $1;',
        [id],
      );
      expect(Number(ledger.rows[0]!.n)).toBe(2);
      // Usage survives every restart and blocks further submissions.
      const usage = body<{ usage: { attemptsLast24h: number } }>(
        await getAccount({ headers: headersFor('valid-alice') }),
      );
      expect(usage.usage.attemptsLast24h).toBe(2);
      expect((await submit('valid-alice', 'restart-key-2')).status).toBe(429);
    } finally {
      restore();
    }
  });

  it('discards the results of a worker that lost its lease', async () => {
    setBackgroundSchedulerForTesting(() => undefined);
    const id = body<{ investigationId: string }>(
      await submit('valid-alice', 'lease-key-1'),
    ).investigationId;
    const jobs = new PgJobRepository(db.client);
    const staleRunner = makeRunner({
      executeAttempt: async (job, ctx) => {
        // While this worker is busy, its lease is taken over by another worker whose clock is
        // past the lease (as after a stall). A heartbeat racing with this cannot restore the
        // lease beyond that clock, so the takeover is deterministic.
        const later = new Date(Date.now() + 10 * 60_000);
        await jobs.recoverStale(later);
        await jobs.claimNext({
          workerId: 'other-worker',
          now: later,
          leaseMs: 60_000,
          maxRunning: 5,
          globalDailyAttemptLimit: 100,
          reservedModelRequests: 14,
        });
        return runInvestigationAttempt({
          text: job.inputText,
          requestId: 'stale',
          investigationId: job.investigationId,
          signal: ctx.signal,
          deadlineMs: ctx.deadlineMs,
          options: { pipeline: createFixturePipeline('complete') },
        });
      },
    });
    const claimed = await jobs.claimNext({
      workerId: 'test-worker',
      now: new Date(),
      leaseMs: 60_000,
      maxRunning: 1,
      globalDailyAttemptLimit: 100,
      reservedModelRequests: 14,
    });
    if (claimed.kind !== 'CLAIMED') throw new Error('expected claim');
    const disposition = await staleRunner.runClaimed(claimed.job);
    expect(disposition.kind).toBe('LEASE_LOST');
    const report = await db.client.query(
      'SELECT 1 FROM investigation_reports WHERE investigation_id = $1;',
      [id],
    );
    expect(report.rows).toHaveLength(0);
    const s = body<{ state: string; attemptCount: number }>(
      await getInvestigationStatus({ headers: headersFor('valid-alice'), id }),
    );
    expect(s).toMatchObject({ state: 'RUNNING', attemptCount: 2 });
  });

  it('enforces the per-user daily allowance across retries and deletions', async () => {
    const restore = applyEnv({
      WORKSPACE_DAILY_ATTEMPTS_PER_USER: '2',
      WORKSPACE_MAX_ACTIVE_JOBS_PER_USER: '5',
    });
    try {
      const a = body<{ investigationId: string }>(
        await submit('valid-alice', 'quota-key-1'),
      ).investigationId;
      await drained();
      await submit('valid-alice', 'quota-key-2');
      await drained();
      // Deleting a report does not restore quota.
      await deleteInvestigation({ method: 'DELETE', headers: headersFor('valid-alice'), id: a });
      const third = await submit('valid-alice', 'quota-key-3');
      expect(third.status).toBe(429);
      expect(body<{ error: string }>(third).error).toBe('DAILY_ALLOWANCE_EXHAUSTED');
      expect((await submit('valid-bob', 'quota-key-1')).status).toBe(202);
    } finally {
      restore();
    }
  });

  it('saves and unsaves only the caller’s investigations and reports their expiry', async () => {
    const id = body<{ investigationId: string; saved: boolean; expiresAt: string }>(
      await submit('valid-alice', 'save-key-01'),
    );
    expect(id.saved).toBe(false);
    expect(new Date(id.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6.9 * 86_400_000);
    await drained();
    const foreign = await setInvestigationSaved({
      method: 'POST',
      headers: headersFor('valid-bob'),
      id: id.investigationId,
      saved: true,
    });
    expect(foreign.status).toBe(404);
    const saved = await setInvestigationSaved({
      method: 'POST',
      headers: headersFor('valid-alice'),
      id: id.investigationId,
      saved: true,
    });
    expect(body<{ saved: boolean; expiresAt: string | null }>(saved)).toMatchObject({
      saved: true,
      expiresAt: null,
    });
    const status = body<{ saved: boolean; expiresAt: string | null }>(
      await getInvestigationStatus({ headers: headersFor('valid-alice'), id: id.investigationId }),
    );
    expect(status).toMatchObject({ saved: true, expiresAt: null });
    const listed = body<{ items: Array<{ saved: boolean }> }>(
      await listInvestigations({ headers: headersFor('valid-alice') }),
    );
    expect(listed.items[0]!.saved).toBe(true);
    const cross = await setInvestigationSaved({
      method: 'POST',
      headers: headersFor('valid-alice', { origin: 'https://evil.example' }),
      id: id.investigationId,
      saved: false,
    });
    expect(cross.status).toBe(403);
  });

  it('stops an attempt whose lease can no longer be confirmed (no double inference)', async () => {
    setBackgroundSchedulerForTesting(() => undefined);
    const id = body<{ investigationId: string }>(
      await submit('valid-alice', 'hb-fail-key'),
    ).investigationId;
    let failHeartbeats = false;
    const flakyClient = {
      ...db.client,
      query: (sql: string, params?: unknown[]) => {
        if (failHeartbeats && sql.includes('SET heartbeat_at')) {
          return Promise.reject(new Error('connection lost'));
        }
        return db.client.query(sql, params);
      },
      transaction: db.client.transaction.bind(db.client),
      isConnected: db.client.isConnected.bind(db.client),
      close: db.client.close.bind(db.client),
    } as typeof db.client;
    let aborted: unknown = null;
    const flaky = makeRunner({
      client: flakyClient,
      executeAttempt: async (_job, ctx) => {
        failHeartbeats = true;
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve(), { once: true });
          setTimeout(resolve, 5_000);
        });
        aborted = ctx.signal.reason;
        return {
          kind: 'ERROR',
          status: 504,
          errorCode: 'DEADLINE_EXCEEDED',
          body: { error: 'DEADLINE_EXCEEDED', message: 'aborted', requestId: 'x' },
        };
      },
    });
    const claim = await new PgJobRepository(db.client).claimNext({
      workerId: 'test-worker',
      now: new Date(),
      leaseMs: config.leaseMs,
      maxRunning: 1,
      globalDailyAttemptLimit: 100,
      reservedModelRequests: 14,
    });
    if (claim.kind !== 'CLAIMED') throw new Error('expected claim');
    const disposition = await flaky.runClaimed(claim.job);
    expect(aborted).toBe('LEASE_UNCONFIRMED');
    expect(disposition.kind).toBe('LEASE_LOST');
    // The attempt stays accounted at its full reservation until recovery marks it uncertain.
    const ledger = await db.client.query<{ outcome: string; accounted_model_requests: number }>(
      'SELECT outcome, accounted_model_requests FROM provider_dispatch_ledger WHERE investigation_id = $1;',
      [id],
    );
    expect(ledger.rows[0]).toEqual({ outcome: 'DISPATCHED', accounted_model_requests: 14 });
  });

  it('marks every workspace response private and uncacheable', async () => {
    const responses = [
      await submit('valid-alice', 'cache-key-1'),
      await listInvestigations({ headers: headersFor('valid-alice') }),
      await listInvestigations({ headers: headersFor(null) }),
      await getAccount({ headers: headersFor('valid-alice') }),
    ];
    for (const r of responses) {
      expect(r.headers?.['Cache-Control']).toBe('private, no-store, no-cache, must-revalidate');
      expect(r.headers?.['Vary']).toBe('Cookie');
    }
  });

  it('wires the route handlers with the same guards and headers', async () => {
    const req = new NextRequest(`${ORIGIN}/api/workspace/investigations`, {
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'route-key-1' }),
      body: JSON.stringify({ text: WEBB_STATEMENT }),
    });
    const res = await submitRoute(req);
    expect(res.status).toBe(202);
    const { investigationId } = (await res.json()) as { investigationId: string };
    const statusRes = await getStatusRoute(
      new NextRequest(`${ORIGIN}/api/workspace/investigations/${investigationId}`, {
        headers: headersFor('valid-bob'),
      }),
      { params: Promise.resolve({ id: investigationId }) },
    );
    expect(statusRes.status).toBe(404);
    expect(statusRes.headers.get('cache-control')).toContain('no-store');
  });

  it('never logs input text, report content, share tokens or secrets', async () => {
    const lines: string[] = [];
    const capture = (...args: unknown[]) => {
      lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
    const logSpy = vi.spyOn(console, 'log').mockImplementation(capture);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(capture);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(capture);
    try {
      const secretText = 'CONFIDENTIAL-DRAFT-7781 the quarterly figure rose 12 percent';
      const id = body<{ investigationId: string }>(
        await submit('valid-alice', 'log-key-01', secretText),
      ).investigationId;
      await drained();
      outcome = 'failed';
      await submit('valid-alice', 'log-key-02', `${secretText} again`);
      await drained();
      const share = body<{ token: string }>(
        await createShare({ method: 'POST', headers: headersFor('valid-alice'), id, rawBody: '' }),
      );
      await getSharedReport({ headers: new Headers({ 'x-share-token': share.token }) });
      await getSharedReport({ headers: new Headers({ 'x-share-token': 'x'.repeat(43) }) });
      const dump = lines.join('\n');
      expect(lines.length).toBeGreaterThan(0);
      for (const forbidden of [
        'CONFIDENTIAL-DRAFT-7781',
        'quarterly figure',
        share.token,
        AUTH_TEST_ENV['BETTER_AUTH_SECRET']!,
        AUTH_TEST_ENV['GITHUB_CLIENT_SECRET']!,
        'valid-alice',
        'alice@example.test',
        'NASA Launch Coverage',
      ]) {
        expect(dump).not.toContain(forbidden);
      }
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
