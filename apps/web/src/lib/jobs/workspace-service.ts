import crypto from 'node:crypto';
import {
  MAX_SHARE_LIFETIME_DAYS,
  PgJobRepository,
  PgWorkspaceRepository,
  type ClaimedJob,
  type IDatabaseClient,
  type JobRecord,
} from '@ghostwriter/db';
import {
  FetchError,
  FetchTimeoutError,
  loadValidatedBudgetConfig,
  SafeContentFetchProvider,
  SsrfSecurityError,
} from '@ghostwriter/providers';
import { extractArticle, UrlExtractionError } from '@ghostwriter/ingestion/server';
import { z } from 'zod';
import {
  InvestigationRequestSchema,
  MAX_INGESTION_BODY_BYTES,
  MAX_INPUT_TEXT_LENGTH,
  MAX_RAW_BODY_BYTES,
} from '../api-types';
import {
  IngestionRejectedError,
  parseStoredDocument,
  prepareSubmission,
  signUrlPreview,
  type PreparedDocument,
} from '../ingestion-service';
import { checkSameOrigin } from '../auth/csrf';
import { readAuthConfig } from '../auth/config';
import { isSessionFresh, resolveSession, type AuthenticatedPrincipal } from '../auth/session';
import { getDatabaseClient } from '../db-client';
import {
  checkServerConfiguration,
  getProcessAllowanceState,
  incrementProcessAllowance,
  releaseConcurrencySlot,
  runInvestigationAttempt,
  tryAcquireConcurrencySlot,
} from '../investigation-service';
import { loadVerifiedReport } from '../report-store';
import { JobRunner, type JobRunnerConfig, type JobRunnerDeps } from './job-runner';
import {
  challengeReservation,
  lensForReport,
  loadVerifiedChallenge,
  readChallengeLimits,
  runChallengeAttempt,
  traceForReport,
} from '../challenge-service';
import {
  ChallengeRequestSchema,
  CompareVerificationRequestSchema,
  validateTraceGraph,
  type ChallengeResult,
  type CompareVerification,
} from '@ghostwriter/core';
import {
  PgComparisonRepository,
  PgLibraryRepository,
  PgReviewRepository,
  type LibraryItem,
  type LibraryModule,
} from '@ghostwriter/db';
import { compareLines } from '../compare-format';
import { investigationMarkdown, linesMarkdown, printHtml } from '../report-export';
import { reviewSummaryLines } from '../review-format';
import { diffVersions, type VersionDiff } from '../version-diff';
import {
  ReviewRejectedError,
  buildReviewView,
  checkDocument,
  checksNeeded,
  loadVerifiedReview,
  planChecks,
  prepareReviewSubmission,
  readReviewLimits,
  reviewFingerprint,
  reviewReservation,
  runReviewAttempt,
} from '../review-service';
import {
  CompareRejectedError,
  compareFingerprint,
  compareReservation,
  compareTrace,
  loadVerifiedComparison,
  prepareCompareSubmission,
  readCompareLimits,
  runCompareAttempt,
  verificationStatus,
} from '../compare-service';

export interface ServiceResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

/** Owner-scoped responses must never be cached by a shared cache. */
export const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store, no-cache, must-revalidate',
  Vary: 'Cookie',
};

const fail = (
  status: number,
  error: string,
  message: string,
  headers: Record<string, string> = {},
): ServiceResponse => ({
  status,
  body: { error, message },
  headers: { ...PRIVATE_HEADERS, ...headers },
});

const ok = (body: unknown, status = 200): ServiceResponse => ({
  status,
  body,
  headers: PRIVATE_HEADERS,
});

const intEnv = (name: string, fallback: number, min: number, max: number): number => {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v >= min && v <= max ? v : fallback;
};

export interface WorkspaceLimits {
  maxAttempts: number;
  queueDeadlineMs: number;
  maxActivePerOwner: number;
  maxDailyAttemptsPerOwner: number;
}

export function readWorkspaceLimits(): WorkspaceLimits {
  return {
    maxAttempts: intEnv('JOB_MAX_ATTEMPTS', 2, 1, 5),
    queueDeadlineMs: intEnv('JOB_QUEUE_DEADLINE_MS', 15 * 60_000, 60_000, 24 * 60 * 60_000),
    maxActivePerOwner: intEnv('WORKSPACE_MAX_ACTIVE_JOBS_PER_USER', 2, 1, 20),
    maxDailyAttemptsPerOwner: intEnv('WORKSPACE_DAILY_ATTEMPTS_PER_USER', 5, 1, 500),
  };
}

/** Unsaved investigations expire this many days after creation (default 7). */
export function unsavedRetentionDays(): number {
  return intEnv('UNSAVED_RETENTION_DAYS', 7, 1, 365);
}

export function readJobRunnerConfig(): JobRunnerConfig {
  const budget = loadValidatedBudgetConfig(process.env);
  return {
    leaseMs: intEnv('JOB_LEASE_MS', 30_000, 5_000, 300_000),
    heartbeatMs: intEnv('JOB_HEARTBEAT_MS', 10_000, 1_000, 60_000),
    maxRunning: intEnv('MAX_CONCURRENT_INVESTIGATIONS', 1, 1, 10),
    globalDailyAttemptLimit: intEnv(
      'WORKSPACE_DAILY_ATTEMPTS_GLOBAL',
      intEnv('MAX_PROCESS_INVESTIGATIONS', 25, 1, 10_000),
      1,
      10_000,
    ),
    reservedModelRequests: budget.maxTotalBudget,
    reservedChallengeModelRequests: challengeReservation(),
    reservedCompareModelRequests: compareReservation(),
    reservedReviewModelRequests: reviewReservation(),
    attemptDeadlineMs: budget.serviceDeadlineMs,
    retention: {
      unsavedRetentionDays: unsavedRetentionDays(),
      legacyRetentionDays: intEnv('LEGACY_REPORT_RETENTION_DAYS', 7, 1, 3650),
      ledgerRetentionDays: intEnv('DISPATCH_LEDGER_RETENTION_DAYS', 35, 2, 3650),
      shareRetentionDays: intEnv('SHARE_RECORD_RETENTION_DAYS', 30, 1, 3650),
    },
    purgeIntervalMs: 60 * 60_000,
  };
}

let runnerInstance: JobRunner | null = null;
let runnerOverride: JobRunner | null | undefined;
let backgroundScheduler: (task: () => Promise<void>) => void = (task) => {
  void task();
};

export function setJobRunnerForTesting(runner: JobRunner | null | undefined): void {
  runnerOverride = runner;
}

/** Test seam: run background drains synchronously, or capture them. */
export function setBackgroundSchedulerForTesting(
  scheduler: ((task: () => Promise<void>) => void) | null,
): void {
  backgroundScheduler =
    scheduler ??
    ((task) => {
      void task();
    });
}

export function createDefaultJobRunner(client: IDatabaseClient): JobRunner {
  const deps: JobRunnerDeps = {
    client,
    config: readJobRunnerConfig(),
    acquireSlot: tryAcquireConcurrencySlot,
    releaseSlot: releaseConcurrencySlot,
    isProcessAllowanceExhausted: () => getProcessAllowanceState().exhausted,
    onAttemptAdmitted: incrementProcessAllowance,
    executeAttempt: async (job, ctx) => {
      const configCheck = checkServerConfiguration();
      if (!configCheck.isConfigured) {
        return {
          kind: 'ERROR',
          status: 503,
          errorCode: 'CONFIGURATION_ERROR',
          body: {
            error: 'CONFIGURATION_ERROR',
            message: 'Server-side provider credentials are not configured.',
            requestId: `job-${job.investigationId}`,
          },
        };
      }
      return executeWorkspaceAttempt(client, job, ctx);
    },
  };
  return new JobRunner(deps);
}

/**
 * One worker attempt: loads the job's submitted document (when the job came from a document),
 * then runs the shared investigation attempt. A stored document that no longer parses fails the
 * attempt; the text is never investigated without its document context.
 */
export async function executeWorkspaceAttempt(
  client: IDatabaseClient,
  job: ClaimedJob,
  ctx: Parameters<JobRunnerDeps['executeAttempt']>[1],
  options?: Parameters<typeof runInvestigationAttempt>[0]['options'],
): ReturnType<JobRunnerDeps['executeAttempt']> {
  if (job.jobKind === 'CHALLENGE') {
    return runChallengeAttempt(client, job, ctx, options);
  }
  if (job.jobKind === 'COMPARE') {
    return runCompareAttempt(client, job, ctx, options);
  }
  if (job.jobKind === 'REVIEW') {
    return runReviewAttempt(client, job, ctx, options);
  }
  const stored = await new PgJobRepository(client).findSubmittedDocumentForJob(job.investigationId);
  const inputDocument = stored ? parseStoredDocument(stored) : null;
  if (stored && !inputDocument) {
    return {
      kind: 'ERROR',
      status: 500,
      errorCode: 'SUBMITTED_DOCUMENT_INVALID',
      body: {
        error: 'SUBMITTED_DOCUMENT_INVALID',
        message: 'The stored document could not be read.',
        requestId: `job-${job.investigationId}`,
      },
    };
  }
  const checkParent = inputDocument
    ? await new PgReviewRepository(client).findCheckParent(job.investigationId)
    : null;
  const reviewCheckBlocks =
    checkParent && inputDocument
      ? inputDocument.scope.segments.map((seg) => ({
          blockId: seg.blockId,
          scopeStart: seg.scopeStart,
          scopeEnd: seg.scopeEnd,
        }))
      : undefined;
  return runInvestigationAttempt({
    ...(inputDocument ? { inputDocument } : {}),
    ...(reviewCheckBlocks ? { reviewCheckBlocks } : {}),
    text: job.inputText,
    requestId: `job-${job.investigationId}-${job.attemptCount}`,
    investigationId: job.investigationId,
    signal: ctx.signal,
    deadlineMs: ctx.deadlineMs,
    onStageEvent: ctx.onStageEvent,
    ...(options ? { options } : {}),
  });
}

export function getJobRunner(client: IDatabaseClient): JobRunner {
  if (runnerOverride !== undefined && runnerOverride !== null) return runnerOverride;
  if (!runnerInstance) {
    runnerInstance = createDefaultJobRunner(client);
    if (typeof process !== 'undefined') {
      process.once('SIGTERM', () => runnerInstance?.abortAll('SHUTDOWN'));
    }
  }
  return runnerInstance;
}

/** Starts a drain after the current response; never awaited by the request. */
export function scheduleDrain(client: IDatabaseClient): void {
  if (runnerOverride === null) return;
  const runner = getJobRunner(client);
  backgroundScheduler(() => runner.drain());
}

type Guard =
  | { ok: true; principal: AuthenticatedPrincipal; client: IDatabaseClient }
  | { ok: false; response: ServiceResponse };

/**
 * Every workspace request passes this guard: same-origin for mutations, a valid server-side
 * session, an allowlisted account and a configured database. The owner id used by every query
 * comes from the session only.
 */
export async function requireWorkspace(method: string, headers: Headers): Promise<Guard> {
  const client = getDatabaseClient();
  if (!client || !readAuthConfig().configured) {
    return {
      ok: false,
      response: fail(
        503,
        'WORKSPACE_NOT_CONFIGURED',
        'Private workspaces are not configured on this server.',
      ),
    };
  }
  const origin = checkSameOrigin(method, headers);
  if (!origin.ok) {
    return {
      ok: false,
      response: fail(403, 'CSRF_REJECTED', 'Cross-origin request refused.'),
    };
  }
  const principal = await resolveSession(headers);
  if (!principal) {
    return { ok: false, response: fail(401, 'AUTHENTICATION_REQUIRED', 'Sign in to continue.') };
  }
  if (!principal.isAllowed) {
    return {
      ok: false,
      response: fail(
        403,
        'ACCOUNT_NOT_ALLOWED',
        'This account is not allowed to use the workspace.',
      ),
    };
  }
  return { ok: true, principal, client };
}

const notFound = () => fail(404, 'INVESTIGATION_NOT_FOUND', 'Investigation not found.');
const IdSchema = z.string().uuid();
const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_\-:.]{8,128}$/);

/** Job status as served to its owner. Never includes the input text or lease internals. */
export function toJobStatus(
  job: JobRecord,
  reportStatus: string | null,
  savedAt: string | null = null,
) {
  const expiresAt = savedAt
    ? null
    : new Date(
        new Date(job.createdAt).getTime() + unsavedRetentionDays() * 86_400_000,
      ).toISOString();
  return {
    investigationId: job.investigationId,
    state: job.state,
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    deadlineAt: job.deadlineAt,
    currentStage: job.currentStage,
    stages: job.stageProgress,
    cancelRequested: job.cancelRequestedAt !== null,
    errorCode: job.errorCode,
    reportAvailable: reportStatus !== null,
    reportStatus,
    saved: savedAt !== null,
    savedAt,
    /** When an unsaved investigation will be deleted; null when saved. */
    expiresAt,
  };
}

export async function submitInvestigation(input: {
  method: string;
  headers: Headers;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  const { principal, client } = guard;

  const contentType = input.headers.get('content-type');
  if (!contentType || !contentType.toLowerCase().includes('application/json')) {
    return fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.');
  }
  if (Buffer.byteLength(input.rawBody, 'utf8') > MAX_INGESTION_BODY_BYTES) {
    return fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  const key = IdempotencyKeySchema.safeParse(input.headers.get('idempotency-key') ?? '');
  if (!key.success) {
    return fail(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'An Idempotency-Key header of 8 to 128 characters [A-Za-z0-9_-:.] is required.',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody);
  } catch {
    return fail(400, 'MALFORMED_JSON', 'Request body must be valid JSON.');
  }
  // Two request shapes: the original { text } and { ingestion } for URL, PDF, image and text
  // documents. Plain text bodies keep the original 32 KB limit.
  let inputText: string;
  let prepared: PreparedDocument | undefined;
  const ingestionRaw =
    parsed && typeof parsed === 'object' && 'ingestion' in parsed
      ? (parsed as { ingestion: unknown }).ingestion
      : undefined;
  if (ingestionRaw === undefined) {
    if (Buffer.byteLength(input.rawBody, 'utf8') > MAX_RAW_BODY_BYTES) {
      return fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
    }
    const body = InvestigationRequestSchema.safeParse(parsed);
    if (!body.success) {
      // Fixed message: validation details could echo submitted text.
      return fail(400, 'VALIDATION_ERROR', 'The statement must be 1 to 5000 characters.');
    }
    inputText = body.data.text;
  } else {
    try {
      const submission = await prepareSubmission(principal.userId, ingestionRaw);
      inputText = submission.text;
      if (submission.kind === 'DOCUMENT') prepared = submission.prepared;
    } catch (err) {
      if (err instanceof IngestionRejectedError) {
        return {
          status: err.code === 'SCOPE_TOO_LARGE' ? 413 : 422,
          // Codes and counts only; never document text.
          body: {
            error: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
          headers: PRIVATE_HEADERS,
        };
      }
      throw err;
    }
  }

  const limits = readWorkspaceLimits();
  const now = new Date();
  const jobs = new PgJobRepository(client);
  const outcome = await jobs.submit({
    ownerId: principal.userId,
    investigationId: crypto.randomUUID(),
    idempotencyKey: key.data,
    inputText,
    maxAttempts: limits.maxAttempts,
    deadlineAt: new Date(now.getTime() + limits.queueDeadlineMs),
    now,
    maxActivePerOwner: limits.maxActivePerOwner,
    maxDailyAttemptsPerOwner: limits.maxDailyAttemptsPerOwner,
    ...(prepared
      ? {
          fingerprintExtra: `${prepared.document.documentId}:${prepared.document.textSha256}`,
          submittedDocument: {
            inputKind: prepared.document.kind,
            schemaVersion: prepared.document.schemaVersion,
            document: prepared.document,
            scope: prepared.scope,
            textSha256: prepared.document.textSha256,
            extractedTextSha256: prepared.document.extractedTextSha256,
            artifactVerification:
              prepared.document.provenance.artifact?.verification ?? 'NOT_AVAILABLE',
            correctedBlockCount: prepared.document.blocks.filter((b) => b.corrected).length,
          },
        }
      : {}),
  });

  switch (outcome.kind) {
    case 'IDEMPOTENCY_CONFLICT':
      return fail(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used with a different statement.',
      );
    case 'ACTIVE_LIMIT':
      return fail(
        429,
        'ACTIVE_JOB_LIMIT',
        'You already have the maximum number of queued or running investigations.',
        { 'Retry-After': '30' },
      );
    case 'DAILY_LIMIT':
      return fail(
        429,
        'DAILY_ALLOWANCE_EXHAUSTED',
        'Your daily investigation allowance is used up. It renews over the next 24 hours.',
        { 'Retry-After': '3600' },
      );
    case 'CREATED':
    case 'EXISTING': {
      scheduleDrain(client);
      return ok(
        { ...toJobStatus(outcome.job, null), replayed: outcome.kind === 'EXISTING' },
        outcome.kind === 'CREATED' ? 202 : 200,
      );
    }
  }
}

export async function listInvestigations(input: {
  headers: Headers;
  limit?: string | null;
  before?: string | null;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  const limit = Math.min(Math.max(Number(input.limit) || 20, 1), 100);
  let before: Date | undefined;
  if (input.before) {
    const d = new Date(input.before);
    if (Number.isNaN(d.getTime())) return fail(400, 'INVALID_CURSOR', 'Invalid cursor.');
    before = d;
  }
  const rows = await new PgJobRepository(guard.client).listForOwner(guard.principal.userId, {
    limit,
    createdBefore: before,
  });
  scheduleDrain(guard.client);
  return ok({
    items: rows.map((row) => ({
      ...toJobStatus(row, row.reportStatus, row.savedAt),
      stages: undefined,
      inputPreview: row.inputPreview,
    })),
    nextCursor: rows.length === limit ? rows[rows.length - 1]!.createdAt : null,
  });
}

export async function getInvestigationStatus(input: {
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const jobs = new PgJobRepository(guard.client);
  const job = await jobs.findForOwner(guard.principal.userId, input.id);
  if (!job) return notFound();
  const reportStatus = await jobs.reportStatusForOwner(guard.principal.userId, input.id);
  const owned = await new PgWorkspaceRepository(guard.client).findOwnedInvestigation(
    guard.principal.userId,
    input.id,
  );
  scheduleDrain(guard.client);
  return ok(toJobStatus(job, reportStatus, owned?.savedAt ?? null));
}

export async function cancelInvestigation(input: {
  method: string;
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const outcome = await new PgJobRepository(guard.client).requestCancel({
    ownerId: guard.principal.userId,
    investigationId: input.id,
    now: new Date(),
  });
  if (!outcome) return notFound();
  return ok({ investigationId: input.id, ...outcome }, 202);
}

export async function getInvestigationReport(input: {
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const job = await new PgJobRepository(guard.client).findForOwner(
    guard.principal.userId,
    input.id,
  );
  if (!job) return notFound();
  const loaded = await loadVerifiedReport(guard.client, input.id);
  if (loaded.kind === 'MISSING') {
    return fail(409, 'REPORT_NOT_AVAILABLE', 'No report is stored for this investigation.', {});
  }
  if (loaded.kind === 'INTEGRITY_FAILED') {
    console.error(
      JSON.stringify({
        level: 'ERROR',
        event: 'REPORT_INTEGRITY_FAILED',
        investigationId: input.id,
        reason: loaded.reason,
      }),
    );
    return fail(500, 'REPORT_INTEGRITY_FAILED', 'The stored report failed its integrity checks.');
  }
  return ok(loaded.response);
}

export async function deleteInvestigation(input: {
  method: string;
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const deleted = await new PgWorkspaceRepository(guard.client).deleteOwnedInvestigation(
    guard.principal.userId,
    input.id,
  );
  if (!deleted) return notFound();
  // A running attempt notices at its next heartbeat (lease lost) and discards its results.
  return { status: 204, body: null, headers: PRIVATE_HEADERS };
}

const ShareRequestSchema = z.object({
  lifetimeDays: z.number().int().min(1).max(MAX_SHARE_LIFETIME_DAYS).default(7),
});

export async function createShare(input: {
  method: string;
  headers: Headers;
  id: string;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  let parsedBody: unknown = {};
  if (input.rawBody.trim().length > 0) {
    try {
      parsedBody = JSON.parse(input.rawBody);
    } catch {
      return fail(400, 'MALFORMED_JSON', 'Request body must be valid JSON.');
    }
  }
  const body = ShareRequestSchema.safeParse(parsedBody);
  if (!body.success) {
    return fail(400, 'VALIDATION_ERROR', `lifetimeDays must be 1 to ${MAX_SHARE_LIFETIME_DAYS}.`);
  }
  const created = await new PgWorkspaceRepository(guard.client).createShare({
    ownerId: guard.principal.userId,
    investigationId: input.id,
    lifetimeDays: body.data.lifetimeDays,
    now: new Date(),
  });
  if (!created) return notFound();
  // The token is returned once. The link carries it in the fragment, which browsers do not send
  // to the server or in Referer headers.
  return ok({ ...created.share, token: created.token, sharePath: `/shared#${created.token}` }, 201);
}

export async function listShares(input: {
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const workspace = new PgWorkspaceRepository(guard.client);
  if (!(await workspace.findOwnedInvestigation(guard.principal.userId, input.id)))
    return notFound();
  return ok({ items: await workspace.listShares(guard.principal.userId, input.id) });
}

export async function revokeShare(input: {
  method: string;
  headers: Headers;
  id: string;
  shareId: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success || !IdSchema.safeParse(input.shareId).success) {
    return notFound();
  }
  const revoked = await new PgWorkspaceRepository(guard.client).revokeShare({
    ownerId: guard.principal.userId,
    investigationId: input.id,
    shareId: input.shareId,
    now: new Date(),
  });
  if (!revoked) return notFound();
  return { status: 204, body: null, headers: PRIVATE_HEADERS };
}

const SHARE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Public share retrieval. The token arrives in a header, never in the URL. */
export async function getSharedReport(input: { headers: Headers }): Promise<ServiceResponse> {
  const headers = { ...PRIVATE_HEADERS, 'Referrer-Policy': 'no-referrer' };
  const client = getDatabaseClient();
  const token = input.headers.get('x-share-token')?.trim() ?? '';
  const invalid = {
    status: 404,
    body: { error: 'SHARE_NOT_FOUND', message: 'This share link is invalid, expired or revoked.' },
    headers,
  };
  if (!client || !SHARE_TOKEN.test(token)) return invalid;
  const resolved = await new PgWorkspaceRepository(client).resolveShare(token, new Date());
  if (!resolved) return invalid;
  const loaded = await loadVerifiedReport(client, resolved.investigationId);
  if (loaded.kind !== 'OK') {
    return {
      status: loaded.kind === 'MISSING' ? 404 : 500,
      body: {
        error: loaded.kind === 'MISSING' ? 'SHARE_NOT_FOUND' : 'REPORT_INTEGRITY_FAILED',
        message:
          loaded.kind === 'MISSING'
            ? 'This share link is invalid, expired or revoked.'
            : 'The stored report failed its integrity checks.',
      },
      headers,
    };
  }
  return { status: 200, body: loaded.response, headers };
}

export async function getAccount(input: { headers: Headers }): Promise<ServiceResponse> {
  const authConfigured = readAuthConfig();
  const providers = authConfigured.configured ? Object.keys(authConfigured.config.providers) : [];
  const principal = authConfigured.configured ? await resolveSession(input.headers) : null;
  const client = getDatabaseClient();
  const usage =
    principal && client
      ? await new PgJobRepository(client).usageForOwner(principal.userId, new Date())
      : null;
  const limits = readWorkspaceLimits();
  return ok({
    workspaceEnabled: authConfigured.configured && !!client,
    providers,
    signedIn: !!principal,
    user: principal
      ? { name: principal.name, email: principal.email, allowed: principal.isAllowed }
      : null,
    usage: usage
      ? {
          attemptsLast24h: usage.attempts,
          uncertainAttemptsLast24h: usage.uncertainAttempts,
          dailyAttemptLimit: limits.maxDailyAttemptsPerOwner,
        }
      : null,
  });
}

export async function deleteAccount(input: {
  method: string;
  headers: Headers;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (input.headers.get('x-confirm-delete') !== 'DELETE MY ACCOUNT') {
    return fail(
      400,
      'CONFIRMATION_REQUIRED',
      'Send the header X-Confirm-Delete: DELETE MY ACCOUNT to confirm.',
    );
  }
  if (!isSessionFresh(guard.principal)) {
    return fail(403, 'REAUTHENTICATION_REQUIRED', 'Sign in again before deleting your account.');
  }
  const result = await new PgWorkspaceRepository(guard.client).deleteAccount(
    guard.principal.userId,
  );
  if (!result.deleted) return fail(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
  return ok({ deleted: true, investigationsDeleted: result.investigations });
}

export async function signOutEverywhere(input: {
  method: string;
  headers: Headers;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  const revoked = await new PgWorkspaceRepository(guard.client).revokeAllSessions(
    guard.principal.userId,
  );
  return ok({ revokedSessions: revoked });
}

/**
 * Saves (kept until deletion) or unsaves (expires after the unsaved retention period counted
 * from creation) one of the caller's investigations.
 */
export async function setInvestigationSaved(input: {
  method: string;
  headers: Headers;
  id: string;
  saved: boolean;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const result = await new PgWorkspaceRepository(guard.client).setSaved({
    ownerId: guard.principal.userId,
    investigationId: input.id,
    saved: input.saved,
    now: new Date(),
  });
  if (!result) return notFound();
  return ok({
    investigationId: input.id,
    saved: result.savedAt !== null,
    savedAt: result.savedAt,
    expiresAt: result.savedAt
      ? null
      : new Date(
          new Date(result.createdAt).getTime() + unsavedRetentionDays() * 86_400_000,
        ).toISOString(),
  });
}

const UrlPreviewSchema = z.object({ url: z.string().trim().min(8).max(2048) });

/** Per-user URL preview throttle (in memory, per instance). Previews use no AI quota. */
const previewHits = new Map<string, number[]>();
const PREVIEW_WINDOW_MS = 10 * 60_000;
const PREVIEW_MAX = 20;

const MAX_PREVIEWS_IN_FLIGHT = 1;
let previewsInFlight = 0;

export function resetPreviewThrottleForTesting(): void {
  previewHits.clear();
  previewsInFlight = 0;
}

let fetchProviderFactory: () => {
  fetchRawDocument: SafeContentFetchProvider['fetchRawDocument'];
} = () => new SafeContentFetchProvider({ maxBytes: 2 * 1024 * 1024, maxRedirects: 4 });

export function setUrlFetchProviderForTesting(
  factory: (() => { fetchRawDocument: SafeContentFetchProvider['fetchRawDocument'] }) | null,
): void {
  fetchProviderFactory =
    factory ?? (() => new SafeContentFetchProvider({ maxBytes: 2 * 1024 * 1024, maxRedirects: 4 }));
}

/**
 * Fetches and extracts a web page for preview. Runs the existing SSRF-safe fetcher (https only,
 * DNS validated at lookup and connection, every redirect revalidated, one deadline for the
 * chain, byte limits before and after decoding, textual content only, no cookies or
 * credentials) and Readability. Returns the normalized document with a server attestation. No
 * model or search call is made and no AI quota is used. The URL is never logged.
 */
export async function previewUrl(input: {
  method: string;
  headers: Headers;
  rawBody: string;
  signal?: AbortSignal;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (Buffer.byteLength(input.rawBody, 'utf8') > 8 * 1024) {
    return fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(input.rawBody);
  } catch {
    return fail(400, 'MALFORMED_JSON', 'Request body must be valid JSON.');
  }
  const body = UrlPreviewSchema.safeParse(parsedBody);
  if (!body.success) return fail(400, 'INVALID_URL', 'Enter a full https:// address.');
  let target: URL;
  try {
    target = new URL(body.data.url);
  } catch {
    return fail(400, 'INVALID_URL', 'Enter a full https:// address.');
  }
  if (target.protocol !== 'https:') {
    return fail(400, 'URL_NOT_ALLOWED', 'Only https:// pages can be fetched.');
  }
  if (target.username || target.password) {
    return fail(400, 'URL_NOT_ALLOWED', 'Addresses containing credentials are not accepted.');
  }

  const now = Date.now();
  const hits = (previewHits.get(guard.principal.userId) ?? []).filter(
    (t) => now - t < PREVIEW_WINDOW_MS,
  );
  if (hits.length >= PREVIEW_MAX) {
    return fail(429, 'PREVIEW_THROTTLED', 'Too many page previews. Try again in a few minutes.', {
      'Retry-After': '120',
    });
  }
  // One extraction at a time per process: parsing a 2 MB page measured about 180 MB of peak
  // resident memory (docs/evaluation/ingestion-server-memory.json), and the instance has 512 MB.
  if (previewsInFlight >= MAX_PREVIEWS_IN_FLIGHT) {
    return fail(503, 'PREVIEW_BUSY', 'Another page is being loaded. Try again in a few seconds.', {
      'Retry-After': '5',
    });
  }
  hits.push(now);
  previewHits.set(guard.principal.userId, hits);
  previewsInFlight++;

  try {
    const raw = await fetchProviderFactory().fetchRawDocument(target.toString(), 15_000, {
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const document = await extractArticle(raw);
    const attestation = signUrlPreview(guard.principal.userId, document);
    return ok({ document, attestation });
  } catch (err) {
    const name = err instanceof Error ? err.name : 'UnknownError';
    console.error(JSON.stringify({ level: 'WARN', event: 'URL_PREVIEW_FAILED', errorClass: name }));
    if (input.signal?.aborted) return fail(499, 'CANCELLED', 'The preview was cancelled.');
    if (err instanceof UrlExtractionError) {
      return fail(
        422,
        'NO_ARTICLE_TEXT',
        'No readable article text was found. Paste the text instead.',
      );
    }
    if (err instanceof SsrfSecurityError) {
      return fail(
        400,
        'URL_NOT_ALLOWED',
        'This address cannot be fetched (private, internal or non-https).',
      );
    }
    if (err instanceof FetchTimeoutError) {
      return fail(
        504,
        'FETCH_TIMEOUT',
        'The page took too long to respond. Paste the text instead.',
      );
    }
    if (err instanceof FetchError) {
      const status = err.statusCode;
      if (status === 401 || status === 402 || status === 403) {
        return fail(
          502,
          'ACCESS_RESTRICTED',
          'The page refused access (login, paywall or bot protection). Deypth does not bypass these; paste the text instead.',
        );
      }
      return fail(502, 'FETCH_FAILED', 'The page could not be retrieved. Paste the text instead.');
    }
    throw err;
  } finally {
    previewsInFlight--;
  }
}

/** The stored submitted document of an owned investigation (original and corrected text). */
export async function getSubmittedDocument(input: {
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const stored = await new PgJobRepository(guard.client).findSubmittedDocumentForOwner(
    guard.principal.userId,
    input.id,
  );
  if (!stored) return notFound();
  return ok({ document: stored.document, scope: stored.scope, createdAt: stored.createdAt });
}

// ---------------------------------------------------------------------------
// Phase 8: analysis (Lens and Trace) and Challenge
// ---------------------------------------------------------------------------

const MAX_CHALLENGE_BODY_BYTES = 4 * 1024;
const MAX_CHALLENGES_IN_TRACE = 10;

/** What a Challenge may consume, shown to the user before they start one. */
async function challengePolicy(client: IDatabaseClient, ownerId: string) {
  const limits = readChallengeLimits();
  const workspace = readWorkspaceLimits();
  const usage = await new PgJobRepository(client).usageForOwner(ownerId, new Date());
  return {
    limits,
    reservedModelRequests: challengeReservation(limits),
    attemptsPerChallenge: { min: 1, max: workspace.maxAttempts },
    dailyAttemptsUsed: usage.attempts,
    dailyAttemptLimit: workspace.maxDailyAttemptsPerOwner,
    note: 'A Challenge counts against the same daily allowance as an investigation. Limits are upper bounds; it usually uses fewer requests. It sends the claim text and derived search queries to the same AI and search providers as an investigation.',
  };
}

/**
 * Lens, Trace and Challenges of an owned investigation. Lens is the stored analysis (or derived on
 * read for reports stored before Phase 8); Trace is built deterministically from the verified
 * report and verified Challenge results, and validated before it is served.
 */
export async function getInvestigationAnalysis(input: {
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const jobs = new PgJobRepository(guard.client);
  const job = await jobs.findForOwner(guard.principal.userId, input.id);
  if (!job || job.jobKind !== 'INVESTIGATION') return notFound();
  const loaded = await loadVerifiedReport(guard.client, input.id);
  if (loaded.kind === 'MISSING') {
    return fail(409, 'REPORT_NOT_AVAILABLE', 'No report is stored for this investigation.');
  }
  if (loaded.kind === 'INTEGRITY_FAILED') {
    return fail(500, 'REPORT_INTEGRITY_FAILED', 'The stored report failed its integrity checks.');
  }
  const report = loaded.response;
  const { lens, source } = lensForReport(report);
  const links = await jobs.listChallengesForOwner(guard.principal.userId, input.id);
  const results: ChallengeResult[] = [];
  const challenges = [];
  for (const link of links) {
    let result: ChallengeResult | null = null;
    let integrity: string | null = null;
    if (link.outcome && results.length < MAX_CHALLENGES_IN_TRACE) {
      const verified = await loadVerifiedChallenge(
        guard.client,
        guard.principal.userId,
        link.childInvestigationId,
      );
      if (verified.kind === 'OK') {
        result = verified.result;
        results.push(verified.result);
      } else if (verified.kind === 'INTEGRITY_FAILED') {
        integrity = verified.reason;
      }
    }
    challenges.push({
      challengeId: link.childInvestigationId,
      targetClaimId: link.targetClaimId,
      mode: link.mode,
      createdAt: link.createdAt,
      state: link.job?.state ?? 'UNKNOWN',
      errorCode: link.job?.errorCode ?? null,
      cancelRequested:
        link.job?.cancelRequestedAt !== null && link.job?.cancelRequestedAt !== undefined,
      outcome: link.outcome,
      ...(integrity ? { integrityFailure: integrity } : {}),
      ...(result ? { summary: result.summary } : {}),
    });
  }
  const trace = traceForReport(report, lens, results);
  const valid = validateTraceGraph(trace);
  if (!valid.ok) {
    console.error(
      JSON.stringify({
        level: 'ERROR',
        event: 'TRACE_INTEGRITY_FAILED',
        investigationId: input.id,
        issues: valid.issues.length,
      }),
    );
    return fail(500, 'TRACE_INTEGRITY_FAILED', 'The evidence graph failed its integrity checks.');
  }
  scheduleDrain(guard.client);
  return ok({
    investigationId: input.id,
    lens,
    lensSource: source,
    trace,
    challenges,
    challengePolicy: await challengePolicy(guard.client, guard.principal.userId),
  });
}

/** Queues a Challenge of one claim. Requires an Idempotency-Key. Returns 202. */
export async function createChallenge(input: {
  method: string;
  headers: Headers;
  id: string;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  const { principal, client } = guard;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const contentType = input.headers.get('content-type');
  if (!contentType || !contentType.toLowerCase().includes('application/json')) {
    return fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.');
  }
  if (Buffer.byteLength(input.rawBody, 'utf8') > MAX_CHALLENGE_BODY_BYTES) {
    return fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  const key = IdempotencyKeySchema.safeParse(input.headers.get('idempotency-key') ?? '');
  if (!key.success) {
    return fail(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'An Idempotency-Key header of 8 to 128 characters [A-Za-z0-9_-:.] is required.',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody);
  } catch {
    return fail(400, 'MALFORMED_JSON', 'Request body must be valid JSON.');
  }
  const request = ChallengeRequestSchema.safeParse(parsed);
  if (!request.success) {
    return fail(400, 'VALIDATION_ERROR', 'Expected { claimId, mode, target }.');
  }
  const jobs = new PgJobRepository(client);
  const parentJob = await jobs.findForOwner(principal.userId, input.id);
  // Only an owned investigation can be challenged; a Challenge cannot itself be challenged.
  if (!parentJob || parentJob.jobKind !== 'INVESTIGATION') return notFound();
  const loaded = await loadVerifiedReport(client, input.id);
  if (loaded.kind !== 'OK') {
    return fail(
      409,
      'REPORT_NOT_AVAILABLE',
      'Only an investigation with a verified report can be challenged.',
    );
  }
  const claim = loaded.response.claims.find((c) => c.id === request.data.claimId);
  if (!claim) return fail(422, 'CLAIM_NOT_FOUND', 'The claim is not part of this investigation.');

  const limits = readWorkspaceLimits();
  const now = new Date();
  const outcome = await jobs.submit({
    ownerId: principal.userId,
    investigationId: crypto.randomUUID(),
    idempotencyKey: key.data,
    inputText: claim.claimText,
    maxAttempts: limits.maxAttempts,
    deadlineAt: new Date(now.getTime() + limits.queueDeadlineMs),
    now,
    maxActivePerOwner: limits.maxActivePerOwner,
    maxDailyAttemptsPerOwner: limits.maxDailyAttemptsPerOwner,
    fingerprintExtra: `challenge:${input.id}:${request.data.claimId}:${request.data.mode}:${request.data.target}`,
    challenge: {
      parentInvestigationId: input.id,
      targetClaimId: request.data.claimId,
      mode: request.data.mode,
      request: request.data,
    },
  });
  switch (outcome.kind) {
    case 'IDEMPOTENCY_CONFLICT':
      return fail(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used with a different request.',
      );
    case 'ACTIVE_LIMIT':
      return fail(
        429,
        'ACTIVE_JOB_LIMIT',
        'You already have the maximum number of queued or running jobs.',
        { 'Retry-After': '30' },
      );
    case 'DAILY_LIMIT':
      return fail(
        429,
        'DAILY_ALLOWANCE_EXHAUSTED',
        'Your daily allowance is used up. It renews over the next 24 hours.',
        { 'Retry-After': '3600' },
      );
    case 'CREATED':
    case 'EXISTING':
      scheduleDrain(client);
      return ok(
        {
          challengeId: outcome.job.investigationId,
          parentInvestigationId: input.id,
          ...toJobStatus(outcome.job, null),
          replayed: outcome.kind === 'EXISTING',
        },
        outcome.kind === 'CREATED' ? 202 : 200,
      );
  }
}

/** One Challenge: its job state and, when finished, the verified result. */
export async function getChallenge(input: {
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const jobs = new PgJobRepository(guard.client);
  const link = await jobs.findChallengeLinkForOwner(guard.principal.userId, input.id);
  const job = link ? await jobs.findForOwner(guard.principal.userId, input.id) : null;
  if (!link || !job) return notFound();
  const verified = await loadVerifiedChallenge(guard.client, guard.principal.userId, input.id);
  if (verified.kind === 'INTEGRITY_FAILED') {
    console.error(
      JSON.stringify({
        level: 'ERROR',
        event: 'CHALLENGE_INTEGRITY_FAILED',
        investigationId: input.id,
        reason: verified.reason,
      }),
    );
    return fail(
      500,
      'CHALLENGE_INTEGRITY_FAILED',
      'The stored Challenge result failed its integrity checks.',
    );
  }
  scheduleDrain(guard.client);
  return ok({
    challengeId: input.id,
    parentInvestigationId: link.parentInvestigationId,
    targetClaimId: link.targetClaimId,
    mode: link.mode,
    status: toJobStatus(job, null),
    result: verified.kind === 'OK' ? verified.result : null,
  });
}

// ---------------------------------------------------------------------------
// Phase 9: Narrative Compare
// ---------------------------------------------------------------------------

const MAX_VERIFICATION_BODY_BYTES = 4 * 1024;
const MAX_VERIFICATIONS_PER_COMPARISON = 10;
const comparisonNotFound = () => fail(404, 'COMPARISON_NOT_FOUND', 'Comparison not found.');

/** What a comparison and a verification may consume, shown before the user starts either. */
async function comparePolicy(client: IDatabaseClient, ownerId: string) {
  const limits = readCompareLimits();
  const workspace = readWorkspaceLimits();
  const budget = loadValidatedBudgetConfig(process.env);
  const usage = await new PgJobRepository(client).usageForOwner(ownerId, new Date());
  return {
    limits,
    reservedModelRequests: compareReservation(limits),
    expectedModelRequests: {
      extraction: 'one per document',
      adjudication:
        'none: semantic adjudication (compare-adjudication/v1) is not qualified for any model in this build',
    },
    searchRequests: 0,
    verificationReservedModelRequests: budget.maxTotalBudget,
    attemptsPerComparison: { min: 1, max: workspace.maxAttempts },
    dailyAttemptsUsed: usage.attempts,
    dailyAttemptLimit: workspace.maxDailyAttemptsPerOwner,
    note: 'A comparison counts against the same daily allowance as an investigation. It sends each document’s selected text to the same AI provider as an investigation and makes no search request. External verification is a separate investigation with its own cost.',
  };
}

function submitOutcomeResponse(
  outcome: Awaited<ReturnType<PgJobRepository['submit']>>,
  client: IDatabaseClient,
  extra: Record<string, unknown> = {},
): ServiceResponse {
  switch (outcome.kind) {
    case 'IDEMPOTENCY_CONFLICT':
      return fail(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used with a different request.',
      );
    case 'ACTIVE_LIMIT':
      return fail(
        429,
        'ACTIVE_JOB_LIMIT',
        'You already have the maximum number of queued or running jobs.',
        {
          'Retry-After': '30',
        },
      );
    case 'DAILY_LIMIT':
      return fail(
        429,
        'DAILY_ALLOWANCE_EXHAUSTED',
        'Your daily allowance is used up. It renews over the next 24 hours.',
        {
          'Retry-After': '3600',
        },
      );
    case 'CREATED':
    case 'EXISTING':
      scheduleDrain(client);
      return ok(
        { ...extra, ...toJobStatus(outcome.job, null), replayed: outcome.kind === 'EXISTING' },
        outcome.kind === 'CREATED' ? 202 : 200,
      );
  }
}

/** Queues a comparison of two to four verified documents. Requires an Idempotency-Key. */
export async function submitComparison(input: {
  method: string;
  headers: Headers;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  const { principal, client } = guard;
  const contentType = input.headers.get('content-type');
  if (!contentType || !contentType.toLowerCase().includes('application/json')) {
    return fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.');
  }
  // Up to four documents, each within the single-document ingestion body limit.
  if (Buffer.byteLength(input.rawBody, 'utf8') > MAX_INGESTION_BODY_BYTES * 2) {
    return fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  const key = IdempotencyKeySchema.safeParse(input.headers.get('idempotency-key') ?? '');
  if (!key.success) {
    return fail(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'An Idempotency-Key header of 8 to 128 characters [A-Za-z0-9_-:.] is required.',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody);
  } catch {
    return fail(400, 'MALFORMED_JSON', 'Request body must be valid JSON.');
  }
  let documents;
  try {
    documents = await prepareCompareSubmission(principal.userId, parsed);
  } catch (err) {
    if (err instanceof CompareRejectedError) {
      // Codes, slot numbers and counts only; never document text.
      return {
        status: err.status,
        body: {
          error: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
        headers: PRIVATE_HEADERS,
      };
    }
    throw err;
  }
  const limits = readWorkspaceLimits();
  const now = new Date();
  const comparisonId = crypto.randomUUID();
  const outcome = await new PgJobRepository(client).submit({
    ownerId: principal.userId,
    investigationId: comparisonId,
    idempotencyKey: key.data,
    // The worker reads the documents from comparison_documents; only labels are kept here.
    inputText: `Comparison: ${documents.map((d) => d.label).join(' | ')}`.slice(0, 1000),
    maxAttempts: limits.maxAttempts,
    deadlineAt: new Date(now.getTime() + limits.queueDeadlineMs),
    now,
    maxActivePerOwner: limits.maxActivePerOwner,
    maxDailyAttemptsPerOwner: limits.maxDailyAttemptsPerOwner,
    fingerprintExtra: `compare:${compareFingerprint(documents)}`,
    compare: { documents },
  });
  return submitOutcomeResponse(outcome, client, {
    comparisonId:
      outcome.kind === 'CREATED' || outcome.kind === 'EXISTING'
        ? outcome.job.investigationId
        : undefined,
  });
}

export async function listComparisons(input: { headers: Headers }): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  const rows = await new PgComparisonRepository(guard.client).listForOwner(
    guard.principal.userId,
    50,
  );
  scheduleDrain(guard.client);
  return ok({
    items: rows.map((r) => ({
      comparisonId: r.job.investigationId,
      ...toJobStatus(r.job, r.resultStatus, r.savedAt),
      stages: undefined,
      resultStatus: r.resultStatus,
      labels: r.labels,
    })),
    policy: await comparePolicy(guard.client, guard.principal.userId),
  });
}

/** One comparison: job state, the verified report, linked verifications, Trace and the policy. */
export async function getComparison(input: {
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return comparisonNotFound();
  const ownerId = guard.principal.userId;
  const job = await new PgJobRepository(guard.client).findForOwner(ownerId, input.id);
  if (!job || job.jobKind !== 'COMPARE') return comparisonNotFound();
  const repo = new PgComparisonRepository(guard.client);
  const owned = await new PgWorkspaceRepository(guard.client).findOwnedInvestigation(
    ownerId,
    input.id,
  );
  const loaded = await loadVerifiedComparison(guard.client, ownerId, input.id);
  if (loaded.kind === 'INTEGRITY_FAILED') {
    console.error(
      JSON.stringify({
        level: 'ERROR',
        event: 'COMPARISON_INTEGRITY_FAILED',
        comparisonId: input.id,
        reason: loaded.reason,
      }),
    );
    return fail(
      500,
      'COMPARISON_INTEGRITY_FAILED',
      'The stored comparison failed its integrity checks.',
    );
  }
  const links = await repo.listVerificationsForOwner(ownerId, input.id);
  const verifications: CompareVerification[] = [];
  for (const link of links.slice(0, MAX_VERIFICATIONS_PER_COMPARISON)) {
    verifications.push(await verificationStatus(guard.client, link));
  }
  const documents = await repo.findDocumentsForOwner(ownerId, input.id);
  let trace = null;
  if (loaded.kind === 'OK') {
    trace = compareTrace(loaded.report, verifications);
    const valid = validateTraceGraph(trace);
    if (!valid.ok) {
      console.error(
        JSON.stringify({
          level: 'ERROR',
          event: 'TRACE_INTEGRITY_FAILED',
          comparisonId: input.id,
          issues: valid.issues.length,
        }),
      );
      return fail(
        500,
        'TRACE_INTEGRITY_FAILED',
        'The comparison graph failed its integrity checks.',
      );
    }
  }
  scheduleDrain(guard.client);
  return ok({
    comparisonId: input.id,
    status: toJobStatus(
      job,
      loaded.kind === 'OK' ? loaded.report.status : null,
      owned?.savedAt ?? null,
    ),
    labels: documents.map((d) => d.label),
    report: loaded.kind === 'OK' ? loaded.report : null,
    // Selected text of each document, for side-by-side passages. Owner-only.
    documents:
      loaded.kind === 'OK'
        ? loaded.documents.map((d) => ({
            documentId: d.document.documentId,
            label: d.record.label,
            kind: d.document.kind,
            scopeText: d.scope.text,
            selectedChars: d.scope.selectedChars,
            totalChars: d.scope.totalChars,
          }))
        : [],
    verifications,
    trace,
    policy: await comparePolicy(guard.client, ownerId),
  });
}

export async function deleteComparison(input: {
  method: string;
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return comparisonNotFound();
  const job = await new PgJobRepository(guard.client).findForOwner(
    guard.principal.userId,
    input.id,
  );
  if (!job || job.jobKind !== 'COMPARE') return comparisonNotFound();
  // Cancels a running attempt first; its lease then fails to finalize and nothing is stored.
  await new PgJobRepository(guard.client).requestCancel({
    ownerId: guard.principal.userId,
    investigationId: input.id,
    now: new Date(),
  });
  const deleted = await new PgWorkspaceRepository(guard.client).deleteOwnedInvestigation(
    guard.principal.userId,
    input.id,
  );
  return deleted ? ok({ deleted: true }) : comparisonNotFound();
}

export async function cancelComparison(input: {
  method: string;
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return comparisonNotFound();
  const jobs = new PgJobRepository(guard.client);
  const job = await jobs.findForOwner(guard.principal.userId, input.id);
  if (!job || job.jobKind !== 'COMPARE') return comparisonNotFound();
  const res = await jobs.requestCancel({
    ownerId: guard.principal.userId,
    investigationId: input.id,
    now: new Date(),
  });
  if (!res) return comparisonNotFound();
  scheduleDrain(guard.client);
  return ok(res, 202);
}

/**
 * Re-runs a finished comparison that did not complete, as a new comparison of the same stored
 * documents (no re-upload). The original record is kept unchanged. Requires an Idempotency-Key.
 */
export async function retryComparison(input: {
  method: string;
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return comparisonNotFound();
  const key = IdempotencyKeySchema.safeParse(input.headers.get('idempotency-key') ?? '');
  if (!key.success) {
    return fail(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'An Idempotency-Key header of 8 to 128 characters [A-Za-z0-9_-:.] is required.',
    );
  }
  const ownerId = guard.principal.userId;
  const jobs = new PgJobRepository(guard.client);
  const job = await jobs.findForOwner(ownerId, input.id);
  if (!job || job.jobKind !== 'COMPARE') return comparisonNotFound();
  if (job.state === 'QUEUED' || job.state === 'RUNNING' || job.state === 'COMPLETED') {
    return fail(
      409,
      'RETRY_NOT_ALLOWED',
      'Only a failed, cancelled, interrupted or partial comparison can be retried.',
    );
  }
  const records = await new PgComparisonRepository(guard.client).findDocumentsForOwner(
    ownerId,
    input.id,
  );
  if (records.length < 2) return comparisonNotFound();
  const documents = records.map(({ createdAt: _c, ...rest }) => {
    void _c;
    return rest;
  });
  const limits = readWorkspaceLimits();
  const now = new Date();
  const outcome = await jobs.submit({
    ownerId,
    investigationId: crypto.randomUUID(),
    idempotencyKey: key.data,
    inputText: `Comparison: ${documents.map((d) => d.label).join(' | ')}`.slice(0, 1000),
    maxAttempts: limits.maxAttempts,
    deadlineAt: new Date(now.getTime() + limits.queueDeadlineMs),
    now,
    maxActivePerOwner: limits.maxActivePerOwner,
    maxDailyAttemptsPerOwner: limits.maxDailyAttemptsPerOwner,
    fingerprintExtra: `compare-retry:${input.id}:${compareFingerprint(documents)}`,
    compare: { documents },
  });
  return submitOutcomeResponse(outcome, guard.client, {
    comparisonId:
      outcome.kind === 'CREATED' || outcome.kind === 'EXISTING'
        ? outcome.job.investigationId
        : undefined,
    retriedFrom: input.id,
  });
}

/**
 * Queues an external verification: a normal investigation of the original wording of one to four
 * selected claims of an owned, verified comparison, linked to it. User-triggered only; the
 * comparison itself is never modified. Requires an Idempotency-Key.
 */
export async function createComparisonVerification(input: {
  method: string;
  headers: Headers;
  id: string;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return comparisonNotFound();
  const contentType = input.headers.get('content-type');
  if (!contentType || !contentType.toLowerCase().includes('application/json')) {
    return fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.');
  }
  if (Buffer.byteLength(input.rawBody, 'utf8') > MAX_VERIFICATION_BODY_BYTES) {
    return fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  const key = IdempotencyKeySchema.safeParse(input.headers.get('idempotency-key') ?? '');
  if (!key.success) {
    return fail(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'An Idempotency-Key header of 8 to 128 characters [A-Za-z0-9_-:.] is required.',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody);
  } catch {
    return fail(400, 'MALFORMED_JSON', 'Request body must be valid JSON.');
  }
  const request = CompareVerificationRequestSchema.safeParse(parsed);
  if (!request.success)
    return fail(400, 'VALIDATION_ERROR', 'Expected { claimIds: [1 to 4 claim ids] }.');
  const ownerId = guard.principal.userId;
  const job = await new PgJobRepository(guard.client).findForOwner(ownerId, input.id);
  if (!job || job.jobKind !== 'COMPARE') return comparisonNotFound();
  const loaded = await loadVerifiedComparison(guard.client, ownerId, input.id);
  if (loaded.kind !== 'OK') {
    return fail(
      409,
      'COMPARISON_NOT_AVAILABLE',
      'Only a comparison with a verified report can be verified externally.',
    );
  }
  const ids = [...new Set(request.data.claimIds)];
  const claims = ids.map((id) => loaded.report.claims.find((c) => c.id === id));
  if (claims.some((c) => !c || !c.span)) {
    return fail(
      422,
      'CLAIM_NOT_FOUND',
      'Every selected claim must be a located claim of this comparison.',
    );
  }
  const existing = await new PgComparisonRepository(guard.client).listVerificationsForOwner(
    ownerId,
    input.id,
  );
  if (existing.length >= MAX_VERIFICATIONS_PER_COMPARISON) {
    return fail(
      429,
      'VERIFICATION_LIMIT',
      `At most ${MAX_VERIFICATIONS_PER_COMPARISON} verifications can be linked to one comparison.`,
    );
  }
  // The original document wording of each claim, not the extractor's paraphrase. Refused, never
  // truncated, when it exceeds the investigation input limit.
  const text = claims.map((c) => c!.span!.quote).join('\n\n');
  if (text.length > MAX_INPUT_TEXT_LENGTH) {
    return fail(
      413,
      'VERIFICATION_TOO_LARGE',
      `The selected claims total ${text.length} characters; an investigation accepts ${MAX_INPUT_TEXT_LENGTH}. Select fewer claims.`,
    );
  }
  const limits = readWorkspaceLimits();
  const now = new Date();
  const outcome = await new PgJobRepository(guard.client).submit({
    ownerId,
    investigationId: crypto.randomUUID(),
    idempotencyKey: key.data,
    inputText: text,
    maxAttempts: limits.maxAttempts,
    deadlineAt: new Date(now.getTime() + limits.queueDeadlineMs),
    now,
    maxActivePerOwner: limits.maxActivePerOwner,
    maxDailyAttemptsPerOwner: limits.maxDailyAttemptsPerOwner,
    fingerprintExtra: `compare-verify:${input.id}:${[...ids].sort().join(',')}`,
    comparisonVerification: { comparisonId: input.id, claimIds: ids },
  });
  return submitOutcomeResponse(outcome, guard.client, {
    verificationId:
      outcome.kind === 'CREATED' || outcome.kind === 'EXISTING'
        ? outcome.job.investigationId
        : undefined,
    comparisonId: input.id,
  });
}

// ---------------------------------------------------------------------------
// Phase 10: Editorial Review
// ---------------------------------------------------------------------------

const reviewNotFound = () => fail(404, 'REVIEW_NOT_FOUND', 'Review not found.');
const MAX_REVIEW_BODY_BYTES = 16 * 1024;

/** What triage and checks may consume, shown before the user starts either. */
async function reviewPolicy(client: IDatabaseClient, ownerId: string, selectedCount = 0) {
  const limits = readReviewLimits();
  const workspace = readWorkspaceLimits();
  const budget = loadValidatedBudgetConfig(process.env);
  const usage = await new PgJobRepository(client).usageForOwner(ownerId, new Date());
  const checks = checksNeeded(selectedCount, limits);
  return {
    limits,
    triageReservedModelRequests: reviewReservation(limits),
    triageSearchRequests: 0,
    checkReservedModelRequests: budget.maxTotalBudget,
    checksForSelection: checks,
    reservedModelRequestsForSelection: checks * budget.maxTotalBudget,
    dailyAttemptsUsed: usage.attempts,
    dailyAttemptLimit: workspace.maxDailyAttemptsPerOwner,
    activeJobLimit: workspace.maxActivePerOwner,
    note: 'Triage counts as one daily attempt and sends the selected draft text, in segments, to the same AI provider as an investigation; it makes no search request. Each check is an ordinary investigation of up to three claims’ original wording: one daily attempt, the investigation reservation and web searches. Checks beyond your active-job or daily limit are not queued; queue them later.',
  };
}

function reviewRejection(err: ReviewRejectedError): ServiceResponse {
  // Codes and counts only; never draft text.
  return {
    status: err.status,
    body: {
      error: err.code,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    },
    headers: PRIVATE_HEADERS,
  };
}

/** Queues triage of a verified draft. Requires an Idempotency-Key. */
export async function submitReview(input: {
  method: string;
  headers: Headers;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  const { principal, client } = guard;
  const contentType = input.headers.get('content-type');
  if (!contentType || !contentType.toLowerCase().includes('application/json')) {
    return fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.');
  }
  if (Buffer.byteLength(input.rawBody, 'utf8') > MAX_INGESTION_BODY_BYTES) {
    return fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  const key = IdempotencyKeySchema.safeParse(input.headers.get('idempotency-key') ?? '');
  if (!key.success) {
    return fail(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'An Idempotency-Key header of 8 to 128 characters [A-Za-z0-9_-:.] is required.',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody);
  } catch {
    return fail(400, 'MALFORMED_JSON', 'Request body must be valid JSON.');
  }
  let draft;
  try {
    draft = await prepareReviewSubmission(principal.userId, parsed);
  } catch (err) {
    if (err instanceof ReviewRejectedError) return reviewRejection(err);
    throw err;
  }
  const limits = readWorkspaceLimits();
  const now = new Date();
  const outcome = await new PgJobRepository(client).submit({
    ownerId: principal.userId,
    investigationId: crypto.randomUUID(),
    idempotencyKey: key.data,
    // The worker reads the draft from review_drafts; the job keeps only a label.
    inputText: `Editorial review (${draft.inputKind.toLowerCase()} draft)`,
    maxAttempts: limits.maxAttempts,
    deadlineAt: new Date(now.getTime() + limits.queueDeadlineMs),
    now,
    maxActivePerOwner: limits.maxActivePerOwner,
    maxDailyAttemptsPerOwner: limits.maxDailyAttemptsPerOwner,
    fingerprintExtra: `review:${reviewFingerprint(draft)}`,
    review: { draft },
  });
  return submitOutcomeResponse(outcome, client, {
    reviewId:
      outcome.kind === 'CREATED' || outcome.kind === 'EXISTING'
        ? outcome.job.investigationId
        : undefined,
  });
}

export async function listReviews(input: { headers: Headers }): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  const rows = await new PgReviewRepository(guard.client).listForOwner(guard.principal.userId, 50);
  scheduleDrain(guard.client);
  return ok({
    items: rows.map((r) => ({
      reviewId: r.job.investigationId,
      ...toJobStatus(r.job, r.resultStatus, r.savedAt),
      stages: undefined,
      resultStatus: r.resultStatus,
    })),
    policy: await reviewPolicy(guard.client, guard.principal.userId),
  });
}

async function ownedReviewJob(client: IDatabaseClient, ownerId: string, id: string) {
  if (!IdSchema.safeParse(id).success) return null;
  const job = await new PgJobRepository(client).findForOwner(ownerId, id);
  return job && job.jobKind === 'REVIEW' ? job : null;
}

/** One review: triage report, the draft's selected text, selection, checks and recommendations. */
export async function getReview(input: { headers: Headers; id: string }): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  const ownerId = guard.principal.userId;
  const job = await ownedReviewJob(guard.client, ownerId, input.id);
  if (!job) return reviewNotFound();
  const repo = new PgReviewRepository(guard.client);
  const loaded = await loadVerifiedReview(guard.client, ownerId, input.id);
  if (loaded.kind === 'INTEGRITY_FAILED') {
    console.error(
      JSON.stringify({
        level: 'ERROR',
        event: 'REVIEW_INTEGRITY_FAILED',
        reviewId: input.id,
        reason: loaded.reason,
      }),
    );
    return fail(500, 'REVIEW_INTEGRITY_FAILED', 'The stored review failed its integrity checks.');
  }
  const owned = await new PgWorkspaceRepository(guard.client).findOwnedInvestigation(
    ownerId,
    input.id,
  );
  const selection = await repo.getSelection(ownerId, input.id);
  let view = null;
  if (loaded.kind === 'OK') {
    view = await buildReviewView(
      guard.client,
      loaded.report,
      selection,
      await repo.listChecksForOwner(ownerId, input.id),
      await repo.listRecommendationStates(ownerId, input.id),
    );
  }
  scheduleDrain(guard.client);
  return ok({
    reviewId: input.id,
    status: toJobStatus(
      job,
      loaded.kind === 'OK' ? loaded.report.status : null,
      owned?.savedAt ?? null,
    ),
    report: loaded.kind === 'OK' ? loaded.report : null,
    // The selected draft text, for passages in context. Owner-only.
    draftText: loaded.kind === 'OK' ? loaded.draft.scope.text : null,
    selection,
    view,
    policy: await reviewPolicy(guard.client, ownerId, view?.counts.selected ?? 0),
  });
}

export async function deleteReview(input: {
  method: string;
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  const ownerId = guard.principal.userId;
  const job = await ownedReviewJob(guard.client, ownerId, input.id);
  if (!job) return reviewNotFound();
  const jobs = new PgJobRepository(guard.client);
  // Cancels running attempts (triage and checks) first; their leases then fail to finalize.
  for (const check of await new PgReviewRepository(guard.client).listChecksForOwner(
    ownerId,
    input.id,
  )) {
    await jobs.requestCancel({
      ownerId,
      investigationId: check.childInvestigationId,
      now: new Date(),
    });
  }
  await jobs.requestCancel({ ownerId, investigationId: input.id, now: new Date() });
  const deleted = await new PgWorkspaceRepository(guard.client).deleteOwnedInvestigation(
    ownerId,
    input.id,
  );
  return deleted ? ok({ deleted: true }) : reviewNotFound();
}

/** Cancels the triage and every queued or running check of the review. */
export async function cancelReview(input: {
  method: string;
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  const ownerId = guard.principal.userId;
  const job = await ownedReviewJob(guard.client, ownerId, input.id);
  if (!job) return reviewNotFound();
  const jobs = new PgJobRepository(guard.client);
  const now = new Date();
  let cancelled = 0;
  for (const id of [
    input.id,
    ...(await new PgReviewRepository(guard.client).listChecksForOwner(ownerId, input.id)).map(
      (c) => c.childInvestigationId,
    ),
  ]) {
    const res = await jobs.requestCancel({ ownerId, investigationId: id, now });
    if (res) cancelled++;
  }
  scheduleDrain(guard.client);
  return ok({ cancelRequested: cancelled }, 202);
}

const SelectionSchema = z.object({ claimIds: z.array(z.string().min(1).max(100)).max(40) });

/** Replaces the claim selection. Refused once checks were queued from it. */
export async function updateReviewSelection(input: {
  method: string;
  headers: Headers;
  id: string;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (Buffer.byteLength(input.rawBody, 'utf8') > MAX_REVIEW_BODY_BYTES) {
    return fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  const ownerId = guard.principal.userId;
  const job = await ownedReviewJob(guard.client, ownerId, input.id);
  if (!job) return reviewNotFound();
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody);
  } catch {
    return fail(400, 'MALFORMED_JSON', 'Request body must be valid JSON.');
  }
  const body = SelectionSchema.safeParse(parsed);
  if (!body.success) return fail(400, 'VALIDATION_ERROR', 'Expected { claimIds: [claim ids] }.');
  const loaded = await loadVerifiedReview(guard.client, ownerId, input.id);
  if (loaded.kind !== 'OK') return fail(409, 'REVIEW_NOT_AVAILABLE', 'Triage has not finished.');
  const limits = loaded.report.limits;
  const ids = [...new Set(body.data.claimIds)];
  const byId = new Map(loaded.report.claims.map((c) => [c.id, c]));
  if (ids.some((id) => !byId.get(id)?.selectable)) {
    return fail(
      422,
      'CLAIM_NOT_SELECTABLE',
      'Every selected claim must be a claim of this review whose wording was located in the draft.',
    );
  }
  if (ids.length > limits.maxSelectedClaims) {
    return fail(
      422,
      'TOO_MANY_CLAIMS_SELECTED',
      `At most ${limits.maxSelectedClaims} claims can be selected for checking.`,
    );
  }
  const updated = await new PgReviewRepository(guard.client).updateSelection(
    ownerId,
    input.id,
    ids,
    new Date(),
  );
  if (!updated) {
    return fail(409, 'SELECTION_CONFIRMED', 'Checks were already queued from this selection.');
  }
  return ok({ claimIds: ids, checksForSelection: checksNeeded(ids.length, limits) });
}

/**
 * Confirms the selection and queues its checks: ordinary investigations of up to three selected
 * claims' original wording each, linked to the review. Each counts against the owner's active
 * and daily limits; checks those limits refuse are not queued and are reported, and can be
 * queued later with the same call. User-triggered only. Requires an Idempotency-Key.
 */
export async function queueReviewChecks(input: {
  method: string;
  headers: Headers;
  id: string;
  rawBody?: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  const key = IdempotencyKeySchema.safeParse(input.headers.get('idempotency-key') ?? '');
  if (!key.success) {
    return fail(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'An Idempotency-Key header of 8 to 128 characters [A-Za-z0-9_-:.] is required.',
    );
  }
  let retryIncomplete = false;
  if (input.rawBody && input.rawBody.trim().length > 0) {
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(input.rawBody);
    } catch {
      return fail(400, 'INVALID_JSON', 'Request body must be valid JSON.');
    }
    if (
      parsedBody &&
      typeof parsedBody === 'object' &&
      'retryIncomplete' in parsedBody &&
      typeof (parsedBody as { retryIncomplete?: unknown }).retryIncomplete === 'boolean'
    ) {
      retryIncomplete = Boolean((parsedBody as { retryIncomplete: boolean }).retryIncomplete);
    }
  }
  const ownerId = guard.principal.userId;
  const job = await ownedReviewJob(guard.client, ownerId, input.id);
  if (!job) return reviewNotFound();
  const loaded = await loadVerifiedReview(guard.client, ownerId, input.id);
  if (loaded.kind !== 'OK') return fail(409, 'REVIEW_NOT_AVAILABLE', 'Triage has not finished.');
  const repo = new PgReviewRepository(guard.client);
  const selection = await repo.getSelection(ownerId, input.id);
  const links = await repo.listChecksForOwner(ownerId, input.id);
  const orderedLinks = [...links].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const activeClaimIds = new Set<string>();
  const latestLinkByClaim = new Map<string, (typeof orderedLinks)[number]>();
  for (const l of orderedLinks) {
    const isActive = l.job?.state === 'QUEUED' || l.job?.state === 'RUNNING';
    for (const cid of l.claimIds) {
      if (isActive) activeClaimIds.add(cid);
      latestLinkByClaim.set(cid, l);
    }
  }
  const already = new Set<string>(activeClaimIds);
  for (const [cid, l] of latestLinkByClaim) {
    const st = l.job?.state;
    const rs = l.reportStatus;
    const isIncomplete =
      st === 'FAILED' ||
      st === 'CANCELLED' ||
      (!rs && st !== 'QUEUED' && st !== 'RUNNING') ||
      rs === 'EVALUATION_INCOMPLETE' ||
      rs === 'PARTIAL_FAILURE' ||
      rs === 'FAILED';
    if (!retryIncomplete || !isIncomplete) {
      already.add(cid);
    }
  }
  const selectedIds = new Set(selection?.claimIds ?? []);
  const activeSelectedCount = [...selectedIds].filter((id) => activeClaimIds.has(id)).length;
  const plan = planChecks(
    loaded.report.claims,
    selectedIds,
    already,
    loaded.report.limits,
    loaded.draft.scope.text,
  );
  const workspace = readWorkspaceLimits();
  const jobs = new PgJobRepository(guard.client);
  const queued: string[] = [];
  let stoppedBy: string | null = null;
  for (const [index, claims] of plan.entries()) {
    const doc = await checkDocument(claims, loaded.draft.scope.text);
    if (!doc) {
      stoppedBy = 'CHECK_DOCUMENT_INVALID';
      break;
    }
    const now = new Date();
    const claimIds = claims.map((c) => c.id);
    const outcome = await jobs.submit({
      ownerId,
      investigationId: crypto.randomUUID(),
      // One key per check, derived from the request key, so a replay queues nothing twice.
      idempotencyKey: `rc-${crypto
        .createHash('sha256')
        .update(`${key.data}|${input.id}|${claimIds.join(',')}`)
        .digest('hex')
        .slice(0, 40)}`,
      inputText: doc.scope.text,
      maxAttempts: workspace.maxAttempts,
      deadlineAt: new Date(now.getTime() + workspace.queueDeadlineMs),
      now,
      maxActivePerOwner: workspace.maxActivePerOwner,
      maxDailyAttemptsPerOwner: workspace.maxDailyAttemptsPerOwner,
      fingerprintExtra: `review-check:${input.id}:${claimIds.join(',')}:${index}`,
      submittedDocument: {
        inputKind: 'TEXT',
        schemaVersion: doc.document.schemaVersion,
        document: doc.document,
        scope: doc.scope,
        textSha256: doc.document.textSha256,
        extractedTextSha256: doc.document.extractedTextSha256,
        artifactVerification: 'NOT_AVAILABLE',
        correctedBlockCount: 0,
      },
      reviewCheck: { reviewId: input.id, claimIds, blockClaims: doc.blockClaims },
    });
    if (outcome.kind === 'CREATED' || outcome.kind === 'EXISTING') {
      queued.push(outcome.job.investigationId);
      continue;
    }
    stoppedBy =
      outcome.kind === 'ACTIVE_LIMIT'
        ? 'ACTIVE_JOB_LIMIT'
        : outcome.kind === 'DAILY_LIMIT'
          ? 'DAILY_ALLOWANCE_EXHAUSTED'
          : 'IDEMPOTENCY_KEY_REUSED';
    break;
  }
  if (queued.length > 0) {
    await repo.confirmSelection(ownerId, input.id, new Date());
    scheduleDrain(guard.client);
  }
  const notQueued = plan.length - queued.length;
  const reasonMessage = (reason: string | null): string => {
    switch (reason) {
      case 'ACTIVE_JOB_LIMIT':
        return `Active job limit (${workspace.maxActivePerOwner} concurrent or queued job(s)) reached. Wait for active jobs to finish, then retry; your selection is preserved.`;
      case 'DAILY_ALLOWANCE_EXHAUSTED':
        return `Daily allowance (${workspace.maxDailyAttemptsPerOwner} attempt(s) per 24h) is exhausted. Your selection is preserved; retry after your allowance resets.`;
      case 'CHECK_DOCUMENT_INVALID':
        return 'Selected claim wording could not be assembled into a valid check document. Review your selection and try again.';
      case 'IDEMPOTENCY_KEY_REUSED':
        return 'This check submission key was already used with a different selection. Retry with a fresh submission.';
      default:
        return 'No check could be queued now. Your selection is preserved; retry later.';
    }
  };
  if (queued.length === 0 && stoppedBy) {
    const status =
      stoppedBy === 'IDEMPOTENCY_KEY_REUSED'
        ? 409
        : stoppedBy === 'CHECK_DOCUMENT_INVALID'
          ? 422
          : 429;
    return fail(status, stoppedBy, reasonMessage(stoppedBy));
  }
  return ok(
    {
      reviewId: input.id,
      queuedChecks: queued,
      checksNotQueued: notQueued,
      ...(activeSelectedCount > 0 ? { checksAlreadyActive: activeSelectedCount } : {}),
      ...(notQueued > 0 ? { notQueuedReason: stoppedBy } : {}),
      message:
        plan.length === 0
          ? activeSelectedCount > 0
            ? 'Checks for selected claims are already queued or running.'
            : 'Every selected claim already has a check.'
          : notQueued > 0
            ? `${queued.length} check(s) queued; ${notQueued} not queued (${stoppedBy}). ${reasonMessage(stoppedBy)}`
            : `${queued.length} check(s) queued.`,
    },
    queued.length > 0 ? 202 : 200,
  );
}

const RecommendationStateBody = z.object({
  recommendationId: z.string().regex(/^rr-[a-f0-9]{16}$/),
  state: z.enum(['PENDING', 'ACCEPTED', 'DISMISSED']),
});

/** Records an editorial decision. It never changes the evidence assessment or the draft. */
export async function setReviewRecommendationState(input: {
  method: string;
  headers: Headers;
  id: string;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (Buffer.byteLength(input.rawBody, 'utf8') > MAX_REVIEW_BODY_BYTES) {
    return fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  const ownerId = guard.principal.userId;
  const job = await ownedReviewJob(guard.client, ownerId, input.id);
  if (!job) return reviewNotFound();
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody);
  } catch {
    return fail(400, 'MALFORMED_JSON', 'Request body must be valid JSON.');
  }
  const body = RecommendationStateBody.safeParse(parsed);
  if (!body.success) {
    return fail(400, 'VALIDATION_ERROR', 'Expected { recommendationId, state }.');
  }
  const loaded = await loadVerifiedReview(guard.client, ownerId, input.id);
  if (loaded.kind !== 'OK') return fail(409, 'REVIEW_NOT_AVAILABLE', 'Triage has not finished.');
  const repo = new PgReviewRepository(guard.client);
  const view = await buildReviewView(
    guard.client,
    loaded.report,
    await repo.getSelection(ownerId, input.id),
    await repo.listChecksForOwner(ownerId, input.id),
    new Map(),
  );
  if (!view.recommendations.some((r) => r.id === body.data.recommendationId)) {
    return fail(404, 'RECOMMENDATION_NOT_FOUND', 'Recommendation not found.');
  }
  await repo.setRecommendationState(
    ownerId,
    input.id,
    body.data.recommendationId,
    body.data.state,
    new Date(),
  );
  return ok({ recommendationId: body.data.recommendationId, state: body.data.state });
}

// ---------------------------------------------------------------------------
// Phase 11: unified workspace, dossiers, manual reinvestigation and export
// ---------------------------------------------------------------------------

const MODULES = new Set(['INVESTIGATION', 'COMPARE', 'REVIEW']);
const STATES = new Set([
  'QUEUED',
  'RUNNING',
  'COMPLETED',
  'PARTIAL_FAILURE',
  'FAILED',
  'CANCELLED',
  'INTERRUPTED',
]);
const MAX_LIBRARY_BODY_BYTES = 4 * 1024;

function libraryItemView(item: LibraryItem) {
  return {
    ...item,
    expiresAt: item.savedAt
      ? null
      : new Date(
          new Date(item.createdAt).getTime() + unsavedRetentionDays() * 86_400_000,
        ).toISOString(),
  };
}

function parseSmallJson(
  rawBody: string,
): { ok: true; value: unknown } | { ok: false; res: ServiceResponse } {
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_LIBRARY_BODY_BYTES) {
    return { ok: false, res: fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.') };
  }
  try {
    return { ok: true, value: JSON.parse(rawBody) };
  } catch {
    return { ok: false, res: fail(400, 'MALFORMED_JSON', 'Request body must be valid JSON.') };
  }
}

/** The owner's investigations, comparisons and reviews: search, filters and pagination. */
export async function listLibrary(input: {
  headers: Headers;
  query: URLSearchParams;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  const p = input.query;
  const module = p.get('module') ?? '';
  const state = p.get('state') ?? '';
  const saved = p.get('saved');
  const date = (name: string) => {
    const v = p.get(name);
    if (!v) return undefined;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const from = date('from');
  const to = date('to');
  if (
    (module && !MODULES.has(module)) ||
    (state && !STATES.has(state)) ||
    from === null ||
    to === null
  ) {
    return fail(400, 'VALIDATION_ERROR', 'Invalid filter.');
  }
  const limit = Math.min(Math.max(Number(p.get('limit')) || 20, 1), 50);
  const offset = Math.min(Math.max(Number(p.get('offset')) || 0, 0), 10_000);
  const q = (p.get('q') ?? '').slice(0, 200);
  const { items, hasMore } = await new PgLibraryRepository(guard.client).list(
    guard.principal.userId,
    {
      ...(q.trim() ? { q } : {}),
      ...(module ? { module: module as LibraryModule } : {}),
      ...(state ? { state } : {}),
      ...(saved === 'true' ? { saved: true } : saved === 'false' ? { saved: false } : {}),
      ...(from ? { createdFrom: from } : {}),
      ...(to ? { createdTo: to } : {}),
      limit,
      offset,
    },
  );
  scheduleDrain(guard.client);
  return ok({
    items: items.map(libraryItemView),
    offset,
    limit,
    nextOffset: hasMore ? offset + limit : null,
    searchScope:
      'Search matches the title and the submitted text of investigations; for comparisons and reviews it matches the title and the stored label only, not document content.',
  });
}

const TitleSchema = z.object({ title: z.string().trim().max(200).nullable() });

/** Renames (or clears the title of) an owned investigation, comparison or review. */
export async function renameLibraryItem(input: {
  method: string;
  headers: Headers;
  id: string;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const parsed = parseSmallJson(input.rawBody);
  if (!parsed.ok) return parsed.res;
  const body = TitleSchema.safeParse(parsed.value);
  if (!body.success)
    return fail(400, 'VALIDATION_ERROR', 'Expected { title } of up to 200 characters.');
  const repo = new PgLibraryRepository(guard.client);
  if (!(await repo.findItem(guard.principal.userId, input.id))) return notFound();
  const title = body.data.title && body.data.title.length > 0 ? body.data.title : null;
  await repo.rename(guard.principal.userId, input.id, title, new Date());
  return ok({ id: input.id, title });
}

const dossierNotFound = () => fail(404, 'DOSSIER_NOT_FOUND', 'Dossier not found.');
const DossierNameSchema = z.object({ name: z.string().trim().min(1).max(120) });

export async function listDossiers(input: { headers: Headers }): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  return ok({
    items: await new PgLibraryRepository(guard.client).listDossiers(guard.principal.userId),
  });
}

export async function createDossier(input: {
  method: string;
  headers: Headers;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  const parsed = parseSmallJson(input.rawBody);
  if (!parsed.ok) return parsed.res;
  const body = DossierNameSchema.safeParse(parsed.value);
  if (!body.success)
    return fail(400, 'VALIDATION_ERROR', 'Expected { name } of 1 to 120 characters.');
  const repo = new PgLibraryRepository(guard.client);
  if ((await repo.listDossiers(guard.principal.userId)).length >= 100) {
    return fail(429, 'DOSSIER_LIMIT', 'At most 100 dossiers.');
  }
  return ok(await repo.createDossier(guard.principal.userId, body.data.name, new Date()), 201);
}

export async function getDossier(input: {
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return dossierNotFound();
  const repo = new PgLibraryRepository(guard.client);
  const dossier = await repo.findDossier(guard.principal.userId, input.id);
  if (!dossier) return dossierNotFound();
  const items = await repo.listDossierItems(guard.principal.userId, input.id);
  return ok({ dossier, items: items.map(libraryItemView) });
}

export async function renameDossier(input: {
  method: string;
  headers: Headers;
  id: string;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return dossierNotFound();
  const parsed = parseSmallJson(input.rawBody);
  if (!parsed.ok) return parsed.res;
  const body = DossierNameSchema.safeParse(parsed.value);
  if (!body.success)
    return fail(400, 'VALIDATION_ERROR', 'Expected { name } of 1 to 120 characters.');
  const done = await new PgLibraryRepository(guard.client).renameDossier(
    guard.principal.userId,
    input.id,
    body.data.name,
    new Date(),
  );
  return done ? ok({ id: input.id, name: body.data.name }) : dossierNotFound();
}

/** Deletes a dossier. The reports in it are not deleted. */
export async function deleteDossier(input: {
  method: string;
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return dossierNotFound();
  const done = await new PgLibraryRepository(guard.client).deleteDossier(
    guard.principal.userId,
    input.id,
  );
  return done ? ok({ deleted: true, reportsDeleted: 0 }) : dossierNotFound();
}

const DossierItemSchema = z.object({ investigationId: z.string().uuid() });

/** Adds a saved report the owner owns. Unsaved reports are refused (they expire). */
export async function addDossierItem(input: {
  method: string;
  headers: Headers;
  id: string;
  rawBody: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return dossierNotFound();
  const parsed = parseSmallJson(input.rawBody);
  if (!parsed.ok) return parsed.res;
  const body = DossierItemSchema.safeParse(parsed.value);
  if (!body.success) return fail(400, 'VALIDATION_ERROR', 'Expected { investigationId }.');
  const outcome = await new PgLibraryRepository(guard.client).addItem(
    guard.principal.userId,
    input.id,
    body.data.investigationId,
    new Date(),
  );
  switch (outcome) {
    case 'DOSSIER_NOT_FOUND':
      return dossierNotFound();
    case 'REPORT_NOT_FOUND':
      return notFound();
    case 'NOT_SAVED':
      return fail(409, 'NOT_SAVED', 'Save the report before adding it to a dossier.');
    default:
      return ok({ dossierId: input.id, investigationId: body.data.investigationId }, 201);
  }
}

export async function removeDossierItem(input: {
  method: string;
  headers: Headers;
  id: string;
  investigationId: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success || !IdSchema.safeParse(input.investigationId).success) {
    return dossierNotFound();
  }
  const done = await new PgLibraryRepository(guard.client).removeItem(
    guard.principal.userId,
    input.id,
    input.investigationId,
  );
  return done ? ok({ removed: true }) : notFound();
}

/**
 * Manually reruns a saved, finished investigation from its original confirmed input (text, or
 * the stored verified document and selection) as a new linked version. The original report is
 * never modified. Counts as one attempt under the usual active and daily limits. Requires an
 * Idempotency-Key; the client asks for explicit confirmation first.
 */
export async function rerunInvestigation(input: {
  method: string;
  headers: Headers;
  id: string;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace(input.method, input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const key = IdempotencyKeySchema.safeParse(input.headers.get('idempotency-key') ?? '');
  if (!key.success) {
    return fail(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'An Idempotency-Key header of 8 to 128 characters [A-Za-z0-9_-:.] is required.',
    );
  }
  const ownerId = guard.principal.userId;
  const library = new PgLibraryRepository(guard.client);
  const item = await library.findItem(ownerId, input.id);
  if (!item || item.module !== 'INVESTIGATION') return notFound();
  if (!item.savedAt) return fail(409, 'NOT_SAVED', 'Only a saved investigation can be rerun.');
  if (item.state === 'QUEUED' || item.state === 'RUNNING') {
    return fail(409, 'RERUN_NOT_ALLOWED', 'The investigation is still running.');
  }
  // Rerun the original input, not a rerun of a rerun: versions stay linked to one original.
  const originalId = (await library.findOriginal(ownerId, input.id)) ?? input.id;
  const inputText = await library.findInputText(ownerId, originalId);
  if (inputText === null) return notFound();
  const jobs = new PgJobRepository(guard.client);
  const stored = await jobs.findSubmittedDocumentForOwner(ownerId, originalId);
  const limits = readWorkspaceLimits();
  const now = new Date();
  const outcome = await jobs.submit({
    ownerId,
    investigationId: crypto.randomUUID(),
    idempotencyKey: key.data,
    inputText,
    maxAttempts: limits.maxAttempts,
    deadlineAt: new Date(now.getTime() + limits.queueDeadlineMs),
    now,
    maxActivePerOwner: limits.maxActivePerOwner,
    maxDailyAttemptsPerOwner: limits.maxDailyAttemptsPerOwner,
    fingerprintExtra: `rerun:${originalId}`,
    ...(stored
      ? {
          submittedDocument: {
            inputKind: stored.inputKind,
            schemaVersion: stored.schemaVersion,
            document: stored.document,
            scope: stored.scope,
            textSha256: stored.textSha256,
            extractedTextSha256: stored.extractedTextSha256,
            artifactVerification: stored.artifactVerification,
            correctedBlockCount: stored.correctedBlockCount,
          },
        }
      : {}),
    versionOf: originalId,
  });
  return submitOutcomeResponse(outcome, guard.client, {
    originalInvestigationId: originalId,
    versionId:
      outcome.kind === 'CREATED' || outcome.kind === 'EXISTING'
        ? outcome.job.investigationId
        : undefined,
  });
}

/**
 * Versions of an investigation and the differences between the original and one rerun
 * (`version`, default the latest finished one). Uncertain claim matches stay unmatched.
 */
export async function getInvestigationVersions(input: {
  headers: Headers;
  id: string;
  version?: string | null;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const ownerId = guard.principal.userId;
  const library = new PgLibraryRepository(guard.client);
  const item = await library.findItem(ownerId, input.id);
  if (!item || item.module !== 'INVESTIGATION') return notFound();
  const originalId = (await library.findOriginal(ownerId, input.id)) ?? input.id;
  const versions = await library.listVersions(ownerId, originalId);
  const target = input.version
    ? versions.find((v) => v.id === input.version)
    : [...versions].reverse().find((v) => v.state && !ACTIVE_STATES.has(v.state));
  if (input.version && !target) return notFound();
  let diff: VersionDiff | null = null;
  let note: string | null = null;
  if (target) {
    const [a, b] = await Promise.all([
      loadVerifiedReport(guard.client, originalId),
      loadVerifiedReport(guard.client, target.id),
    ]);
    if (a.kind === 'OK' && b.kind === 'OK') {
      diff = diffVersions(
        a.response,
        b.response,
        lensForReport(a.response).lens,
        lensForReport(b.response).lens,
      );
    } else {
      note = 'One of the two runs has no verified report, so no comparison is shown.';
    }
  }
  return ok({
    originalInvestigationId: originalId,
    versions,
    comparedVersionId: target?.id ?? null,
    diff,
    note,
  });
}

const ACTIVE_STATES = new Set(['QUEUED', 'RUNNING']);

/**
 * Owner-only export of a finished report as Markdown or print-friendly HTML. No snapshots, hashes,
 * tokens, internal ids or provider metadata are included. Shares are unchanged by export.
 */
export async function exportLibraryItem(input: {
  headers: Headers;
  id: string;
  format: string | null;
}): Promise<ServiceResponse> {
  const guard = await requireWorkspace('GET', input.headers);
  if (!guard.ok) return guard.response;
  if (!IdSchema.safeParse(input.id).success) return notFound();
  const format =
    input.format === 'html' ? 'html' : input.format === 'md' || !input.format ? 'md' : null;
  if (!format) return fail(400, 'VALIDATION_ERROR', 'format must be md or html.');
  const ownerId = guard.principal.userId;
  const item = await new PgLibraryRepository(guard.client).findItem(ownerId, input.id);
  if (!item) return notFound();
  const exportedAt = new Date().toISOString();
  let markdown: string;
  if (item.module === 'INVESTIGATION') {
    const loaded = await loadVerifiedReport(guard.client, input.id);
    if (loaded.kind !== 'OK')
      return fail(409, 'REPORT_NOT_AVAILABLE', 'No verified report is stored.');
    const links = await new PgJobRepository(guard.client).listChallengesForOwner(ownerId, input.id);
    const verifiedChallenges: ChallengeResult[] = [];
    for (const link of links.slice(0, 12)) {
      if (!link.outcome) continue;
      const ch = await loadVerifiedChallenge(guard.client, ownerId, link.childInvestigationId);
      if (ch.kind === 'OK') verifiedChallenges.push(ch.result);
    }
    markdown = investigationMarkdown(
      loaded.response,
      lensForReport(loaded.response).lens,
      {
        title: item.title ?? 'Investigation',
        module: 'Investigation',
        createdAt: item.createdAt,
        exportedAt,
      },
      verifiedChallenges,
    );
  } else if (item.module === 'COMPARE') {
    const loaded = await loadVerifiedComparison(guard.client, ownerId, input.id);
    if (loaded.kind !== 'OK')
      return fail(409, 'REPORT_NOT_AVAILABLE', 'No verified comparison is stored.');
    const links = await new PgComparisonRepository(guard.client).listVerificationsForOwner(
      ownerId,
      input.id,
    );
    const verifications: CompareVerification[] = [];
    for (const link of links.slice(0, MAX_VERIFICATIONS_PER_COMPARISON)) {
      verifications.push(await verificationStatus(guard.client, link));
    }
    markdown = linesMarkdown(compareLines(loaded.report, verifications), {
      title: item.title ?? 'Comparison',
      module: 'Comparison',
      createdAt: item.createdAt,
      exportedAt,
    });
  } else {
    const loaded = await loadVerifiedReview(guard.client, ownerId, input.id);
    if (loaded.kind !== 'OK')
      return fail(409, 'REPORT_NOT_AVAILABLE', 'No verified review is stored.');
    const repo = new PgReviewRepository(guard.client);
    const view = await buildReviewView(
      guard.client,
      loaded.report,
      await repo.getSelection(ownerId, input.id),
      await repo.listChecksForOwner(ownerId, input.id),
      await repo.listRecommendationStates(ownerId, input.id),
    );
    markdown = linesMarkdown(reviewSummaryLines(loaded.report, view), {
      title: item.title ?? 'Editorial review',
      module: 'Editorial review',
      createdAt: item.createdAt,
      exportedAt,
    });
  }
  const filename = `deypth-${item.module.toLowerCase()}-${exportedAt.slice(0, 10)}.${format}`;
  return {
    status: 200,
    body: format === 'html' ? printHtml(markdown, item.title ?? 'Deypth report') : markdown,
    headers: {
      ...PRIVATE_HEADERS,
      'Content-Type':
        format === 'html' ? 'text/html; charset=utf-8' : 'text/markdown; charset=utf-8',
      'Content-Disposition': `${format === 'html' ? 'inline' : 'attachment'}; filename="${filename}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    },
  };
}
