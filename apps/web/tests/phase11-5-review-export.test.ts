import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChallengeResultSchema, type ChallengeResult } from '@ghostwriter/core';
import { InvestigationPipeline } from '@ghostwriter/pipeline';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { computeSha256 } from '@ghostwriter/verification';
import { setSessionResolverForTesting, type AuthenticatedPrincipal } from '../src/lib/auth/session';
import { setDatabaseClientForTesting } from '../src/lib/db-client';
import { resetConcurrencyForTesting } from '../src/lib/investigation-service';
import { JobRunner, type JobRunnerConfig } from '../src/lib/jobs/job-runner';
import {
  executeWorkspaceAttempt,
  exportLibraryItem,
  getReview,
  queueReviewChecks,
  setBackgroundSchedulerForTesting,
  setJobRunnerForTesting,
  submitReview,
  type ServiceResponse,
} from '../src/lib/jobs/workspace-service';
import { investigationMarkdown, printHtml } from '../src/lib/report-export';
import { checkDocument, reviewReservation, type ReviewView } from '../src/lib/review-service';
import { reviewSummaryLines } from '../src/lib/review-format';
import { lensForReport } from '../src/lib/challenge-service';
import type { InvestigationResponse } from '../src/lib/api-types';
import {
  applyEnv,
  AUTH_TEST_ENV,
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
function body<T>(r: ServiceResponse): T {
  return r.body as T;
}

const TITANIC_DRAFT =
  'The Titanic was equipped with 20 lifeboats, exceeding the British Board of Trade safety regulations at the time of its 1912 maiden voyage.';
const FRAG_1 = 'The Titanic was equipped with 20 lifeboats';
const FRAG_2 = 'exceeding the British Board of Trade safety regulations';
const FRAG_3 = 'at the time of its 1912 maiden voyage';

const RMG_URL = 'https://www.rmg.co.uk/stories/topics/rms-titanic';
const RMG_BODY =
  'The Titanic carried 20 lifeboats on its maiden voyage in April 1912, which exceeded existing British Board of Trade regulations at the time.';

describe('Phase 11.5: Editorial Review fragment provenance, safe retry & export fidelity', () => {
  let db: WorkspaceDb;
  let restoreEnv: () => void;
  let pending: Promise<void>[];
  let failChildAttempts = false;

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

  function buildPipeline() {
    const llm = new MockLLMProvider({
      structuredHandler: async (prompt) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          if (prompt.includes('[Draft context:')) {
            if (failChildAttempts) {
              throw new Error('upstream 503 temporary outage');
            }
            // Return one exact fragment plus one paraphrased claim without quoteInInput to exercise
            // deterministic reviewCheckBlocks anchoring.
            return {
              claims: [
                { claimText: 'The Titanic had 20 lifeboats in 1912.', quoteInInput: FRAG_1 },
                { claimText: 'The lifeboats exceeded Board of Trade rules in 1912.' },
              ],
            };
          }
          return {
            claims: [
              { claimText: FRAG_1, quoteInInput: FRAG_1 },
              { claimText: FRAG_2, quoteInInput: FRAG_2 },
              { claimText: FRAG_3, quoteInInput: FRAG_3 },
            ],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return {
            claims: [],
            queries: ['Titanic 20 lifeboats British Board of Trade 1912'],
          };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            stance: 'SUPPORTS',
            proposedQuote: RMG_BODY,
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            predicateRelation: 'EQUIVALENT',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            divergenceNotes: 'RMG archive explicitly confirms the Titanic lifeboat facts.',
          };
        }
        if (prompt.includes('EVALUATE THIS CONTEXTUALLY') || prompt.includes('framing')) {
          return {
            proposedFraming: 'ACCURATELY_FRAMED',
            explanation: 'All checked excerpts match historical regulations.',
            supportingSpanIds: [],
          };
        }
        return {};
      },
    });
    const search = new MockSearchProvider({
      searchHandler: async () => [{ url: RMG_URL, title: 'RMG Titanic', snippet: RMG_BODY }],
    });
    const fetch = new MockContentFetchProvider({
      urlMap: { [RMG_URL]: { body: RMG_BODY } },
    });
    return new InvestigationPipeline({
      llmProvider: llm,
      searchProvider: search,
      fetchProvider: fetch,
    });
  }

  beforeEach(async () => {
    restoreEnv = applyEnv(AUTH_TEST_ENV);
    db = await createWorkspaceDb();
    setDatabaseClientForTesting(db.client);
    setSessionResolverForTesting(resolver);
    pending = [];
    failChildAttempts = false;
    setBackgroundSchedulerForTesting((task) => {
      pending.push(task());
    });
    setJobRunnerForTesting(
      new JobRunner({
        client: db.client,
        config,
        acquireSlot: () => true,
        releaseSlot: () => undefined,
        executeAttempt: (job, ctx) => {
          if (failChildAttempts && job.jobKind === 'INVESTIGATION') {
            return Promise.resolve({
              kind: 'ERROR' as const,
              status: 503,
              errorCode: 'UPSTREAM_UNAVAILABLE',
              body: { error: 'UPSTREAM_UNAVAILABLE', message: 'Temporary outage.' },
            });
          }
          return executeWorkspaceAttempt(db.client, job, ctx, {
            pipeline: buildPipeline(),
          });
        },
        workerId: 'phase11-5-test-worker',
      }),
    );
    resetConcurrencyForTesting();
  });

  afterEach(async () => {
    await drained();
    setJobRunnerForTesting(undefined);
    setBackgroundSchedulerForTesting(null);
    setSessionResolverForTesting(null);
    setDatabaseClientForTesting(null);
    resetConcurrencyForTesting();
    await db.cleanup();
    restoreEnv();
    vi.restoreAllMocks();
  });

  const drained = async () => {
    while (pending.length > 0) await Promise.all(pending.splice(0, pending.length));
  };

  it('preserves surrounding sentence context in checkDocument without splitting blocks', async () => {
    const baseClaims = [FRAG_1, FRAG_2, FRAG_3].map((q) => {
      const s = TITANIC_DRAFT.indexOf(q);
      return {
        id: crypto.randomUUID(),
        text: q,
        span: {
          blockId: 'b0',
          scopeStart: s,
          scopeEnd: s + q.length,
          quote: q,
          quoteSha256: computeSha256(q),
        },
        regions: [{ blockId: 'b0', heading: false }],
        segmentIndex: 0,
        located: true,
        lowConfidenceOcr: false,
        modality: 'FACTUAL' as const,
        selectable: true,
        suggestedForCheck: true,
        priority: { score: 2, reasons: ['NAMED_ENTITY_OR_DATE' as const] },
      };
    });
    const doc = await checkDocument(baseClaims, TITANIC_DRAFT);
    expect(doc).not.toBeNull();
    expect(doc!.document.blocks).toHaveLength(3);
    expect(doc!.document.blocks[1]!.text).toContain(FRAG_2);
    expect(doc!.document.blocks[1]!.text).toContain(`[Draft context: ${TITANIC_DRAFT}]`);
  });

  it('assesses Titanic sentence fragments cleanly across all selected blocks and keeps checklist honest across failure/retry', async () => {
    const sub = await submitReview({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'titanic-rev-0001' }),
      rawBody: JSON.stringify({ ingestion: { kind: 'TEXT', text: TITANIC_DRAFT } }),
    });
    expect(sub.status).toBe(202);
    const id = body<{ reviewId: string }>(sub).reviewId;
    await drained();

    // Force first check run to fail with incomplete outcome to verify checklist honesty & safe retry.
    failChildAttempts = true;
    const q1 = await queueReviewChecks({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'titanic-chk-0001' }),
      id,
    });
    expect(q1.status).toBe(202);
    await drained();

    const afterFail = body<{ view: ReviewView }>(
      await getReview({ headers: headersFor('valid-alice'), id }),
    );
    expect(afterFail.view.counts.checked).toBe(0);
    expect(afterFail.view.counts.checkIncomplete).toBe(3);
    expect(afterFail.view.checklist[1]!.done).toBe(false);
    expect(afterFail.view.checklist[3]!.done).toBe(false);

    // Tenant isolation on check retry.
    const bobRetry = await queueReviewChecks({
      method: 'POST',
      headers: headersFor('valid-bob', { 'idempotency-key': 'bob-retry-0001' }),
      id,
      rawBody: JSON.stringify({ retryIncomplete: true }),
    });
    expect(bobRetry.status).toBe(404);

    // Default queue without retryIncomplete leaves previously attempted claims alone; retryIncomplete recovers them.
    failChildAttempts = false;
    const noRetry = await queueReviewChecks({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'titanic-chk-0002' }),
      id,
    });
    expect(body<{ queuedChecks: string[] }>(noRetry).queuedChecks).toHaveLength(0);

    // Hold job scheduler briefly to verify active checks cannot be queued twice concurrently.
    const held: Array<() => Promise<void>> = [];
    setBackgroundSchedulerForTesting((task) => held.push(task));
    const retry = await queueReviewChecks({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'titanic-chk-0003' }),
      id,
      rawBody: JSON.stringify({ retryIncomplete: true }),
    });
    expect(retry.status).toBe(202);
    expect(body<{ queuedChecks: string[] }>(retry).queuedChecks).toHaveLength(1);

    const duplicateWhileActive = await queueReviewChecks({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'titanic-chk-0004' }),
      id,
      rawBody: JSON.stringify({ retryIncomplete: true }),
    });
    expect(
      body<{ queuedChecks: string[]; checksAlreadyActive?: number }>(duplicateWhileActive)
        .queuedChecks,
    ).toHaveLength(0);
    expect(body<{ checksAlreadyActive?: number }>(duplicateWhileActive).checksAlreadyActive).toBe(
      3,
    );

    setBackgroundSchedulerForTesting((task) => pending.push(task()));
    for (const t of held) pending.push(t());
    await drained();

    const recovered = body<{ report: never; view: ReviewView }>(
      await getReview({ headers: headersFor('valid-alice'), id }),
    );
    expect(recovered.view.counts.checked).toBe(3);
    expect(recovered.view.counts.checkIncomplete).toBe(0);
    expect(recovered.view.claims.every((c) => c.assessments.length >= 1)).toBe(true);
    expect(recovered.view.recommendations.length).toBeGreaterThanOrEqual(3);
    expect(recovered.view.checklist[1]!.done).toBe(true);

    const summaryText = reviewSummaryLines(recovered.report, recovered.view).join('\n');
    expect(summaryText).toContain('Checklist:');
    expect(summaryText).toContain('Every selected claim has a finished check');

    const mdRes = await exportLibraryItem({
      headers: headersFor('valid-alice'),
      id,
      format: 'md',
    });
    expect(mdRes.status).toBe(200);
    expect(String(mdRes.body)).toContain('Checklist:');
  });

  it('Investigation Markdown & HTML exports preserve Lens computations, reasoning, citations, and separate Challenge results without leaking hashes/secrets', () => {
    const claimId = crypto.randomUUID();
    const srcId = crypto.randomUUID();
    const spanId = crypto.randomUUID();
    const statement = 'Population decreased from 1.21 billion in 2011 to 1.4 billion in 2023.';
    const rep: InvestigationResponse = {
      schemaVersion: '2.0.0',
      investigationId: crypto.randomUUID(),
      requestId: 'req-secret-1234',
      submittedText: statement,
      status: 'EVALUATION_INCOMPLETE',
      durationMs: 120,
      modelProvenance: { requestedModel: 'gemini-2.5-flash', actualModel: 'gemini-2.5-flash' },
      hasSufficientEvidence: false,
      persisted: true,
      persistenceStatus: 'PERSISTED',
      summary: 'Internal directional inconsistency detected.',
      claims: [
        {
          id: claimId,
          claimText: statement,
          factualStatus: 'FACTUALLY_INACCURATE',
          framingStatus: 'MISLEADING_OMISSION',
          contextNotes: 'The statement asserts a decrease despite rising figures.',
          uncertaintyReasons: [
            {
              code: 'INSUFFICIENT_EVIDENCE',
              message: 'Internal contradiction settled without external citation.',
            },
          ],
        },
      ],
      sources: [
        {
          id: srcId,
          url: RMG_URL,
          title: 'Archive Report',
          trustTier: 'PRIMARY_OFFICIAL',
          snapshotHashSha256: 'a'.repeat(64),
          retrievedAt: '2026-12-08T00:00:00.000Z',
          evaluationStatus: 'EVALUATED',
        },
      ],
      citations: [
        {
          id: crypto.randomUUID(),
          claimId,
          sourceId: srcId,
          sourceUrl: RMG_URL,
          sourceTitle: 'Archive Report',
          quotation: 'Historical archive reference',
          offsets: { startOffset: 0, endOffset: 27 },
          spanHashSha256: 'b'.repeat(64),
          verificationStatus: 'EXACT_MATCH_VERIFIED',
          stance: 'SUPPORTS',
          verdictRole: 'ELIGIBLE_NOT_DECISIVE',
        },
      ],
      statementFraming: {
        id: crypto.randomUUID(),
        statement,
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication: 'Contextual note.',
        evidenceOutcome: 'INSUFFICIENT_EVIDENCE',
        supportingSourceIds: [],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation: 'Insufficient contextual coverage.',
        isVerified: false,
      },
      evidenceCoverage: {
        totalDiscoveredSources: 4,
        evaluatedSources: 1,
        skippedComparisons: 2,
        isBudgetExhausted: true,
        isComplete: false,
      },
      generatedAt: '2026-12-08T00:00:00.000Z',
    };
    const lens = lensForReport(rep).lens;
    const ch: ChallengeResult = ChallengeResultSchema.parse({
      version: 'challenge/1',
      challengeId: crypto.randomUUID(),
      parentInvestigationId: rep.investigationId,
      request: { claimId, mode: 'COUNTEREVIDENCE', target: 'CLAIM' },
      target: { claimId, claimText: statement },
      originalAssessment: {
        factualStatus: 'FACTUALLY_INACCURATE',
        supportingSourceIds: [],
        contradictingSourceIds: [],
      },
      limits: {
        maxQueries: 4,
        maxRounds: 2,
        maxCandidateUrls: 10,
        maxNewSnapshots: 6,
        maxComparisons: 6,
        maxHypothesisRequests: 1,
      },
      strategies: [],
      sources: [
        {
          sourceId: srcId,
          url: RMG_URL,
          title: 'Archive Report',
          trustTier: 'PRIMARY_OFFICIAL',
          evidenceClass: 'ESTABLISHED',
          origin: 'PARENT_INVESTIGATION',
          strategyIds: ['reuse'],
          relation: 'SCOPE_MISMATCH',
          relationBasis: 'Different period scope.',
          passageIds: [],
          eligible: true,
        },
      ],
      passages: [
        {
          id: crypto.randomUUID(),
          sourceId: srcId,
          spanId,
          quotation: 'Archive figure excerpt.',
          startOffset: 0,
          endOffset: 23,
          spanHashSha256: 'c'.repeat(64),
          verificationStatus: 'EXACT_MATCH_VERIFIED',
          stance: 'QUALIFIES',
          origin: 'PARENT_INVESTIGATION',
        },
      ],
      alternativeExplanations: [
        {
          id: 'alt-1',
          text: 'Boundary change hypothesis',
          epistemic: 'MODEL_INFERRED',
          status: 'NO_ELIGIBLE_EVIDENCE_FOUND',
          passageIds: [],
          note: 'Model-proposed hypothesis; not established by evidence.',
        },
      ],
      dependenceSignals: [],
      outcome: 'INSUFFICIENT_EVIDENCE',
      combinedPolicyOutcome: 'INSUFFICIENT',
      combinedPolicyReason: 'NO_DECISIVE_EVIDENCE',
      unresolvedQuestions: [],
      uncertainty: [{ code: 'BOUNDED_SEARCH', message: 'Bounded search.' }],
      coverage: {
        queriesRun: 2,
        roundsRun: 1,
        candidateUrls: 2,
        snapshotsFetched: 1,
        snapshotsReused: 1,
        comparisonsRun: 1,
        complete: true,
        limitations: [],
      },
      resources: {
        modelRequests: 1,
        reservedModelRequests: 7,
        searchRequests: 2,
        fetches: 1,
        durationMs: 50,
      },
      summary: 'Challenge ran 1 comparison without altering the original finding.',
      generatedAt: '2026-12-08T00:05:00.000Z',
    });

    const md = investigationMarkdown(
      rep,
      lens,
      {
        title: 'Export Test',
        module: 'Investigation',
        createdAt: '2026-12-08T00:00:00.000Z',
        exportedAt: '2026-12-08T00:10:00.000Z',
      },
      [ch],
    );
    expect(md).toContain('Evidence evaluation complete: no (incomplete)');
    expect(md).toContain('The statement asserts a decrease despite rising figures.');
    expect(md).toContain('Numerical calculations and assumptions:');
    expect(md).toContain('INTERNAL_CONSISTENCY');
    expect(md).toContain('Challenges (separate from original investigation)');
    expect(md).toContain('never mutates the original investigation verdict');
    expect(md).toContain(
      'Sources discovered: 4; retained in report: 1; evaluated: 1; verdict-establishing or conflicting: 0',
    );
    expect(md).not.toContain('aaaa');
    expect(md).not.toContain('bbbb');
    expect(md).not.toContain('cccc');
    expect(md).not.toContain('req-secret-1234');

    const html = printHtml(md, 'Export Test');
    expect(html).toContain('<h2>Challenges (separate from original investigation)</h2>');
    expect(html).not.toContain('req-secret-1234');
  });
});
