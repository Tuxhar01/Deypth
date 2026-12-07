import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PgWorkspaceRepository } from '@ghostwriter/db';
import { setSessionResolverForTesting, type AuthenticatedPrincipal } from '../src/lib/auth/session';
import { setDatabaseClientForTesting } from '../src/lib/db-client';
import { resetConcurrencyForTesting } from '../src/lib/investigation-service';
import { JobRunner, type JobRunnerConfig } from '../src/lib/jobs/job-runner';
import {
  addDossierItem,
  createDossier,
  createShare,
  deleteDossier,
  deleteInvestigation,
  executeWorkspaceAttempt,
  exportLibraryItem,
  getDossier,
  getInvestigationReport,
  getInvestigationVersions,
  listDossiers,
  listInvestigations,
  listLibrary,
  removeDossierItem,
  renameDossier,
  renameLibraryItem,
  rerunInvestigation,
  setBackgroundSchedulerForTesting,
  setInvestigationSaved,
  setJobRunnerForTesting,
  submitInvestigation,
  submitReview,
  type ServiceResponse,
} from '../src/lib/jobs/workspace-service';
import { reviewReservation } from '../src/lib/review-service';
import { VERSION_DIFF_NOTICE } from '../src/lib/version-diff';
import {
  applyEnv,
  AUTH_TEST_ENV,
  SUPPORT_QUOTE,
  SOURCE_2_SNAPSHOT,
  SOURCE_2_URL,
  WEBB_STATEMENT,
  createFixturePipeline,
  createWorkspaceDb,
  type WorkspaceDb,
} from './helpers/phase6-fixtures';

const ORIGIN = 'http://localhost:3000';
const NOW = Date.now();
const principal = (userId: string): AuthenticatedPrincipal => ({
  userId,
  sessionId: `sess-${userId}`,
  sessionCreatedAt: new Date(NOW - 60_000).toISOString(),
  sessionExpiresAt: new Date(NOW + 86_400_000).toISOString(),
  email: `${userId}@example.test`,
  name: userId,
  isAllowed: true,
});
const SESSIONS: Record<string, AuthenticatedPrincipal> = {
  'valid-alice': principal('alice'),
  'valid-bob': principal('bob'),
};
const resolver = async (headers: Headers) => {
  const m = (headers.get('cookie') ?? '').match(/deypth\.session_token=([^;]+)/);
  return m ? (SESSIONS[m[1]!] ?? null) : null;
};
function headersFor(session: string | null, extra: Record<string, string> = {}): Headers {
  const h = new Headers({ origin: ORIGIN, 'content-type': 'application/json', ...extra });
  if (session) h.set('cookie', `deypth.session_token=${session}`);
  return h;
}
const body = <T>(res: ServiceResponse) => res.body as T;
type Item = {
  id: string;
  module: string;
  title: string | null;
  savedAt: string | null;
  versionOf: string | null;
};

describe('Phase 11: unified workspace, dossiers, reruns and export', () => {
  let db: WorkspaceDb;
  let restoreEnv: () => void;
  let pending: Promise<void>[];
  const config: JobRunnerConfig = {
    leaseMs: 2_000,
    heartbeatMs: 20,
    maxRunning: 1,
    globalDailyAttemptLimit: 100,
    reservedModelRequests: 14,
    reservedReviewModelRequests: reviewReservation(),
    attemptDeadlineMs: 60_000,
    retention: {
      unsavedRetentionDays: 7,
      legacyRetentionDays: 7,
      ledgerRetentionDays: 35,
      shareRetentionDays: 30,
    },
    purgeIntervalMs: 60 * 60_000,
  };
  const drained = async () => {
    while (pending.length > 0) await Promise.all(pending.splice(0));
  };
  const investigate = async (text: string, key: string, session = 'valid-alice') => {
    const res = await submitInvestigation({
      method: 'POST',
      headers: headersFor(session, { 'idempotency-key': key }),
      rawBody: JSON.stringify({ text }),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    await drained();
    return body<{ investigationId: string }>(res).investigationId;
  };
  const save = (id: string, saved = true, session = 'valid-alice') =>
    setInvestigationSaved({ method: 'POST', headers: headersFor(session), id, saved });
  const library = async (q: Record<string, string> = {}, session = 'valid-alice') =>
    listLibrary({ headers: headersFor(session), query: new URLSearchParams(q) });
  const items = async (q: Record<string, string> = {}) =>
    body<{ items: Item[]; nextOffset: number | null }>(await library(q));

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
    setJobRunnerForTesting(
      new JobRunner({
        client: db.client,
        config,
        acquireSlot: () => true,
        releaseSlot: () => undefined,
        executeAttempt: (job, ctx) =>
          executeWorkspaceAttempt(db.client, job, ctx, {
            pipeline: createFixturePipeline('complete'),
          }),
        workerId: 'phase11-test-worker',
      }),
    );
  });

  afterEach(async () => {
    await drained();
    setJobRunnerForTesting(undefined);
    setBackgroundSchedulerForTesting(null);
    setSessionResolverForTesting(null);
    setDatabaseClientForTesting(null);
    await db.cleanup();
    restoreEnv();
    vi.restoreAllMocks();
  });

  it('lists every module in one history with search, filters, rename and pagination', async () => {
    const a = await investigate(WEBB_STATEMENT, 'inv-key-0001');
    const b = await investigate(`${WEBB_STATEMENT} It was a joint mission.`, 'inv-key-0002');
    const review = await submitReview({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'rev-key-0001' }),
      rawBody: JSON.stringify({ ingestion: { kind: 'TEXT', text: WEBB_STATEMENT } }),
    });
    expect(review.status).toBe(202);
    const reviewId = body<{ reviewId: string }>(review).reviewId;
    await drained();
    const all = await items();
    expect(all.items.map((i) => i.id)).toEqual([reviewId, b, a]);
    expect(all.items.map((i) => i.module)).toEqual(['REVIEW', 'INVESTIGATION', 'INVESTIGATION']);
    expect((await items({ module: 'REVIEW' })).items.map((i) => i.id)).toEqual([reviewId]);
    expect((await items({ state: 'COMPLETED', module: 'INVESTIGATION' })).items).toHaveLength(2);
    expect((await items({ q: 'joint mission' })).items.map((i) => i.id)).toEqual([b]);
    // LIKE wildcards are matched literally, never as patterns.
    expect((await items({ q: '%' })).items).toHaveLength(3);
    expect((await items({ q: 'zz_%_zz' })).items).toHaveLength(0);
    expect(
      (
        await renameLibraryItem({
          method: 'PATCH',
          headers: headersFor('valid-alice'),
          id: a,
          rawBody: JSON.stringify({ title: 'Webb launch check' }),
        })
      ).status,
    ).toBe(200);
    expect((await items({ q: 'launch check' })).items.map((i) => i.id)).toEqual([a]);
    await save(a);
    expect((await items({ saved: 'true' })).items.map((i) => i.id)).toEqual([a]);
    expect((await items({ saved: 'false' })).items).toHaveLength(2);
    const page1 = await items({ limit: '2' });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextOffset).toBe(2);
    const page2 = await items({ limit: '2', offset: '2' });
    expect(page2.items.map((i) => i.id)).toEqual([a]);
    expect(page2.nextOffset).toBeNull();
    expect((await items({ from: new Date(Date.now() + 60_000).toISOString() })).items).toHaveLength(
      0,
    );
    expect((await library({ module: 'CHALLENGE' })).status).toBe(400);
    expect((await library({ from: 'not-a-date' })).status).toBe(400);
    // Tenancy: Bob sees nothing and cannot rename.
    expect(body<{ items: Item[] }>(await library({}, 'valid-bob')).items).toHaveLength(0);
    expect(
      (
        await renameLibraryItem({
          method: 'PATCH',
          headers: headersFor('valid-bob'),
          id: a,
          rawBody: JSON.stringify({ title: 'x' }),
        })
      ).status,
    ).toBe(404);
  });

  it('dossiers hold saved reports, isolate tenants and never delete reports', async () => {
    const a = await investigate(WEBB_STATEMENT, 'inv-key-0011');
    const b = await investigate(`${WEBB_STATEMENT} Again.`, 'inv-key-0012');
    const created = await createDossier({
      method: 'POST',
      headers: headersFor('valid-alice'),
      rawBody: JSON.stringify({ name: 'Space desk' }),
    });
    expect(created.status).toBe(201);
    const dossierId = body<{ id: string }>(created).id;
    const add = (id: string, session = 'valid-alice', dossier = dossierId) =>
      addDossierItem({
        method: 'POST',
        headers: headersFor(session),
        id: dossier,
        rawBody: JSON.stringify({ investigationId: id }),
      });
    expect((await add(a)).status).toBe(409); // not saved
    await save(a);
    await save(b);
    expect((await add(a)).status).toBe(201);
    expect((await add(a)).status).toBe(201); // idempotent
    expect((await add(b)).status).toBe(201);
    const got = body<{ dossier: { itemCount: number }; items: Item[] }>(
      await getDossier({ headers: headersFor('valid-alice'), id: dossierId }),
    );
    expect(got.dossier.itemCount).toBe(2);
    expect(new Set(got.items.map((i) => i.id))).toEqual(new Set([a, b]));
    // Bob can neither see nor change Alice's dossier, nor add his own report to it.
    const bobReport = await investigate(WEBB_STATEMENT, 'bob-key-0001', 'valid-bob');
    await save(bobReport, true, 'valid-bob');
    expect((await getDossier({ headers: headersFor('valid-bob'), id: dossierId })).status).toBe(
      404,
    );
    expect((await add(bobReport, 'valid-bob')).status).toBe(404);
    expect((await add(bobReport)).status).toBe(404);
    expect(
      (await deleteDossier({ method: 'DELETE', headers: headersFor('valid-bob'), id: dossierId }))
        .status,
    ).toBe(404);
    expect(
      (
        await renameDossier({
          method: 'PATCH',
          headers: headersFor('valid-alice'),
          id: dossierId,
          rawBody: JSON.stringify({ name: 'Space desk 2' }),
        })
      ).status,
    ).toBe(200);
    // Removing an item keeps the report.
    expect(
      (
        await removeDossierItem({
          method: 'DELETE',
          headers: headersFor('valid-alice'),
          id: dossierId,
          investigationId: b,
        })
      ).status,
    ).toBe(200);
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-alice'), id: b })).status,
    ).toBe(200);
    // Deleting a report removes it from the dossier.
    await add(b);
    await deleteInvestigation({ method: 'DELETE', headers: headersFor('valid-alice'), id: b });
    const afterDelete = body<{ items: Item[] }>(
      await getDossier({ headers: headersFor('valid-alice'), id: dossierId }),
    );
    expect(afterDelete.items.map((i) => i.id)).toEqual([a]);
    // Deleting the dossier keeps every report.
    expect(
      (await deleteDossier({ method: 'DELETE', headers: headersFor('valid-alice'), id: dossierId }))
        .status,
    ).toBe(200);
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-alice'), id: a })).status,
    ).toBe(200);
    expect(
      body<{ items: unknown[] }>(await listDossiers({ headers: headersFor('valid-alice') })).items,
    ).toHaveLength(0);
  });

  it('retention: an unsaved report expires and leaves no dossier membership behind', async () => {
    const a = await investigate(WEBB_STATEMENT, 'inv-key-0021');
    await save(a);
    const dossierId = body<{ id: string }>(
      await createDossier({
        method: 'POST',
        headers: headersFor('valid-alice'),
        rawBody: JSON.stringify({ name: 'Archive' }),
      }),
    ).id;
    await addDossierItem({
      method: 'POST',
      headers: headersFor('valid-alice'),
      id: dossierId,
      rawBody: JSON.stringify({ investigationId: a }),
    });
    // A saved member is kept by the purge.
    await db.client.query(`UPDATE investigations SET created_at = $2 WHERE id = $1;`, [
      a,
      new Date(Date.now() - 30 * 86_400_000).toISOString(),
    ]);
    const policy = config.retention;
    await new PgWorkspaceRepository(db.client).purgeExpired(new Date(), policy);
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-alice'), id: a })).status,
    ).toBe(200);
    // Unsaving makes it expire as usual; the membership goes with it.
    await save(a, false);
    await new PgWorkspaceRepository(db.client).purgeExpired(new Date(), policy);
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-alice'), id: a })).status,
    ).toBe(404);
    expect((await db.client.query('SELECT 1 FROM dossier_items;')).rows).toHaveLength(0);
    expect((await db.client.query('SELECT 1 FROM dossiers;')).rows).toHaveLength(1);
  });

  it('reruns a saved investigation as a linked version, keeps the original and accounts quota', async () => {
    const a = await investigate(WEBB_STATEMENT, 'inv-key-0031');
    const rerun = (id: string, key: string, session = 'valid-alice') =>
      rerunInvestigation({
        method: 'POST',
        headers: headersFor(session, { 'idempotency-key': key }),
        id,
      });
    expect((await rerun(a, 'rerun-key-01')).status).toBe(409); // not saved
    await save(a);
    const before = body<unknown>(
      await getInvestigationReport({ headers: headersFor('valid-alice'), id: a }),
    );
    expect((await rerun(a, 'rerun-key-01', 'valid-bob')).status).toBe(404);
    const queued = await rerun(a, 'rerun-key-02');
    expect(queued.status).toBe(202);
    const versionId = body<{ versionId: string }>(queued).versionId;
    // Replaying the request creates nothing new.
    expect(body<{ versionId: string }>(await rerun(a, 'rerun-key-02')).versionId).toBe(versionId);
    await drained();
    // The original report is unchanged; the rerun is its own report.
    expect(
      body<unknown>(await getInvestigationReport({ headers: headersFor('valid-alice'), id: a })),
    ).toEqual(before);
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-alice'), id: versionId })).status,
    ).toBe(200);
    const versions = body<{
      originalInvestigationId: string;
      versions: Array<{ id: string }>;
      comparedVersionId: string;
      diff: {
        matchedClaims: Array<{ before: string; after: string; changed: boolean }>;
        unmatchedOriginal: string[];
        notice: string;
      };
    }>(await getInvestigationVersions({ headers: headersFor('valid-alice'), id: a }));
    expect(versions.versions.map((v) => v.id)).toEqual([versionId]);
    expect(versions.comparedVersionId).toBe(versionId);
    expect(versions.diff.matchedClaims).toHaveLength(1);
    expect(versions.diff.matchedClaims[0]!.changed).toBe(false);
    expect(versions.diff.notice).toBe(VERSION_DIFF_NOTICE);
    // Opening the version shows the same family; a rerun of a version reruns the original.
    const fromVersion = body<{ originalInvestigationId: string }>(
      await getInvestigationVersions({ headers: headersFor('valid-alice'), id: versionId }),
    );
    expect(fromVersion.originalInvestigationId).toBe(a);
    const lib = await items({ module: 'INVESTIGATION' });
    expect(lib.items.find((i) => i.id === versionId)!.versionOf).toBe(a);
    // Quota: each run is one accounted attempt with the normal reservation.
    const ledger = await db.client.query<{ investigation_id: string }>(
      'SELECT investigation_id FROM provider_dispatch_ledger WHERE owner_id = $1;',
      ['alice'],
    );
    expect(ledger.rows.map((r) => r.investigation_id).sort()).toEqual([a, versionId].sort());
    // The daily allowance applies to reruns.
    const restore = applyEnv({ WORKSPACE_DAILY_ATTEMPTS_PER_USER: '2' });
    try {
      const blocked = await rerun(a, 'rerun-key-03');
      expect(blocked.status).toBe(429);
      expect(body<{ error: string }>(blocked).error).toBe('DAILY_ALLOWANCE_EXHAUSTED');
    } finally {
      restore();
    }
    // Reruns are listed with their original, and a version is not hidden from history.
    expect(
      body<{ items: unknown[] }>(await listInvestigations({ headers: headersFor('valid-alice') }))
        .items,
    ).toHaveLength(2);
  });

  it('exports findings, citations, sources and coverage without private data, owner-only', async () => {
    const a = await investigate(WEBB_STATEMENT, 'inv-key-0041');
    const md = await exportLibraryItem({ headers: headersFor('valid-alice'), id: a, format: 'md' });
    expect(md.status).toBe(200);
    expect(md.headers?.['Content-Type']).toMatch(/text\/markdown/);
    const text = md.body as string;
    expect(text).toContain(WEBB_STATEMENT);
    expect(text).toContain(SUPPORT_QUOTE);
    expect(text).toContain(SOURCE_2_URL);
    expect(text).toMatch(/Exported: \d{4}-/);
    expect(text).toMatch(/Report generated: \d{4}-/);
    expect(text).toContain('## Coverage and limitations');
    const report = body<{
      sources: Array<{ snapshotHashSha256: string; id: string }>;
      citations: Array<{ id: string; spanHashSha256: string }>;
      requestId: string;
    }>(await getInvestigationReport({ headers: headersFor('valid-alice'), id: a }));
    // No snapshot text beyond the verified quotation, no hashes, ids or request metadata.
    // The fixture snapshot's first line doubles as the source title (exported); the snapshot
    // body itself is never exported.
    expect(text).not.toContain(SOURCE_2_SNAPSHOT);
    expect(text).not.toContain(report.sources[0]!.snapshotHashSha256);
    expect(text).not.toContain(report.citations[0]!.spanHashSha256);
    expect(text).not.toContain(report.citations[0]!.id);
    expect(text).not.toContain(report.requestId);
    expect(text).not.toContain(a);
    expect(text).not.toMatch(/accessToken|modelProvenance|gemini/i);
    const html = await exportLibraryItem({
      headers: headersFor('valid-alice'),
      id: a,
      format: 'html',
    });
    expect(html.headers?.['Content-Type']).toMatch(/text\/html/);
    expect(html.headers?.['Content-Security-Policy']).toContain("default-src 'none'");
    expect(html.body as string).toContain('<h1>');
    expect(
      (await exportLibraryItem({ headers: headersFor('valid-bob'), id: a, format: 'md' })).status,
    ).toBe(404);
    expect(
      (await exportLibraryItem({ headers: headersFor('valid-alice'), id: a, format: 'pdf' }))
        .status,
    ).toBe(400);
    // A hostile title is escaped in HTML.
    await renameLibraryItem({
      method: 'PATCH',
      headers: headersFor('valid-alice'),
      id: a,
      rawBody: JSON.stringify({ title: '<script>alert(1)</script>' }),
    });
    const hostile = (
      await exportLibraryItem({ headers: headersFor('valid-alice'), id: a, format: 'html' })
    ).body as string;
    expect(hostile).not.toContain('<script>');
    expect(hostile).toContain('&lt;script&gt;');
    // Sharing is unchanged: an investigation can be shared; a review stays private.
    expect(
      (
        await createShare({
          method: 'POST',
          headers: headersFor('valid-alice'),
          id: a,
          rawBody: '{}',
        })
      ).status,
    ).toBe(201);
    const review = await submitReview({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'rev-key-0041' }),
      rawBody: JSON.stringify({ ingestion: { kind: 'TEXT', text: WEBB_STATEMENT } }),
    });
    const reviewId = body<{ reviewId: string }>(review).reviewId;
    await drained();
    expect(
      (
        await createShare({
          method: 'POST',
          headers: headersFor('valid-alice'),
          id: reviewId,
          rawBody: '{}',
        })
      ).status,
    ).not.toBe(201);
    const reviewMd = await exportLibraryItem({
      headers: headersFor('valid-alice'),
      id: reviewId,
      format: 'md',
    });
    expect(reviewMd.status).toBe(200);
    expect(reviewMd.body as string).toContain('Deypth editorial review');
  });
});
