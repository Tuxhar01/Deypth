import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewTriageReportSchema, type ReviewTriageReport } from '@ghostwriter/core';
import { InvestigationPipeline } from '@ghostwriter/pipeline';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { setSessionResolverForTesting, type AuthenticatedPrincipal } from '../src/lib/auth/session';
import { setDatabaseClientForTesting } from '../src/lib/db-client';
import { resetConcurrencyForTesting } from '../src/lib/investigation-service';
import { JobRunner, type JobRunnerConfig } from '../src/lib/jobs/job-runner';
import {
  cancelReview,
  deleteReview,
  executeWorkspaceAttempt,
  getInvestigationReport,
  getReview,
  getSubmittedDocument,
  listInvestigations,
  listReviews,
  queueReviewChecks,
  setBackgroundSchedulerForTesting,
  setJobRunnerForTesting,
  setReviewRecommendationState,
  submitReview,
  updateReviewSelection,
  type ServiceResponse,
} from '../src/lib/jobs/workspace-service';
import type { ReviewView } from '../src/lib/review-format';
import { reviewReservation } from '../src/lib/review-service';
import {
  applyEnv,
  AUTH_TEST_ENV,
  SOURCE_2_SNAPSHOT,
  SOURCE_2_URL,
  SUPPORT_QUOTE,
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

// A distinctive phrase that must never appear in logs.
const SECRET = 'Quillon Marsh';
const SUPPORTED = 'The James Webb Space Telescope launched on December 25, 2021.';
const CONTRADICTED = 'The James Webb Space Telescope launched on December 25, 2019.';
const OPINION = `I think ${SECRET} is the most beautiful place ever built.`;
const DRAFT = `${SUPPORTED}\n\n${CONTRADICTED}\n\n${OPINION}`;

function extraction(prompt: string) {
  const m = /<<UNTRUSTED:INPUT_TEXT:[^>]+>>\n?([\s\S]*?)\n?<<END_UNTRUSTED:INPUT_TEXT/.exec(prompt);
  const sentences = (m?.[1] ?? '')
    .split(/(?<=[.!?])\s+|\n\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
  return { claims: sentences.map((s) => ({ claimText: s, quoteInInput: s })) };
}

const VERDICT = {
  proposedQuote: SUPPORT_QUOTE,
  relevance: 'DIRECTLY_RELEVANT',
  entityAlignment: 'EXACT_MATCH',
  temporalAlignment: 'EXACT_OR_CONTAINED',
  modality: 'FACTUAL_HISTORICAL',
  contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
  quoteSupportsVerdict: true,
};

let prompts: string[] = [];
let triagePrompts: string[] = [];
function triagePipeline() {
  return new InvestigationPipeline({
    llmProvider: new MockLLMProvider({
      structuredHandler: async (p: string) => {
        triagePrompts.push(p);
        return extraction(p);
      },
    }),
    searchProvider: new MockSearchProvider({
      searchHandler: async () => {
        throw new Error('Triage must not search.');
      },
    }),
    fetchProvider: new MockContentFetchProvider(),
  });
}
function checkPipeline() {
  return new InvestigationPipeline({
    llmProvider: new MockLLMProvider({
      structuredHandler: async (p: string) => {
        prompts.push(p);
        if (p.includes('extract atomic, verifiable factual claims')) return extraction(p);
        if (p.includes('targeted, neutral web search queries')) return { queries: ['Webb launch'] };
        if (p.includes('forensic evidence comparison agent')) {
          return p.includes('2019')
            ? {
                ...VERDICT,
                stance: 'CONTRADICTS',
                predicateRelation: 'MUTUALLY_EXCLUSIVE',
                evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
                divergenceNotes: 'The source gives a different launch year.',
              }
            : {
                ...VERDICT,
                stance: 'SUPPORTS',
                predicateRelation: 'EQUIVALENT',
                evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
                divergenceNotes: 'The source confirms the launch date.',
              };
        }
        return {};
      },
    }),
    searchProvider: new MockSearchProvider({
      searchHandler: async () => [{ title: 'Launch', url: SOURCE_2_URL, snippet: 'Launched' }],
    }),
    fetchProvider: new MockContentFetchProvider({
      urlMap: { [SOURCE_2_URL]: { body: SOURCE_2_SNAPSHOT } },
    }),
  });
}

interface Got {
  report: ReviewTriageReport;
  view: ReviewView;
  selection: { claimIds: string[]; confirmedAt: string | null };
  status: { state: string };
  draftText: string;
  policy: { triageReservedModelRequests: number; checksForSelection: number };
}

describe('Phase 10: Editorial Review in the workspace', () => {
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
  const read = async (id: string, session = 'valid-alice') =>
    body<Got>(await getReview({ headers: headersFor(session), id }));
  const runTriage = async (text = DRAFT, key = 'rev-key-0001') => {
    const res = await submitReview({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': key }),
      rawBody: JSON.stringify({ ingestion: { kind: 'TEXT', text } }),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const id = body<{ reviewId: string }>(res).reviewId;
    await drained();
    return { id, got: await read(id) };
  };
  const queue = (id: string, key = 'chk-key-0001', session = 'valid-alice') =>
    queueReviewChecks({
      method: 'POST',
      headers: headersFor(session, { 'idempotency-key': key }),
      id,
    });

  beforeEach(async () => {
    resetConcurrencyForTesting();
    restoreEnv = applyEnv(AUTH_TEST_ENV);
    db = await createWorkspaceDb();
    setDatabaseClientForTesting(db.client);
    setSessionResolverForTesting(resolver);
    pending = [];
    prompts = [];
    triagePrompts = [];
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
            pipeline: job.jobKind === 'REVIEW' ? triagePipeline() : checkPipeline(),
          }),
        workerId: 'phase10-test-worker',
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

  it('triages a draft, prioritizes explainably, and discloses everything unchecked', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')));
    vi.spyOn(console, 'error').mockImplementation((...a) => void logs.push(a.join(' ')));
    const { id, got } = await runTriage();
    expect(got.status.state).toBe('COMPLETED');
    expect(ReviewTriageReportSchema.safeParse(got.report).success).toBe(true);
    // One extraction request for one segment; no other prompt, no search.
    expect(triagePrompts).toHaveLength(1);
    expect(got.report.resources.searchRequests).toBe(0);
    const [a, b, c] = got.report.claims;
    expect(got.draftText.slice(a!.span!.scopeStart, a!.span!.scopeEnd)).toBe(SUPPORTED);
    expect(a!.priority.reasons).toContain('NAMED_ENTITY_OR_DATE');
    expect(c!.priority.score).toBe(0);
    expect(c!.priority.reasons).toContain('NOT_A_FACTUAL_ASSERTION');
    // Suggested selection: the two factual claims, never the opinion.
    expect(new Set(got.selection.claimIds)).toEqual(new Set([a!.id, b!.id]));
    expect(got.view.counts).toMatchObject({ listed: 3, selected: 2, checked: 0, notSelected: 1 });
    expect(got.view.coverageStatement).toMatch(/0 of 3 listed claim\(s\) were checked/);
    expect(got.view.coverageStatement).toMatch(
      /does not make the draft accurate or ready to publish/,
    );
    expect(got.view.recommendations).toHaveLength(0);
    // Ledger: the triage reservation, settled with the observed attempts, no search.
    const ledger = await db.client.query<{
      reserved_model_requests: number;
      accounted_model_requests: number;
      observed_search_requests: number;
    }>(
      'SELECT reserved_model_requests, accounted_model_requests, observed_search_requests FROM provider_dispatch_ledger WHERE investigation_id = $1;',
      [id],
    );
    expect(Number(ledger.rows[0]!.reserved_model_requests)).toBe(reviewReservation());
    expect(Number(ledger.rows[0]!.accounted_model_requests)).toBe(1);
    expect(Number(ledger.rows[0]!.observed_search_requests)).toBe(0);
    expect(got.policy.triageReservedModelRequests).toBe(5);
    const dump = logs.join('\n');
    expect(dump).not.toContain(SECRET);
    expect(dump).not.toContain('James Webb');
    // Reviews are not investigations; investigation endpoints refuse a review id.
    expect(
      body<{ items: unknown[] }>(await listInvestigations({ headers: headersFor('valid-alice') }))
        .items,
    ).toHaveLength(0);
    expect((await getSubmittedDocument({ headers: headersFor('valid-alice'), id })).status).toBe(
      404,
    );
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-alice'), id })).status,
    ).not.toBe(200);
    expect(
      body<{ items: Array<{ reviewId: string }> }>(
        await listReviews({ headers: headersFor('valid-alice') }),
      ).items.map((i) => i.reviewId),
    ).toEqual([id]);
  });

  it('refuses, never truncates, a draft over the selected-character limit', async () => {
    const res = await submitReview({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'rev-long-0001' }),
      rawBody: JSON.stringify({ ingestion: { kind: 'TEXT', text: `${SECRET}. `.repeat(1600) } }),
    });
    expect(res.status).toBe(413);
    expect(body<{ error: string }>(res).error).toBe('SCOPE_TOO_LARGE');
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    expect((await db.client.query('SELECT 1 FROM review_drafts;')).rows).toHaveLength(0);
  });

  it('validates the selection and freezes it once checks are queued', async () => {
    const { id, got } = await runTriage();
    const [a, , c] = got.report.claims;
    const put = (claimIds: string[]) =>
      updateReviewSelection({
        method: 'PUT',
        headers: headersFor('valid-alice'),
        id,
        rawBody: JSON.stringify({ claimIds }),
      });
    expect((await put(['not-a-claim'])).status).toBe(422);
    const ok = await put([a!.id, c!.id]);
    expect(ok.status).toBe(200);
    expect(body<{ checksForSelection: number }>(ok).checksForSelection).toBe(1);
    expect((await read(id)).view.claims.find((v) => v.claim.id === c!.id)!.selected).toBe(true);
    await put([a!.id]);
    expect((await queue(id)).status).toBe(202);
    expect((await put([a!.id, c!.id])).status).toBe(409);
  });

  it('checks selected claims through linked investigations and derives evidence-linked recommendations', async () => {
    const { id, got } = await runTriage();
    const [a, b] = got.report.claims;
    const queued = await queue(id);
    expect(queued.status).toBe(202);
    expect(body<{ queuedChecks: string[] }>(queued).queuedChecks).toHaveLength(1);
    const mid = await read(id);
    expect(mid.view.claims.filter((v) => v.status === 'CHECK_QUEUED')).toHaveLength(2);
    await drained();
    const done = await read(id);
    const va = done.view.claims.find((v) => v.claim.id === a!.id)!;
    const vb = done.view.claims.find((v) => v.claim.id === b!.id)!;
    expect(va.status).toBe('CHECKED');
    expect(va.assessments[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(vb.status).toBe('CHECKED');
    expect(vb.assessments[0]!.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(vb.assessments[0]!.contradicting[0]!.quotation).toBe(SUPPORT_QUOTE);
    const correct = done.view.recommendations.find(
      (r) => r.kind === 'CORRECT_CONTRADICTED_ASSERTION',
    )!;
    expect(correct.claimId).toBe(b!.id);
    expect(correct.passage.quote).toBe(CONTRADICTED);
    expect(correct.evidence[0]!.quotation).toBe(SUPPORT_QUOTE);
    // Never fabricated: no replacement wording for a contradicted claim.
    expect(correct.suggestedWording).toBeUndefined();
    expect(correct.suggestionBasis).toBe('NONE');
    expect(done.view.recommendations.some((r) => r.kind === 'ADD_SUPPORTING_EVIDENCE')).toBe(true);
    // Prioritized: the correction first.
    expect(done.view.recommendations[0]!.kind).toBe('CORRECT_CONTRADICTED_ASSERTION');
    expect(done.view.coverageStatement).toMatch(/2 of 3 listed claim\(s\) were checked/);
    // The check is a normal investigation, owner-only, not listed separately.
    const childId = va.checkInvestigationId!;
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-alice'), id: childId })).status,
    ).toBe(200);
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-bob'), id: childId })).status,
    ).toBe(404);
    expect(
      body<{ items: unknown[] }>(await listInvestigations({ headers: headersFor('valid-alice') }))
        .items,
    ).toHaveLength(0);
    // The check reused the existing pipeline; no prompt outside the existing stages was sent.
    expect(prompts.some((p) => p.includes('extract atomic, verifiable factual claims'))).toBe(true);
    // Editorial decisions never change the assessment.
    const set = await setReviewRecommendationState({
      method: 'PUT',
      headers: headersFor('valid-alice'),
      id,
      rawBody: JSON.stringify({ recommendationId: correct.id, state: 'ACCEPTED' }),
    });
    expect(set.status).toBe(200);
    const after = await read(id);
    expect(after.view.recommendations.find((r) => r.id === correct.id)!.state).toBe('ACCEPTED');
    expect(after.view.claims.find((v) => v.claim.id === b!.id)!.assessments).toEqual(
      vb.assessments,
    );
    expect(
      (
        await setReviewRecommendationState({
          method: 'PUT',
          headers: headersFor('valid-alice'),
          id,
          rawBody: JSON.stringify({ recommendationId: 'rr-0000000000000000', state: 'ACCEPTED' }),
        })
      ).status,
    ).toBe(404);
    // Replaying the request queues nothing twice.
    const replay = await queue(id);
    expect(body<{ queuedChecks: string[] }>(replay).queuedChecks).toHaveLength(0);
  });

  it('respects active-job and daily limits: unqueued checks stay unchecked and can be queued later', async () => {
    const restore = applyEnv({
      REVIEW_CLAIMS_PER_CHECK: '1',
      WORKSPACE_MAX_ACTIVE_JOBS_PER_USER: '1',
    });
    try {
      const { id } = await runTriage();
      const first = await queue(id, 'chk-lim-0001');
      expect(first.status).toBe(202);
      const r = body<{ queuedChecks: string[]; checksNotQueued: number; notQueuedReason: string }>(
        first,
      );
      expect(r.queuedChecks).toHaveLength(1);
      expect(r.checksNotQueued).toBe(1);
      expect(r.notQueuedReason).toBe('ACTIVE_JOB_LIMIT');
      const mid = await read(id);
      expect(mid.view.claims.filter((v) => v.status === 'SELECTED')).toHaveLength(1);
      await drained();
      const second = await queue(id, 'chk-lim-0002');
      expect(body<{ queuedChecks: string[] }>(second).queuedChecks).toHaveLength(1);
      await drained();
      expect((await read(id)).view.counts.checked).toBe(2);
      // Daily allowance: 1 triage + 2 checks used; with a limit of 3 nothing more is admitted.
      const restoreDaily = applyEnv({ WORKSPACE_DAILY_ATTEMPTS_PER_USER: '3' });
      try {
        const blocked = await submitReview({
          method: 'POST',
          headers: headersFor('valid-alice', { 'idempotency-key': 'rev-key-0009' }),
          rawBody: JSON.stringify({ ingestion: { kind: 'TEXT', text: SUPPORTED } }),
        });
        expect(blocked.status).toBe(429);
        expect(body<{ error: string }>(blocked).error).toBe('DAILY_ALLOWANCE_EXHAUSTED');
      } finally {
        restoreDaily();
      }
    } finally {
      restore();
    }
  });

  it('cancels triage and checks, isolates tenants and deletes the review with its checks', async () => {
    const { id } = await runTriage();
    for (const res of [
      await getReview({ headers: headersFor('valid-bob'), id }),
      await deleteReview({ method: 'DELETE', headers: headersFor('valid-bob'), id }),
      await cancelReview({ method: 'POST', headers: headersFor('valid-bob'), id }),
      await queue(id, 'bob-chk-0001', 'valid-bob'),
      await updateReviewSelection({
        method: 'PUT',
        headers: headersFor('valid-bob'),
        id,
        rawBody: '{"claimIds":[]}',
      }),
    ]) {
      expect(res.status).toBe(404);
    }
    expect((await getReview({ headers: headersFor(null), id })).status).toBe(401);
    // Hold the worker so the check is still queued when the cancellation arrives.
    const held: Array<() => Promise<void>> = [];
    setBackgroundSchedulerForTesting((task) => {
      held.push(task);
    });
    expect((await queue(id)).status).toBe(202);
    const child = (await read(id)).view.checks[0]!.investigationId;
    expect((await read(id)).view.checks[0]!.state).toBe('QUEUED');
    const cancel = await cancelReview({ method: 'POST', headers: headersFor('valid-alice'), id });
    expect(cancel.status).toBe(202);
    setBackgroundSchedulerForTesting((task) => {
      pending.push(task());
    });
    for (const t of held) pending.push(t());
    await drained();
    expect(prompts).toHaveLength(0);
    const after = await read(id);
    expect(after.view.checks[0]!.state).toBe('INCOMPLETE');
    expect(after.view.counts.checked).toBe(0);
    expect(after.view.claims.filter((v) => v.status === 'CHECK_INCOMPLETE')).toHaveLength(2);
    expect(
      (await deleteReview({ method: 'DELETE', headers: headersFor('valid-alice'), id })).status,
    ).toBe(200);
    for (const table of [
      'review_drafts',
      'review_results',
      'review_selections',
      'review_checks',
      'review_recommendation_states',
    ]) {
      expect((await db.client.query(`SELECT 1 FROM ${table};`)).rows, table).toHaveLength(0);
    }
    const left = await db.client.query('SELECT id FROM investigations WHERE id = $1 OR id = $2;', [
      id,
      child,
    ]);
    expect(left.rows).toHaveLength(0);
  });

  it('rejects a stored triage report whose span no longer verifies', async () => {
    const { id } = await runTriage();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const row = await db.client.query<{ result_document: unknown }>(
      'SELECT result_document FROM review_results WHERE review_id = $1;',
      [id],
    );
    const stored = row.rows[0]!.result_document;
    const doc = (typeof stored === 'string' ? JSON.parse(stored) : stored) as ReviewTriageReport;
    doc.claims[0]!.span!.quote = 'Tampered.';
    await db.client.query('UPDATE review_results SET result_document = $2 WHERE review_id = $1;', [
      id,
      JSON.stringify(doc),
    ]);
    const tampered = await getReview({ headers: headersFor('valid-alice'), id });
    expect(tampered.status).toBe(500);
    expect(body<{ error: string }>(tampered).error).toBe('REVIEW_INTEGRITY_FAILED');
  });
});
