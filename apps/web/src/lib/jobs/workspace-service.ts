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
  validateTraceGraph,
  type ChallengeResult,
} from '@ghostwriter/core';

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
  return runInvestigationAttempt({
    ...(inputDocument ? { inputDocument } : {}),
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
