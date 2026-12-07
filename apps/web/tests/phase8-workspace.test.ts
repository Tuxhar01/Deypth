import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ChallengeResultSchema,
  LensAnalysisSchema,
  TraceGraphSchema,
  buildTraceGraph,
  validateTraceGraph,
  type ChallengeResult,
  type TraceGraph,
} from '@ghostwriter/core';
import { InvestigationPipeline } from '@ghostwriter/pipeline';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { setSessionResolverForTesting, type AuthenticatedPrincipal } from '../src/lib/auth/session';
import { setDatabaseClientForTesting } from '../src/lib/db-client';
import {
  challengeDigest,
  lensForReport,
  loadVerifiedChallenge,
  readChallengeLimits,
} from '../src/lib/challenge-service';
import { computeSha256 } from '@ghostwriter/verification';
import { DEMO_INVESTIGATIONS } from '../src/lib/demo-gallery';
import { resetConcurrencyForTesting } from '../src/lib/investigation-service';
import { JobRunner, type JobRunnerConfig } from '../src/lib/jobs/job-runner';
import {
  cancelInvestigation,
  createChallenge,
  deleteInvestigation,
  executeWorkspaceAttempt,
  getChallenge,
  getInvestigationAnalysis,
  getInvestigationReport,
  listInvestigations,
  setBackgroundSchedulerForTesting,
  setJobRunnerForTesting,
  submitInvestigation,
  type ServiceResponse,
} from '../src/lib/jobs/workspace-service';
import type { InvestigationResponse } from '../src/lib/api-types';
import {
  applyEnv,
  AUTH_TEST_ENV,
  createFixturePipeline,
  createWorkspaceDb,
  SOURCE_2_URL,
  WEBB_STATEMENT,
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

const REUTERS_URL = 'https://www.reuters.com/science/webb-launch-date';
const CONTRA_QUOTE =
  'The James Webb Space Telescope launched on December 24, 2021, according to the agency log.';
const REUTERS_BODY = `Webb report\n\n${CONTRA_QUOTE}\n\nUnrelated paragraph about the weather in Kourou.`;

/** Challenge pipeline: search returns one established source that contradicts the claim. */
function challengePipeline(
  behaviour: 'CONTRADICTS' | 'NONE' = 'CONTRADICTS',
  onSearch?: (q: string) => void,
  onPrompt?: (prompt: string) => void,
) {
  return new InvestigationPipeline({
    llmProvider: new MockLLMProvider({
      structuredHandler: async (prompt: string) => {
        onPrompt?.(prompt);
        if (prompt.includes('alternative explanations'))
          return {
            hypotheses: [{ explanation: 'An alternative.', searchQuery: 'alternative query' }],
          };
        if (prompt.includes('forensic evidence comparison agent')) {
          const url = prompt.match(/Source: [^(\n]+ \((https:\/\/[^)]+)\)/)?.[1] ?? '';
          if (url === REUTERS_URL && behaviour === 'CONTRADICTS') {
            return {
              proposedQuote: CONTRA_QUOTE,
              stance: 'CONTRADICTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'MUTUALLY_EXCLUSIVE',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quantityScope: 'NOT_APPLICABLE',
              quoteSupportsVerdict: true,
              divergenceNotes: 'Different date.',
            };
          }
          return {
            stance: 'INSUFFICIENT',
            relevance: 'IRRELEVANT',
            quoteSupportsVerdict: false,
            divergenceNotes: 'n/a',
          };
        }
        return {};
      },
    }),
    searchProvider: new MockSearchProvider({
      searchHandler: async (q: string) => {
        onSearch?.(q);
        return [{ title: 'Reuters', url: REUTERS_URL, snippet: 'Webb' }];
      },
    }),
    fetchProvider: new MockContentFetchProvider({
      urlMap: { [REUTERS_URL]: { body: REUTERS_BODY } },
    }),
  });
}

describe('Phase 8: Lens, Challenge and Trace in the workspace', () => {
  let db: WorkspaceDb;
  let restoreEnv: () => void;
  let pending: Promise<void>[];
  let challengeFactory: () => InvestigationPipeline;
  const config: JobRunnerConfig = {
    leaseMs: 2_000,
    heartbeatMs: 20,
    maxRunning: 1,
    globalDailyAttemptLimit: 100,
    reservedModelRequests: 14,
    reservedChallengeModelRequests: 8,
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

  const runParent = async (key = 'p8-parent-01') => {
    const res = await submitInvestigation({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': key }),
      rawBody: JSON.stringify({ text: WEBB_STATEMENT }),
    });
    expect(res.status).toBe(202);
    const id = body<{ investigationId: string }>(res).investigationId;
    await drained();
    const report = body<InvestigationResponse>(
      await getInvestigationReport({ headers: headersFor('valid-alice'), id }),
    );
    return { id, report };
  };

  const startChallenge = (
    parentId: string,
    claimId: string,
    key = 'p8-ch-0001',
    session = 'valid-alice',
    mode = 'COUNTEREVIDENCE',
  ) =>
    createChallenge({
      method: 'POST',
      headers: headersFor(session, { 'idempotency-key': key }),
      id: parentId,
      rawBody: JSON.stringify({ claimId, mode, target: 'CLAIM' }),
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
    challengeFactory = () => challengePipeline();
    setJobRunnerForTesting(
      new JobRunner({
        client: db.client,
        config,
        acquireSlot: () => true,
        releaseSlot: () => undefined,
        executeAttempt: (job, ctx) =>
          executeWorkspaceAttempt(db.client, job, ctx, {
            pipeline:
              job.jobKind === 'CHALLENGE' ? challengeFactory() : createFixturePipeline('complete'),
          }),
        workerId: 'phase8-test-worker',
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

  it('stores Lens and lineage with the report and serves a validated Trace with quota disclosure', async () => {
    const { id, report } = await runParent();
    expect(LensAnalysisSchema.safeParse(report.lens).success).toBe(true);
    expect(report.sourceLineage?.version).toBe('lineage/1');
    expect(report.citations[0]?.evidenceSpanId).toBeDefined();

    const res = await getInvestigationAnalysis({ headers: headersFor('valid-alice'), id });
    expect(res.status).toBe(200);
    const a = body<{
      lensSource: string;
      trace: TraceGraph;
      challenges: unknown[];
      challengePolicy: {
        reservedModelRequests: number;
        limits: { maxQueries: number };
        dailyAttemptLimit: number;
        note: string;
      };
    }>(res);
    expect(a.lensSource).toBe('STORED');
    expect(TraceGraphSchema.safeParse(a.trace).success).toBe(true);
    expect(validateTraceGraph(a.trace).ok).toBe(true);
    const claimNode = a.trace.nodes.find((n) => n.type === 'CLAIM')!;
    expect(claimNode.refId).toBe(report.claims[0]!.id);
    expect(a.trace.edges.some((e) => e.type === 'SUPPORTS' && e.to === claimNode.id)).toBe(true);
    expect(a.challenges).toHaveLength(0);
    // 6 comparisons + 1 margin. Hypothesis requests are off by default (acceptance fix).
    expect(a.challengePolicy.reservedModelRequests).toBe(7);
    expect(a.challengePolicy.limits.maxQueries).toBe(4);
    expect(a.challengePolicy.note).toMatch(/same daily allowance/);
  });

  it('runs a Challenge as a durable child job, keeps the parent immutable and accounts quota', async () => {
    const { id, report } = await runParent();
    const claimId = report.claims[0]!.id;
    const created = await startChallenge(id, claimId);
    expect(created.status).toBe(202);
    const challengeId = body<{ challengeId: string }>(created).challengeId;
    // Replay with the same key returns the same Challenge.
    const replay = await startChallenge(id, claimId);
    expect(body<{ challengeId: string; replayed: boolean }>(replay)).toMatchObject({
      challengeId,
      replayed: true,
    });
    await drained();

    const got = await getChallenge({ headers: headersFor('valid-alice'), id: challengeId });
    expect(got.status).toBe(200);
    const g = body<{ status: { state: string }; result: ChallengeResult }>(got);
    expect(g.status.state).toBe('COMPLETED');
    expect(ChallengeResultSchema.safeParse(g.result).success).toBe(true);
    expect(g.result.outcome).toBe('CONFLICTING_ELIGIBLE_EVIDENCE');
    expect(g.result.originalAssessment.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(g.result.proposedAssessment?.factualStatus).toBe('UNVERIFIABLE');
    expect(
      g.result.passages.some(
        (p) => p.stance === 'CONTRADICTS' && p.origin === 'CHALLENGE_RETRIEVAL',
      ),
    ).toBe(true);

    // The parent report is byte-identical after the Challenge.
    const after = body<InvestigationResponse>(
      await getInvestigationReport({ headers: headersFor('valid-alice'), id }),
    );
    expect(after).toEqual(report);

    // Quota: one ledger row with the Challenge reservation, settled with observed counts.
    const ledger = await db.client.query<{
      reserved_model_requests: number;
      accounted_model_requests: number;
      outcome: string;
    }>(
      'SELECT reserved_model_requests, accounted_model_requests, outcome FROM provider_dispatch_ledger WHERE investigation_id = $1;',
      [challengeId],
    );
    expect(ledger.rows).toHaveLength(1);
    expect(Number(ledger.rows[0]!.reserved_model_requests)).toBe(8);
    expect(ledger.rows[0]!.outcome).toBe('SETTLED');
    expect(Number(ledger.rows[0]!.accounted_model_requests)).toBeLessThanOrEqual(8);

    // The child is not listed as an investigation; it appears in the parent's analysis and Trace.
    const list = body<{ items: Array<{ investigationId: string }> }>(
      await listInvestigations({ headers: headersFor('valid-alice') }),
    );
    expect(list.items.map((i) => i.investigationId)).toEqual([id]);
    const a = body<{
      trace: TraceGraph;
      challenges: Array<{ challengeId: string; outcome: string }>;
    }>(await getInvestigationAnalysis({ headers: headersFor('valid-alice'), id }));
    expect(a.challenges[0]).toMatchObject({
      challengeId,
      outcome: 'CONFLICTING_ELIGIBLE_EVIDENCE',
    });
    expect(a.trace.edges.some((e) => e.type === 'CHALLENGES')).toBe(true);
    expect(a.trace.edges.some((e) => e.type === 'CONTRADICTS')).toBe(true);
    expect(validateTraceGraph(a.trace).ok).toBe(true);
  });

  it('rejects a stored Challenge whose digest is valid but whose passage does not match its snapshot', async () => {
    const { id, report } = await runParent();
    const created = await startChallenge(id, report.claims[0]!.id, 'p8-tamper-01');
    const challengeId = body<{ challengeId: string }>(created).challengeId;
    await drained();

    const row = await db.client.query<{ result_document: unknown; result_digest: string }>(
      'SELECT result_document, result_digest FROM challenge_results WHERE investigation_id = $1;',
      [challengeId],
    );
    const raw = row.rows[0]!.result_document;
    const original = (typeof raw === 'string' ? JSON.parse(raw) : raw) as ChallengeResult;
    expect(original.passages.length).toBeGreaterThan(0);
    // Untampered control: the stored result verifies.
    expect((await loadVerifiedChallenge(db.client, 'alice', challengeId)).kind).toBe('OK');

    const store = async (doc: ChallengeResult, digest = challengeDigest(doc)) => {
      await db.client.query(
        'UPDATE challenge_results SET result_document = $1, result_digest = $2 WHERE investigation_id = $3;',
        [JSON.stringify(doc), digest, challengeId],
      );
    };
    const target = original.passages[0]!;
    const forged = 'The telescope launched in 2019 according to the agency log, inspectors said.';
    const tamperings: Array<[string, (p: ChallengeResult['passages'][number]) => void]> = [
      // A forged quotation with a self-consistent span hash; offsets unchanged.
      [
        'forged quotation',
        (p) => {
          p.quotation = forged;
          p.spanHashSha256 = computeSha256(forged);
        },
      ],
      // The true quotation at shifted offsets.
      [
        'shifted offsets',
        (p) => {
          p.startOffset += 1;
          p.endOffset += 1;
        },
      ],
      // Correct quotation and offsets, but a span hash that does not match the quotation.
      ['wrong span hash', (p) => (p.spanHashSha256 = computeSha256(`${p.quotation} `))],
      // A source that is in neither the Challenge nor its parent.
      ['foreign source', (p) => (p.sourceId = '99999999-9999-4999-8999-999999999999')],
    ];
    for (const [label, mutate] of tamperings) {
      const doc = structuredClone(original);
      const passage = doc.passages.find((p) => p.id === target.id)!;
      mutate(passage);
      // Schema-valid, and the digest is recomputed so it matches the stored document.
      expect(ChallengeResultSchema.safeParse(doc).success, label).toBe(true);
      await store(doc);
      const loaded = await loadVerifiedChallenge(db.client, 'alice', challengeId);
      expect(loaded, label).toEqual({ kind: 'INTEGRITY_FAILED', reason: 'PASSAGE' });
      const got = await getChallenge({ headers: headersFor('valid-alice'), id: challengeId });
      expect(got.status, label).toBe(500);
      expect(body<{ error: string }>(got).error, label).toBe('CHALLENGE_INTEGRITY_FAILED');
      expect(JSON.stringify(got.body), label).not.toContain(forged);
      // The parent's analysis lists the failure and excludes the result from Trace.
      const a = body<{
        challenges: Array<{ challengeId: string; integrityFailure?: string }>;
        trace: TraceGraph;
      }>(await getInvestigationAnalysis({ headers: headersFor('valid-alice'), id }));
      expect(a.challenges.find((c) => c.challengeId === challengeId)?.integrityFailure, label).toBe(
        'PASSAGE',
      );
      expect(
        a.trace.edges.some((e) => e.type === 'CHALLENGES'),
        label,
      ).toBe(false);
    }

    // Tampering without recomputing the digest is caught earlier, by the digest.
    const unsigned = structuredClone(original);
    unsigned.passages[0]!.quotation = forged;
    await store(unsigned, row.rows[0]!.result_digest);
    expect(await loadVerifiedChallenge(db.client, 'alice', challengeId)).toEqual({
      kind: 'INTEGRITY_FAILED',
      reason: 'DIGEST',
    });

    // Restoring the original document restores verification.
    await store(original, row.rows[0]!.result_digest);
    expect((await loadVerifiedChallenge(db.client, 'alice', challengeId)).kind).toBe('OK');
  });

  it('hypothesis inference is off by default and configuration cannot enable it on a direct provider', async () => {
    expect(readChallengeLimits().maxHypothesisRequests).toBe(0);
    const prompts: string[] = [];
    challengeFactory = () => challengePipeline('CONTRADICTS', undefined, (p) => prompts.push(p));
    const previous = process.env['CHALLENGE_MAX_HYPOTHESIS_REQUESTS'];
    process.env['CHALLENGE_MAX_HYPOTHESIS_REQUESTS'] = '1';
    try {
      expect(readChallengeLimits().maxHypothesisRequests).toBe(1);
      const { id, report } = await runParent();
      const created = await startChallenge(
        id,
        report.claims[0]!.id,
        'p8-alt-0001',
        'valid-alice',
        'ALTERNATIVE_EXPLANATION',
      );
      expect(created.status).toBe(202);
      const challengeId = body<{ challengeId: string }>(created).challengeId;
      await drained();
      const g = body<{ status: { state: string }; result: ChallengeResult }>(
        await getChallenge({ headers: headersFor('valid-alice'), id: challengeId }),
      );
      expect(g.status.state).toBe('COMPLETED');
      // The direct provider received comparison prompts but never the hypothesis prompt.
      expect(prompts.some((p) => p.includes('forensic evidence comparison agent'))).toBe(true);
      expect(prompts.filter((p) => p.includes('alternative explanations'))).toHaveLength(0);
      expect(g.result.alternativeExplanations).toHaveLength(0);
      expect(g.result.coverage.limitations.join(' ')).toContain('challenge-hypotheses/v1');
    } finally {
      if (previous === undefined) delete process.env['CHALLENGE_MAX_HYPOTHESIS_REQUESTS'];
      else process.env['CHALLENGE_MAX_HYPOTHESIS_REQUESTS'] = previous;
    }
  });

  it('isolates tenants and refuses Challenges of Challenges, unknown claims and bad requests', async () => {
    const { id, report } = await runParent();
    const claimId = report.claims[0]!.id;
    expect((await getInvestigationAnalysis({ headers: headersFor('valid-bob'), id })).status).toBe(
      404,
    );
    expect((await startChallenge(id, claimId, 'p8-bob-0001', 'valid-bob')).status).toBe(404);
    expect((await getInvestigationAnalysis({ headers: headersFor(null), id })).status).toBe(401);
    const evil = await createChallenge({
      method: 'POST',
      headers: headersFor('valid-alice', {
        'idempotency-key': 'p8-evil-001',
        origin: 'https://evil.example',
      }),
      id,
      rawBody: JSON.stringify({ claimId, mode: 'COUNTEREVIDENCE', target: 'CLAIM' }),
    });
    expect(evil.status).toBe(403);
    expect(
      (await startChallenge(id, '99999999-9999-4999-8999-999999999999', 'p8-unk-0001')).status,
    ).toBe(422);
    const bad = await createChallenge({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'p8-bad-0001' }),
      id,
      rawBody: JSON.stringify({ claimId, mode: 'MAKE_IT_FALSE', target: 'CLAIM' }),
    });
    expect(bad.status).toBe(400);

    const created = await startChallenge(id, claimId);
    const challengeId = body<{ challengeId: string }>(created).challengeId;
    await drained();
    expect((await getChallenge({ headers: headersFor('valid-bob'), id: challengeId })).status).toBe(
      404,
    );
    // A Challenge cannot itself be challenged, and has no Lens or Trace of its own.
    expect((await startChallenge(challengeId, claimId, 'p8-nest-001')).status).toBe(404);
    expect(
      (await getInvestigationAnalysis({ headers: headersFor('valid-alice'), id: challengeId }))
        .status,
    ).toBe(404);
  });

  it('detects tampering with a stored Challenge result or its snapshots', async () => {
    const { id, report } = await runParent();
    const challengeId = body<{ challengeId: string }>(
      await startChallenge(id, report.claims[0]!.id),
    ).challengeId;
    await drained();
    const stored = await db.client.query<{ result_document: unknown }>(
      'SELECT result_document FROM challenge_results WHERE investigation_id = $1;',
      [challengeId],
    );
    const doc = (
      typeof stored.rows[0]!.result_document === 'string'
        ? JSON.parse(stored.rows[0]!.result_document as string)
        : stored.rows[0]!.result_document
    ) as ChallengeResult;
    const forged = { ...doc, outcome: 'MATERIAL_COUNTEREVIDENCE_IDENTIFIED', summary: 'Forged.' };
    await db.client.query(
      'UPDATE challenge_results SET result_document = $1 WHERE investigation_id = $2;',
      [JSON.stringify(forged), challengeId],
    );
    const res = await getChallenge({ headers: headersFor('valid-alice'), id: challengeId });
    expect(res.status).toBe(500);
    expect(body<{ error: string }>(res).error).toBe('CHALLENGE_INTEGRITY_FAILED');
    // The analysis still serves (the tampered Challenge is reported, not trusted or shown).
    const a = body<{ challenges: Array<{ integrityFailure?: string }>; trace: TraceGraph }>(
      await getInvestigationAnalysis({ headers: headersFor('valid-alice'), id }),
    );
    expect(a.challenges[0]?.integrityFailure).toBe('DIGEST');
    expect(a.trace.coverage.challengesIncluded).toBe(0);
  });

  it('deleting the parent deletes its Challenges, their results and evidence', async () => {
    const { id, report } = await runParent();
    const challengeId = body<{ challengeId: string }>(
      await startChallenge(id, report.claims[0]!.id),
    ).challengeId;
    await drained();
    expect(
      (await deleteInvestigation({ method: 'DELETE', headers: headersFor('valid-alice'), id }))
        .status,
    ).toBe(204);
    for (const [sql, param] of [
      ['SELECT 1 FROM investigations WHERE id = $1;', challengeId],
      ['SELECT 1 FROM challenge_results WHERE investigation_id = $1;', challengeId],
      ['SELECT 1 FROM investigation_challenges WHERE parent_investigation_id = $1;', id],
      ['SELECT 1 FROM evidence_sources WHERE investigation_id = $1;', challengeId],
    ] as const) {
      expect((await db.client.query(sql, [param])).rows).toHaveLength(0);
    }
    expect(
      (await getChallenge({ headers: headersFor('valid-alice'), id: challengeId })).status,
    ).toBe(404);
  });

  it('cancellation of a queued Challenge is durable and stores no result', async () => {
    const { id, report } = await runParent();
    setBackgroundSchedulerForTesting(() => undefined);
    const challengeId = body<{ challengeId: string }>(
      await startChallenge(id, report.claims[0]!.id),
    ).challengeId;
    const c = await cancelInvestigation({
      method: 'POST',
      headers: headersFor('valid-alice'),
      id: challengeId,
    });
    expect(c.status).toBe(202);
    const got = body<{ status: { state: string }; result: unknown }>(
      await getChallenge({ headers: headersFor('valid-alice'), id: challengeId }),
    );
    expect(got.status.state).toBe('CANCELLED');
    expect(got.result).toBeNull();
  });

  it('logs no claim text, queries or URLs from a Challenge', async () => {
    const { id, report } = await runParent();
    const lines: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }
    const queries: string[] = [];
    challengeFactory = () => challengePipeline('CONTRADICTS', (q) => queries.push(q));
    await startChallenge(id, report.claims[0]!.id, 'p8-log-0001');
    await drained();
    expect(queries.length).toBeGreaterThan(0);
    const all = lines.join('\n');
    expect(all).not.toContain(WEBB_STATEMENT);
    expect(all).not.toContain('reuters.com/science');
    expect(all).not.toContain(SOURCE_2_URL);
    for (const q of queries) expect(all).not.toContain(q);
  });

  it('older reports and curated demo fixtures remain compatible (Lens derived on read, Trace valid)', () => {
    for (const demo of Object.values(DEMO_INVESTIGATIONS)) {
      const { lens, source } = lensForReport(demo);
      expect(source).toBe('DERIVED_ON_READ');
      expect(LensAnalysisSchema.safeParse(lens).success).toBe(true);
      const graph = buildTraceGraph({ ...demo, lens });
      expect(validateTraceGraph(graph).ok).toBe(true);
      expect(graph.coverage.lineageAvailable).toBe(false);
    }
  });
});
