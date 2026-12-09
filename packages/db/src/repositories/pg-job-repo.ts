import * as crypto from 'node:crypto';
import type { IDatabaseClient, IDatabaseSession } from '../client';

export const JOB_STATES = [
  'QUEUED',
  'RUNNING',
  'COMPLETED',
  'PARTIAL_FAILURE',
  'FAILED',
  'CANCELLED',
  'INTERRUPTED',
] as const;
export type JobState = (typeof JOB_STATES)[number];
export type TerminalJobState = Exclude<JobState, 'QUEUED' | 'RUNNING'>;

export function isTerminalJobState(state: JobState): state is TerminalJobState {
  return state !== 'QUEUED' && state !== 'RUNNING';
}

/** One recorded pipeline stage transition. Times are ISO strings. */
export interface JobStageProgress {
  stage: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED';
  startedAt: string;
  completedAt?: string;
}

export type JobKind = 'INVESTIGATION' | 'CHALLENGE' | 'COMPARE' | 'REVIEW';

export interface JobRecord {
  investigationId: string;
  /** INVESTIGATION (default) or CHALLENGE (Phase 8). */
  jobKind: JobKind;
  ownerId: string;
  idempotencyKey: string;
  requestFingerprint: string;
  state: JobState;
  attemptCount: number;
  maxAttempts: number;
  leaseOwner: string | null;
  leaseToken: number;
  leaseExpiresAt: string | null;
  heartbeatAt: string | null;
  cancelRequestedAt: string | null;
  deadlineAt: string;
  currentStage: string | null;
  stageProgress: JobStageProgress[];
  checkpoint: Record<string, unknown>;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** A claimed job, including the input text, which only the worker receives. */
export interface ClaimedJob extends JobRecord {
  inputText: string;
  ledgerEntryId: string;
}

export type SubmitOutcome =
  | { kind: 'CREATED'; job: JobRecord }
  | { kind: 'EXISTING'; job: JobRecord }
  | { kind: 'IDEMPOTENCY_CONFLICT' }
  | { kind: 'ACTIVE_LIMIT'; active: number }
  | { kind: 'DAILY_LIMIT'; used: number };

export interface SubmitJobInput {
  ownerId: string;
  investigationId: string;
  idempotencyKey: string;
  inputText: string;
  maxAttempts: number;
  deadlineAt: Date;
  now: Date;
  maxActivePerOwner: number;
  maxDailyAttemptsPerOwner: number;
  /** Extra data bound into the idempotency fingerprint (for example the document fingerprint). */
  fingerprintExtra?: string;
  /** Submitted document for URL, PDF and image investigations. Written in the same transaction. */
  submittedDocument?: SubmittedDocumentInput;
  /** Phase 8: a Challenge of a claim of an owned parent investigation. */
  challenge?: ChallengeLinkInput;
  /** Phase 9: a comparison of two to four verified documents (job kind COMPARE). */
  compare?: { documents: ComparisonDocumentInput[] };
  /** Phase 9: an external verification investigation linked to an owned comparison. */
  comparisonVerification?: { comparisonId: string; claimIds: string[] };
  /** Phase 10: the triage of a verified draft (job kind REVIEW). */
  review?: { draft: ReviewDraftInput };
  /** Phase 10: a check investigation of selected claims, linked to an owned review. */
  reviewCheck?: { reviewId: string; claimIds: string[]; blockClaims: Record<string, string> };
  /** Phase 11: a manual rerun of an owned investigation (a new, linked version). */
  versionOf?: string;
}

export interface ReviewDraftInput {
  documentId: string;
  inputKind: 'TEXT' | 'URL' | 'PDF' | 'IMAGE';
  schemaVersion: number;
  document: unknown;
  scope: unknown;
  textSha256: string;
  extractedTextSha256: string;
  scopeSha256: string;
  artifactVerification: 'SERVER_VERIFIED' | 'CLIENT_REPORTED' | 'NOT_AVAILABLE';
}

export interface ReviewDraftRecord extends ReviewDraftInput {
  createdAt: string;
}

export interface ReviewCheckRecord {
  childInvestigationId: string;
  reviewId: string;
  claimIds: string[];
  blockClaims: Record<string, string>;
  createdAt: string;
  job: JobRecord | null;
  reportStatus: string | null;
}

export interface ComparisonDocumentInput {
  position: number;
  documentId: string;
  label: string;
  inputKind: 'TEXT' | 'URL' | 'PDF' | 'IMAGE';
  schemaVersion: number;
  document: unknown;
  scope: unknown;
  textSha256: string;
  extractedTextSha256: string;
  scopeSha256: string;
  artifactVerification: 'SERVER_VERIFIED' | 'CLIENT_REPORTED' | 'NOT_AVAILABLE';
  serverAttested: boolean;
  correctedBlockCount: number;
}

export interface ComparisonDocumentRecord extends ComparisonDocumentInput {
  createdAt: string;
}

export interface ComparisonVerificationRecord {
  childInvestigationId: string;
  comparisonId: string;
  claimIds: string[];
  createdAt: string;
  job: JobRecord | null;
  reportStatus: string | null;
}

export interface ChallengeLinkInput {
  parentInvestigationId: string;
  targetClaimId: string;
  mode: 'COUNTEREVIDENCE' | 'ALTERNATIVE_EXPLANATION' | 'SCOPE_QUALIFICATION';
  request: unknown;
}

export interface ChallengeLinkRecord extends ChallengeLinkInput {
  childInvestigationId: string;
  ownerId: string;
  createdAt: string;
}

export interface SubmittedDocumentInput {
  inputKind: 'TEXT' | 'URL' | 'PDF' | 'IMAGE';
  schemaVersion: number;
  document: unknown;
  scope: unknown;
  textSha256: string;
  extractedTextSha256: string;
  artifactVerification: 'SERVER_VERIFIED' | 'CLIENT_REPORTED' | 'NOT_AVAILABLE';
  correctedBlockCount: number;
}

export interface SubmittedDocumentRecord {
  inputKind: SubmittedDocumentInput['inputKind'];
  schemaVersion: number;
  document: unknown;
  scope: unknown;
  textSha256: string;
  extractedTextSha256: string;
  artifactVerification: SubmittedDocumentInput['artifactVerification'];
  correctedBlockCount: number;
  createdAt: string;
}

export type ClaimOutcome =
  | { kind: 'CLAIMED'; job: ClaimedJob }
  | { kind: 'NONE' }
  | { kind: 'AT_CAPACITY' }
  | { kind: 'ALLOWANCE_EXHAUSTED'; failedInvestigationId: string };

export interface ClaimInput {
  workerId: string;
  now: Date;
  leaseMs: number;
  maxRunning: number;
  /** Attempts admitted across all owners in the trailing 24 hours (durable allowance). */
  globalDailyAttemptLimit: number;
  /** Model requests one attempt may make. Recorded as the reservation before dispatch. */
  reservedModelRequests: number;
  /** Per-kind override of the reservation (a Challenge reserves fewer requests). */
  reservedModelRequestsByKind?: Partial<Record<JobKind, number>>;
}

export interface RecoveryResult {
  requeued: string[];
  interrupted: string[];
  cancelled: string[];
  expiredQueued: string[];
}

const JOB_COLUMNS = `investigation_id, job_kind, owner_id, idempotency_key, request_fingerprint, state,
  attempt_count, max_attempts, lease_owner, lease_token, lease_expires_at, heartbeat_at,
  cancel_requested_at, deadline_at, current_stage, stage_progress, checkpoint, error_code,
  created_at, updated_at, started_at, finished_at`;

const PREFIXED_JOB_COLUMNS = JOB_COLUMNS.split(',')
  .map((c) => `j.${c.trim()}`)
  .join(', ');

interface JobRow {
  investigation_id: string;
  job_kind?: string | null;
  owner_id: string;
  idempotency_key: string;
  request_fingerprint: string;
  state: JobState;
  attempt_count: number | string;
  max_attempts: number | string;
  lease_owner: string | null;
  lease_token: number | string;
  lease_expires_at: string | Date | null;
  heartbeat_at: string | Date | null;
  cancel_requested_at: string | Date | null;
  deadline_at: string | Date;
  current_stage: string | null;
  stage_progress: unknown;
  checkpoint: unknown;
  error_code: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  started_at: string | Date | null;
  finished_at: string | Date | null;
  input_text?: string;
}

const iso = (v: string | Date | null | undefined): string | null =>
  v === null || v === undefined ? null : new Date(v).toISOString();

function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

export function mapJobRow(row: JobRow): JobRecord {
  return {
    investigationId: row.investigation_id,
    jobKind:
      row.job_kind === 'CHALLENGE'
        ? 'CHALLENGE'
        : row.job_kind === 'COMPARE'
          ? 'COMPARE'
          : row.job_kind === 'REVIEW'
            ? 'REVIEW'
            : 'INVESTIGATION',
    ownerId: row.owner_id,
    idempotencyKey: row.idempotency_key,
    requestFingerprint: row.request_fingerprint,
    state: row.state,
    attemptCount: Number(row.attempt_count),
    maxAttempts: Number(row.max_attempts),
    leaseOwner: row.lease_owner,
    leaseToken: Number(row.lease_token),
    leaseExpiresAt: iso(row.lease_expires_at),
    heartbeatAt: iso(row.heartbeat_at),
    cancelRequestedAt: iso(row.cancel_requested_at),
    deadlineAt: iso(row.deadline_at)!,
    currentStage: row.current_stage,
    stageProgress: parseJson<JobStageProgress[]>(row.stage_progress, []),
    checkpoint: parseJson<Record<string, unknown>>(row.checkpoint, {}),
    errorCode: row.error_code,
    createdAt: iso(row.created_at)!,
    updatedAt: iso(row.updated_at)!,
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
  };
}

export function fingerprintRequest(inputText: string): string {
  return crypto.createHash('sha256').update(inputText, 'utf8').digest('hex');
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Advisory lock key serializing job claims (distinct from the migration lock). */
const JOB_CLAIM_LOCK_KEY = 4281983;

/**
 * PostgreSQL-backed job queue.
 *
 * Claiming is a compare-and-set UPDATE conditioned on `state = 'QUEUED'`. Under READ COMMITTED a
 * concurrent claimer blocks on the row lock, re-evaluates the condition after the first commit,
 * and updates nothing, so a job is claimed by at most one worker per lease. Every later write by
 * a worker is conditioned on the lease token it claimed with (fencing). This does not make
 * execution exactly-once: a worker can crash after provider calls and before completion, and a
 * retry then repeats those calls. The dispatch ledger accounts for that conservatively.
 */
export class PgJobRepository {
  constructor(private readonly client: IDatabaseClient) {}

  async submit(input: SubmitJobInput): Promise<SubmitOutcome> {
    const fingerprint = fingerprintRequest(
      input.fingerprintExtra
        ? `${input.inputText}\u0000${input.fingerprintExtra}`
        : input.inputText,
    );
    return this.client.transaction(async (session) => {
      // Serialize submissions per owner so limit checks and the insert are atomic.
      const owner = await session.query<{ id: string }>(
        'SELECT id FROM auth_users WHERE id = $1 FOR UPDATE;',
        [input.ownerId],
      );
      if (owner.rows.length === 0) throw new Error('Unknown owner.');

      const existing = await session.query<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM investigation_jobs WHERE owner_id = $1 AND idempotency_key = $2;`,
        [input.ownerId, input.idempotencyKey],
      );
      if (existing.rows[0]) {
        const job = mapJobRow(existing.rows[0]);
        return job.requestFingerprint === fingerprint
          ? { kind: 'EXISTING' as const, job }
          : { kind: 'IDEMPOTENCY_CONFLICT' as const };
      }

      const active = await session.query<{ active_n: number | string; queued_n: number | string }>(
        `SELECT
           COUNT(*) AS active_n,
           COUNT(*) FILTER (WHERE state = 'QUEUED') AS queued_n
         FROM investigation_jobs
         WHERE owner_id = $1 AND state IN ('QUEUED', 'RUNNING');`,
        [input.ownerId],
      );
      const activeCount = Number(active.rows[0]?.active_n ?? 0);
      const queuedCount = Number(active.rows[0]?.queued_n ?? 0);
      if (activeCount >= input.maxActivePerOwner) {
        return { kind: 'ACTIVE_LIMIT' as const, active: activeCount };
      }

      const since = new Date(input.now.getTime() - DAY_MS).toISOString();
      const used = await session.query<{ n: number | string }>(
        `SELECT COUNT(*) AS n FROM provider_dispatch_ledger WHERE owner_id = $1 AND intent_at > $2;`,
        [input.ownerId, since],
      );
      // Only QUEUED jobs have not yet written a provider_dispatch_ledger row; RUNNING jobs are already in `used`.
      const usedCount = Number(used.rows[0]?.n ?? 0) + queuedCount;
      if (usedCount >= input.maxDailyAttemptsPerOwner) {
        return { kind: 'DAILY_LIMIT' as const, used: usedCount };
      }

      const nowIso = input.now.toISOString();
      await session.query(
        `INSERT INTO investigations (id, target_claim_or_event, status, metadata, owner_id, access_mode, created_at, updated_at)
         VALUES ($1, $2, 'CREATED', '{}'::jsonb, $3, 'OWNER', $4, $4);`,
        [input.investigationId, input.inputText.slice(0, 255), input.ownerId, nowIso],
      );
      const inserted = await session.query<JobRow>(
        `INSERT INTO investigation_jobs (
           investigation_id, owner_id, idempotency_key, request_fingerprint, input_text, state,
           attempt_count, max_attempts, lease_token, deadline_at, stage_progress, checkpoint,
           created_at, updated_at, job_kind
         ) VALUES ($1, $2, $3, $4, $5, 'QUEUED', 0, $6, 0, $7, '[]'::jsonb, '{}'::jsonb, $8, $8, $9)
         RETURNING ${JOB_COLUMNS};`,
        [
          input.investigationId,
          input.ownerId,
          input.idempotencyKey,
          fingerprint,
          input.inputText,
          input.maxAttempts,
          input.deadlineAt.toISOString(),
          nowIso,
          input.challenge
            ? 'CHALLENGE'
            : input.compare
              ? 'COMPARE'
              : input.review
                ? 'REVIEW'
                : 'INVESTIGATION',
        ],
      );
      if (input.review) {
        const d = input.review.draft;
        await session.query(
          `INSERT INTO review_drafts (
             review_id, owner_id, document_id, input_kind, schema_version, document, scope,
             text_sha256, extracted_text_sha256, scope_sha256, artifact_verification, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12);`,
          [
            input.investigationId,
            input.ownerId,
            d.documentId,
            d.inputKind,
            d.schemaVersion,
            JSON.stringify(d.document),
            JSON.stringify(d.scope),
            d.textSha256,
            d.extractedTextSha256,
            d.scopeSha256,
            d.artifactVerification,
            nowIso,
          ],
        );
      }
      if (input.versionOf) {
        // The composite foreign key also guarantees the original is owned by the same user.
        await session.query(
          `INSERT INTO investigation_versions (child_investigation_id, original_investigation_id, owner_id, created_at)
           VALUES ($1, $2, $3, $4);`,
          [input.investigationId, input.versionOf, input.ownerId, nowIso],
        );
      }
      if (input.reviewCheck) {
        // The composite foreign key also guarantees the review is owned by the same user.
        await session.query(
          `INSERT INTO review_checks (child_investigation_id, review_id, owner_id, claim_ids, block_claims, created_at)
           VALUES ($1, $2, $3, $4, $5, $6);`,
          [
            input.investigationId,
            input.reviewCheck.reviewId,
            input.ownerId,
            JSON.stringify(input.reviewCheck.claimIds),
            JSON.stringify(input.reviewCheck.blockClaims),
            nowIso,
          ],
        );
      }
      if (input.compare) {
        for (const d of input.compare.documents) {
          await session.query(
            `INSERT INTO comparison_documents (
               comparison_id, position, owner_id, document_id, label, input_kind, schema_version,
               document, scope, text_sha256, extracted_text_sha256, scope_sha256,
               artifact_verification, server_attested, corrected_block_count, created_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16);`,
            [
              input.investigationId,
              d.position,
              input.ownerId,
              d.documentId,
              d.label,
              d.inputKind,
              d.schemaVersion,
              JSON.stringify(d.document),
              JSON.stringify(d.scope),
              d.textSha256,
              d.extractedTextSha256,
              d.scopeSha256,
              d.artifactVerification,
              d.serverAttested,
              d.correctedBlockCount,
              nowIso,
            ],
          );
        }
      }
      if (input.comparisonVerification) {
        // The composite foreign key also guarantees the comparison is owned by the same user.
        await session.query(
          `INSERT INTO comparison_verifications (child_investigation_id, comparison_id, owner_id, claim_ids, created_at)
           VALUES ($1, $2, $3, $4, $5);`,
          [
            input.investigationId,
            input.comparisonVerification.comparisonId,
            input.ownerId,
            JSON.stringify(input.comparisonVerification.claimIds),
            nowIso,
          ],
        );
      }
      if (input.challenge) {
        const ch = input.challenge;
        // The composite foreign key also guarantees the parent is owned by the same user.
        await session.query(
          `INSERT INTO investigation_challenges (
             child_investigation_id, parent_investigation_id, owner_id, target_claim_id, mode, request, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7);`,
          [
            input.investigationId,
            ch.parentInvestigationId,
            input.ownerId,
            ch.targetClaimId,
            ch.mode,
            JSON.stringify(ch.request),
            nowIso,
          ],
        );
      }
      if (input.submittedDocument) {
        const d = input.submittedDocument;
        await session.query(
          `INSERT INTO submitted_documents (
             investigation_id, owner_id, input_kind, schema_version, document, scope, text_sha256,
             extracted_text_sha256, artifact_verification, corrected_block_count, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11);`,
          [
            input.investigationId,
            input.ownerId,
            d.inputKind,
            d.schemaVersion,
            JSON.stringify(d.document),
            JSON.stringify(d.scope),
            d.textSha256,
            d.extractedTextSha256,
            d.artifactVerification,
            d.correctedBlockCount,
            nowIso,
          ],
        );
      }
      return { kind: 'CREATED' as const, job: mapJobRow(inserted.rows[0]!) };
    });
  }

  /**
   * Claims the oldest runnable job. The capacity check, the durable all-user allowance check,
   * the claim and the dispatch-intent ledger row all happen in one transaction that holds a
   * transaction-scoped advisory lock, so concurrent workers (or processes) cannot both pass the
   * checks and overshoot maxRunning or the allowance. No attempt can start without its intent
   * recorded first.
   */
  async claimNext(input: ClaimInput): Promise<ClaimOutcome> {
    const nowIso = input.now.toISOString();
    const lockSupported = await this.claimLockSupported();
    return this.client.transaction(async (session) => {
      if (lockSupported) {
        await session.query('SELECT pg_advisory_xact_lock($1);', [JOB_CLAIM_LOCK_KEY]);
      }
      const running = await session.query<{ n: number | string }>(
        `SELECT COUNT(*) AS n FROM investigation_jobs WHERE state = 'RUNNING' AND lease_expires_at > $1;`,
        [nowIso],
      );
      if (Number(running.rows[0]?.n ?? 0) >= input.maxRunning) {
        return { kind: 'AT_CAPACITY' as const };
      }

      const candidates = await session.query<{ investigation_id: string }>(
        `SELECT investigation_id FROM investigation_jobs
         WHERE state = 'QUEUED' AND deadline_at > $1 AND cancel_requested_at IS NULL
         ORDER BY created_at ASC, investigation_id ASC LIMIT 5;`,
        [nowIso],
      );

      for (const candidate of candidates.rows) {
        const since = new Date(input.now.getTime() - DAY_MS).toISOString();
        const used = await session.query<{ n: number | string }>(
          'SELECT COUNT(*) AS n FROM provider_dispatch_ledger WHERE intent_at > $1;',
          [since],
        );
        if (Number(used.rows[0]?.n ?? 0) >= input.globalDailyAttemptLimit) {
          const failed = await session.query<{ investigation_id: string }>(
            `UPDATE investigation_jobs
             SET state = 'FAILED', error_code = 'GLOBAL_ALLOWANCE_EXHAUSTED', finished_at = $2, updated_at = $2
             WHERE investigation_id = $1 AND state = 'QUEUED'
             RETURNING investigation_id;`,
            [candidate.investigation_id, nowIso],
          );
          if (!failed.rows[0]) continue;
          await session.query(
            `UPDATE investigations SET status = 'FAILED', updated_at = $2 WHERE id = $1;`,
            [candidate.investigation_id, nowIso],
          );
          return {
            kind: 'ALLOWANCE_EXHAUSTED' as const,
            failedInvestigationId: candidate.investigation_id,
          };
        }

        const claimed = await session.query<JobRow>(
          `UPDATE investigation_jobs
           SET state = 'RUNNING',
               attempt_count = attempt_count + 1,
               lease_token = lease_token + 1,
               lease_owner = $2,
               lease_expires_at = $3,
               heartbeat_at = $4,
               started_at = COALESCE(started_at, $4),
               updated_at = $4
           WHERE investigation_id = $1 AND state = 'QUEUED' AND attempt_count < max_attempts
           RETURNING ${JOB_COLUMNS}, input_text;`,
          [
            candidate.investigation_id,
            input.workerId,
            new Date(input.now.getTime() + input.leaseMs).toISOString(),
            nowIso,
          ],
        );
        const row = claimed.rows[0];
        if (!row) continue;
        const job = mapJobRow(row);

        const ledgerEntryId = crypto.randomUUID();
        const reserved =
          input.reservedModelRequestsByKind?.[job.jobKind] ?? input.reservedModelRequests;
        await session.query(
          `INSERT INTO provider_dispatch_ledger (
             id, owner_id, investigation_id, attempt_number, lease_token, outcome,
             reserved_model_requests, accounted_model_requests, intent_at
           ) VALUES ($1, $2, $3, $4, $5, 'DISPATCHED', $6, $6, $7);`,
          [
            ledgerEntryId,
            job.ownerId,
            job.investigationId,
            job.attemptCount,
            job.leaseToken,
            reserved,
            nowIso,
          ],
        );
        await session.query(
          `UPDATE investigations SET status = 'IN_PROGRESS', updated_at = $2 WHERE id = $1;`,
          [job.investigationId, nowIso],
        );
        return {
          kind: 'CLAIMED' as const,
          job: { ...job, inputText: row.input_text ?? '', ledgerEntryId },
        };
      }
      return { kind: 'NONE' as const };
    });
  }

  private lockSupport: boolean | null = null;

  /** Real PostgreSQL has advisory locks; the emulator does not (and is single-threaded). */
  private async claimLockSupported(): Promise<boolean> {
    if (this.lockSupport === null) {
      try {
        await this.client.query('SELECT pg_advisory_xact_lock($1);', [JOB_CLAIM_LOCK_KEY]);
        this.lockSupport = true;
      } catch {
        this.lockSupport = false;
      }
    }
    return this.lockSupport;
  }

  /**
   * Extends the lease and records progress. Returns ok=false when the lease was lost (expired
   * and reclaimed, cancelled to a terminal state, or the investigation was deleted).
   */
  async heartbeat(input: {
    investigationId: string;
    leaseToken: number;
    now: Date;
    leaseMs: number;
    currentStage?: string | null;
    stageProgress?: JobStageProgress[];
    checkpoint?: Record<string, unknown>;
  }): Promise<{ ok: boolean; cancelRequested: boolean }> {
    const nowIso = input.now.toISOString();
    const res = await this.client.query<{ cancel_requested_at: string | Date | null }>(
      `UPDATE investigation_jobs
       SET heartbeat_at = $3,
           lease_expires_at = $4,
           updated_at = $3,
           current_stage = COALESCE($5, current_stage),
           stage_progress = COALESCE($6::jsonb, stage_progress),
           checkpoint = COALESCE($7::jsonb, checkpoint)
       WHERE investigation_id = $1 AND lease_token = $2 AND state = 'RUNNING'
       RETURNING cancel_requested_at;`,
      [
        input.investigationId,
        input.leaseToken,
        nowIso,
        new Date(input.now.getTime() + input.leaseMs).toISOString(),
        input.currentStage ?? null,
        input.stageProgress ? JSON.stringify(input.stageProgress) : null,
        input.checkpoint ? JSON.stringify(input.checkpoint) : null,
      ],
    );
    const row = res.rows[0];
    if (!row) return { ok: false, cancelRequested: false };
    return { ok: true, cancelRequested: row.cancel_requested_at !== null };
  }

  /**
   * Fenced terminal transition, run inside the caller's completion transaction. Returns false
   * when this worker no longer holds the lease; the caller must then discard its results.
   */
  async completeAttempt(
    session: IDatabaseSession,
    input: {
      investigationId: string;
      leaseToken: number;
      state: TerminalJobState;
      errorCode: string | null;
      now: Date;
      stageProgress: JobStageProgress[];
      checkpoint?: Record<string, unknown>;
    },
  ): Promise<boolean> {
    const nowIso = input.now.toISOString();
    const res = await session.query<{ investigation_id: string }>(
      `UPDATE investigation_jobs
       SET state = $3, error_code = $4, finished_at = $5, updated_at = $5,
           lease_owner = NULL, lease_expires_at = NULL, current_stage = NULL,
           stage_progress = $6::jsonb, checkpoint = COALESCE($7::jsonb, checkpoint)
       WHERE investigation_id = $1 AND lease_token = $2 AND state = 'RUNNING'
       RETURNING investigation_id;`,
      [
        input.investigationId,
        input.leaseToken,
        input.state,
        input.errorCode,
        nowIso,
        JSON.stringify(input.stageProgress),
        input.checkpoint ? JSON.stringify(input.checkpoint) : null,
      ],
    );
    return res.rows.length > 0;
  }

  /** Records what an attempt actually admitted. Only called after a fenced completion. */
  async settleLedger(
    session: IDatabaseSession,
    input: {
      ledgerEntryId: string;
      observedModelRequests: number | null;
      observedSearchRequests: number | null;
      now: Date;
    },
  ): Promise<void> {
    // Unknown observations keep the full reservation accounted.
    await session.query(
      `UPDATE provider_dispatch_ledger
       SET outcome = 'SETTLED', settled_at = $2,
           observed_model_requests = $3, observed_search_requests = $4,
           accounted_model_requests = COALESCE($3, reserved_model_requests)
       WHERE id = $1 AND outcome = 'DISPATCHED';`,
      [
        input.ledgerEntryId,
        input.now.toISOString(),
        input.observedModelRequests,
        input.observedSearchRequests,
      ],
    );
  }

  /**
   * Crash recovery. A RUNNING job whose lease expired is requeued when attempts and deadline
   * remain, cancelled when cancellation was requested, and otherwise marked INTERRUPTED. Its
   * dispatch intent becomes UNCERTAIN and stays accounted at the full reservation. Queued jobs
   * past their deadline fail with QUEUE_DEADLINE_EXCEEDED.
   */
  async recoverStale(now: Date): Promise<RecoveryResult> {
    const nowIso = now.toISOString();
    const result: RecoveryResult = {
      requeued: [],
      interrupted: [],
      cancelled: [],
      expiredQueued: [],
    };

    const stale = await this.client.query<JobRow>(
      `SELECT ${JOB_COLUMNS} FROM investigation_jobs
       WHERE state = 'RUNNING' AND lease_expires_at <= $1;`,
      [nowIso],
    );
    for (const row of stale.rows) {
      const job = mapJobRow(row);
      await this.client.transaction(async (session) => {
        let next: JobState;
        let errorCode: string | null = null;
        if (job.cancelRequestedAt) {
          next = 'CANCELLED';
        } else if (job.attemptCount < job.maxAttempts && new Date(job.deadlineAt) > now) {
          next = 'QUEUED';
        } else {
          next = 'INTERRUPTED';
          errorCode = 'LEASE_EXPIRED';
        }
        const updated = await session.query<{ investigation_id: string }>(
          `UPDATE investigation_jobs
           SET state = $3, error_code = $4, lease_owner = NULL, lease_expires_at = NULL,
               current_stage = NULL, updated_at = $5, finished_at = $6
           WHERE investigation_id = $1 AND lease_token = $2 AND state = 'RUNNING' AND lease_expires_at <= $5
           RETURNING investigation_id;`,
          [
            job.investigationId,
            job.leaseToken,
            next,
            errorCode,
            nowIso,
            next === 'QUEUED' ? null : nowIso,
          ],
        );
        if (!updated.rows[0]) return;
        await session.query(
          `UPDATE provider_dispatch_ledger SET outcome = 'UNCERTAIN'
           WHERE investigation_id = $1 AND lease_token = $2 AND outcome = 'DISPATCHED';`,
          [job.investigationId, job.leaseToken],
        );
        if (next !== 'QUEUED') {
          await session.query(
            `UPDATE investigations SET status = $2, updated_at = $3 WHERE id = $1;`,
            // The job state carries the precise outcome; the investigation status is coarse.
            [job.investigationId, 'FAILED', nowIso],
          );
        }
        if (next === 'QUEUED') result.requeued.push(job.investigationId);
        else if (next === 'CANCELLED') result.cancelled.push(job.investigationId);
        else result.interrupted.push(job.investigationId);
      });
    }

    const expired = await this.client.query<{ investigation_id: string }>(
      `UPDATE investigation_jobs
       SET state = 'FAILED', error_code = 'QUEUE_DEADLINE_EXCEEDED', finished_at = $1, updated_at = $1
       WHERE state = 'QUEUED' AND deadline_at <= $1
       RETURNING investigation_id;`,
      [nowIso],
    );
    for (const row of expired.rows) {
      result.expiredQueued.push(row.investigation_id);
      await this.client.query(
        `UPDATE investigations SET status = 'FAILED', updated_at = $2 WHERE id = $1;`,
        [row.investigation_id, nowIso],
      );
    }
    return result;
  }

  /**
   * Owner-scoped cancellation. A queued job is cancelled immediately. A running job is flagged;
   * its worker observes the flag at the next heartbeat and aborts. Returns null when the job does
   * not exist or belongs to someone else.
   */
  async requestCancel(input: {
    ownerId: string;
    investigationId: string;
    now: Date;
  }): Promise<{ state: JobState; cancelRequested: boolean } | null> {
    const nowIso = input.now.toISOString();
    const queued = await this.client.query<{ state: JobState }>(
      `UPDATE investigation_jobs
       SET state = 'CANCELLED', cancel_requested_at = $3, finished_at = $3, updated_at = $3
       WHERE investigation_id = $1 AND owner_id = $2 AND state = 'QUEUED'
       RETURNING state;`,
      [input.investigationId, input.ownerId, nowIso],
    );
    if (queued.rows[0]) {
      await this.client.query(
        `UPDATE investigations SET status = 'FAILED', updated_at = $2 WHERE id = $1 AND owner_id = $3;`,
        [input.investigationId, nowIso, input.ownerId],
      );
      return { state: 'CANCELLED', cancelRequested: true };
    }
    const running = await this.client.query<{ state: JobState }>(
      `UPDATE investigation_jobs
       SET cancel_requested_at = COALESCE(cancel_requested_at, $3), updated_at = $3
       WHERE investigation_id = $1 AND owner_id = $2 AND state = 'RUNNING'
       RETURNING state;`,
      [input.investigationId, input.ownerId, nowIso],
    );
    if (running.rows[0]) return { state: 'RUNNING', cancelRequested: true };

    const current = await this.findForOwner(input.ownerId, input.investigationId);
    if (!current) return null;
    return { state: current.state, cancelRequested: current.cancelRequestedAt !== null };
  }

  async findForOwner(ownerId: string, investigationId: string): Promise<JobRecord | null> {
    const res = await this.client.query<JobRow>(
      `SELECT ${JOB_COLUMNS} FROM investigation_jobs WHERE investigation_id = $1 AND owner_id = $2;`,
      [investigationId, ownerId],
    );
    return res.rows[0] ? mapJobRow(res.rows[0]) : null;
  }

  async listForOwner(
    ownerId: string,
    options: { limit: number; createdBefore?: Date },
  ): Promise<
    Array<JobRecord & { inputPreview: string; reportStatus: string | null; savedAt: string | null }>
  > {
    const limit = Math.min(Math.max(options.limit, 1), 100);
    const params: unknown[] = [ownerId, limit];
    let cursorClause = '';
    if (options.createdBefore) {
      params.push(options.createdBefore.toISOString());
      cursorClause = 'AND j.created_at < $3';
    }
    const res = await this.client.query<
      JobRow & {
        input_preview: string;
        report_status: string | null;
        saved_at: string | Date | null;
      }
    >(
      `SELECT ${PREFIXED_JOB_COLUMNS}, SUBSTRING(j.input_text FROM 1 FOR 160) AS input_preview,
              r.report_status AS report_status, i.saved_at AS saved_at
       FROM investigation_jobs j
       LEFT JOIN investigation_reports r ON r.investigation_id = j.investigation_id
       LEFT JOIN investigations i ON i.id = j.investigation_id
       LEFT JOIN comparison_verifications cv ON cv.child_investigation_id = j.investigation_id
       LEFT JOIN review_checks rc ON rc.child_investigation_id = j.investigation_id
       WHERE j.owner_id = $1 AND j.job_kind = 'INVESTIGATION' AND cv.child_investigation_id IS NULL
         AND rc.child_investigation_id IS NULL ${cursorClause}
       ORDER BY j.created_at DESC, j.investigation_id DESC LIMIT $2;`,
      params,
    );
    return res.rows.map((row) => ({
      ...mapJobRow(row),
      inputPreview: row.input_preview ?? '',
      reportStatus: row.report_status ?? null,
      savedAt: iso(row.saved_at),
    }));
  }

  /** The submitted document of an owned investigation, or null (not owned, or a plain text job). */
  async findSubmittedDocumentForOwner(
    ownerId: string,
    investigationId: string,
  ): Promise<SubmittedDocumentRecord | null> {
    return this.loadSubmittedDocument(`WHERE investigation_id = $1 AND owner_id = $2`, [
      investigationId,
      ownerId,
    ]);
  }

  /** Worker-side load by investigation id (the worker holds the job's lease). */
  async findSubmittedDocumentForJob(
    investigationId: string,
  ): Promise<SubmittedDocumentRecord | null> {
    return this.loadSubmittedDocument(`WHERE investigation_id = $1`, [investigationId]);
  }

  private async loadSubmittedDocument(
    where: string,
    params: unknown[],
  ): Promise<SubmittedDocumentRecord | null> {
    const res = await this.client.query<{
      input_kind: SubmittedDocumentRecord['inputKind'];
      schema_version: number;
      document: unknown;
      scope: unknown;
      text_sha256: string;
      extracted_text_sha256: string;
      artifact_verification: SubmittedDocumentRecord['artifactVerification'];
      corrected_block_count: number;
      created_at: string | Date;
    }>(
      `SELECT input_kind, schema_version, document, scope, text_sha256, extracted_text_sha256,
              artifact_verification, corrected_block_count, created_at
       FROM submitted_documents ${where};`,
      params,
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      inputKind: row.input_kind,
      schemaVersion: Number(row.schema_version),
      document: parseJson<unknown>(row.document, null),
      scope: parseJson<unknown>(row.scope, null),
      textSha256: row.text_sha256,
      extractedTextSha256: row.extracted_text_sha256,
      artifactVerification: row.artifact_verification,
      correctedBlockCount: Number(row.corrected_block_count),
      createdAt: iso(row.created_at)!,
    };
  }

  /** Report status for an owned job, or null when no report is stored. */
  async reportStatusForOwner(ownerId: string, investigationId: string): Promise<string | null> {
    const res = await this.client.query<{ report_status: string }>(
      `SELECT r.report_status FROM investigation_reports r
       JOIN investigations i ON i.id = r.investigation_id
       WHERE r.investigation_id = $1 AND i.owner_id = $2;`,
      [investigationId, ownerId],
    );
    return res.rows[0]?.report_status ?? null;
  }

  /** Worker-side: the Challenge link of a claimed job (the worker holds its lease). */
  async findChallengeLinkForJob(childInvestigationId: string): Promise<ChallengeLinkRecord | null> {
    return this.loadChallengeLink('WHERE child_investigation_id = $1', [childInvestigationId]);
  }

  async findChallengeLinkForOwner(
    ownerId: string,
    childInvestigationId: string,
  ): Promise<ChallengeLinkRecord | null> {
    return this.loadChallengeLink('WHERE child_investigation_id = $1 AND owner_id = $2', [
      childInvestigationId,
      ownerId,
    ]);
  }

  private async loadChallengeLink(
    where: string,
    params: unknown[],
  ): Promise<ChallengeLinkRecord | null> {
    const res = await this.client.query<{
      child_investigation_id: string;
      parent_investigation_id: string;
      owner_id: string;
      target_claim_id: string;
      mode: ChallengeLinkInput['mode'];
      request: unknown;
      created_at: string | Date;
    }>(
      `SELECT child_investigation_id, parent_investigation_id, owner_id, target_claim_id, mode, request, created_at
       FROM investigation_challenges ${where};`,
      params,
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      childInvestigationId: row.child_investigation_id,
      parentInvestigationId: row.parent_investigation_id,
      ownerId: row.owner_id,
      targetClaimId: row.target_claim_id,
      mode: row.mode,
      request: parseJson<unknown>(row.request, null),
      createdAt: iso(row.created_at)!,
    };
  }

  /** The owner's Challenges of one parent investigation, newest first, with job state and outcome. */
  async listChallengesForOwner(
    ownerId: string,
    parentInvestigationId: string,
  ): Promise<Array<ChallengeLinkRecord & { job: JobRecord | null; outcome: string | null }>> {
    const res = await this.client.query<
      JobRow & {
        child_investigation_id: string;
        parent_investigation_id: string;
        target_claim_id: string;
        mode: ChallengeLinkInput['mode'];
        request: unknown;
        link_created_at: string | Date;
        outcome: string | null;
      }
    >(
      `SELECT c.child_investigation_id, c.parent_investigation_id, c.target_claim_id, c.mode, c.request,
              c.created_at AS link_created_at, r.outcome AS outcome, ${PREFIXED_JOB_COLUMNS}
       FROM investigation_challenges c
       LEFT JOIN investigation_jobs j ON j.investigation_id = c.child_investigation_id
       LEFT JOIN challenge_results r ON r.investigation_id = c.child_investigation_id
       WHERE c.owner_id = $1 AND c.parent_investigation_id = $2
       ORDER BY c.created_at DESC LIMIT 50;`,
      [ownerId, parentInvestigationId],
    );
    return res.rows.map((row) => ({
      childInvestigationId: row.child_investigation_id,
      parentInvestigationId: row.parent_investigation_id,
      ownerId,
      targetClaimId: row.target_claim_id,
      mode: row.mode,
      request: parseJson<unknown>(row.request, null),
      createdAt: iso(row.link_created_at)!,
      job: row.investigation_id ? mapJobRow(row) : null,
      outcome: row.outcome ?? null,
    }));
  }

  async findChallengeResultForOwner(
    ownerId: string,
    childInvestigationId: string,
  ): Promise<{ document: unknown; digest: string; outcome: string; createdAt: string } | null> {
    const res = await this.client.query<{
      result_document: unknown;
      result_digest: string;
      outcome: string;
      created_at: string | Date;
    }>(
      `SELECT result_document, result_digest, outcome, created_at FROM challenge_results
       WHERE investigation_id = $1 AND owner_id = $2;`,
      [childInvestigationId, ownerId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      document: parseJson<unknown>(row.result_document, null),
      digest: row.result_digest,
      outcome: row.outcome,
      createdAt: iso(row.created_at)!,
    };
  }

  /** Accounted attempts and model requests for one owner over the trailing 24 hours. */
  async usageForOwner(
    ownerId: string,
    now: Date,
  ): Promise<{ attempts: number; uncertainAttempts: number; accountedModelRequests: number }> {
    const since = new Date(now.getTime() - DAY_MS).toISOString();
    const res = await this.client.query<{ outcome: string; accounted_model_requests: number }>(
      `SELECT outcome, accounted_model_requests FROM provider_dispatch_ledger
       WHERE owner_id = $1 AND intent_at > $2;`,
      [ownerId, since],
    );
    return {
      attempts: res.rows.length,
      uncertainAttempts: res.rows.filter((r) => r.outcome !== 'SETTLED').length,
      accountedModelRequests: res.rows.reduce(
        (sum, r) => sum + Number(r.accounted_model_requests),
        0,
      ),
    };
  }
}

// ---------------------------------------------------------------------------
// Phase 9: comparisons
// ---------------------------------------------------------------------------

interface ComparisonDocumentRow {
  position: number | string;
  document_id: string;
  label: string;
  input_kind: ComparisonDocumentInput['inputKind'];
  schema_version: number | string;
  document: unknown;
  scope: unknown;
  text_sha256: string;
  extracted_text_sha256: string;
  scope_sha256: string;
  artifact_verification: ComparisonDocumentInput['artifactVerification'];
  server_attested: boolean;
  corrected_block_count: number | string;
  created_at: string | Date;
}

function mapComparisonDocument(row: ComparisonDocumentRow): ComparisonDocumentRecord {
  return {
    position: Number(row.position),
    documentId: row.document_id,
    label: row.label,
    inputKind: row.input_kind,
    schemaVersion: Number(row.schema_version),
    document: parseJson<unknown>(row.document, null),
    scope: parseJson<unknown>(row.scope, null),
    textSha256: row.text_sha256,
    extractedTextSha256: row.extracted_text_sha256,
    scopeSha256: row.scope_sha256,
    artifactVerification: row.artifact_verification,
    serverAttested: Boolean(row.server_attested),
    correctedBlockCount: Number(row.corrected_block_count),
    createdAt: iso(row.created_at)!,
  };
}

const COMPARISON_DOCUMENT_COLUMNS = `position, document_id, label, input_kind, schema_version, document, scope,
  text_sha256, extracted_text_sha256, scope_sha256, artifact_verification, server_attested,
  corrected_block_count, created_at`;

/** Owner-scoped and worker-side reads of comparisons. */
export class PgComparisonRepository {
  constructor(private readonly client: IDatabaseClient) {}

  /** Worker-side: the documents of a claimed comparison job (the worker holds its lease). */
  async findDocumentsForJob(comparisonId: string): Promise<ComparisonDocumentRecord[]> {
    const res = await this.client.query<ComparisonDocumentRow>(
      `SELECT ${COMPARISON_DOCUMENT_COLUMNS} FROM comparison_documents
       WHERE comparison_id = $1 ORDER BY position ASC;`,
      [comparisonId],
    );
    return res.rows.map(mapComparisonDocument);
  }

  async findDocumentsForOwner(
    ownerId: string,
    comparisonId: string,
  ): Promise<ComparisonDocumentRecord[]> {
    const res = await this.client.query<ComparisonDocumentRow>(
      `SELECT ${COMPARISON_DOCUMENT_COLUMNS} FROM comparison_documents
       WHERE comparison_id = $1 AND owner_id = $2 ORDER BY position ASC;`,
      [comparisonId, ownerId],
    );
    return res.rows.map(mapComparisonDocument);
  }

  async findResultForOwner(
    ownerId: string,
    comparisonId: string,
  ): Promise<{ document: unknown; digest: string; status: string; createdAt: string } | null> {
    const res = await this.client.query<{
      result_document: unknown;
      result_digest: string;
      status: string;
      created_at: string | Date;
    }>(
      `SELECT result_document, result_digest, status, created_at FROM comparison_results
       WHERE comparison_id = $1 AND owner_id = $2;`,
      [comparisonId, ownerId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      document: parseJson<unknown>(row.result_document, null),
      digest: row.result_digest,
      status: row.status,
      createdAt: iso(row.created_at)!,
    };
  }

  /** The owner's comparisons, newest first, with job state, result status, labels and saved state. */
  async listForOwner(
    ownerId: string,
    limit: number,
  ): Promise<
    Array<{ job: JobRecord; resultStatus: string | null; savedAt: string | null; labels: string[] }>
  > {
    const res = await this.client.query<
      JobRow & { result_status: string | null; saved_at: string | Date | null }
    >(
      `SELECT ${PREFIXED_JOB_COLUMNS}, r.status AS result_status, i.saved_at AS saved_at
       FROM investigation_jobs j
       LEFT JOIN comparison_results r ON r.comparison_id = j.investigation_id
       LEFT JOIN investigations i ON i.id = j.investigation_id
       WHERE j.owner_id = $1 AND j.job_kind = 'COMPARE'
       ORDER BY j.created_at DESC, j.investigation_id DESC LIMIT $2;`,
      [ownerId, Math.min(Math.max(limit, 1), 100)],
    );
    const out = [];
    for (const row of res.rows) {
      const labels = await this.client.query<{ label: string }>(
        'SELECT label FROM comparison_documents WHERE comparison_id = $1 AND owner_id = $2 ORDER BY position ASC;',
        [row.investigation_id, ownerId],
      );
      out.push({
        job: mapJobRow(row),
        resultStatus: row.result_status ?? null,
        savedAt: iso(row.saved_at),
        labels: labels.rows.map((l) => l.label),
      });
    }
    return out;
  }

  /** Verification investigations linked to an owned comparison, with job state and report status. */
  async listVerificationsForOwner(
    ownerId: string,
    comparisonId: string,
  ): Promise<ComparisonVerificationRecord[]> {
    const res = await this.client.query<
      JobRow & {
        child_investigation_id: string;
        comparison_id: string;
        claim_ids: unknown;
        link_created_at: string | Date;
        report_status: string | null;
      }
    >(
      `SELECT v.child_investigation_id, v.comparison_id, v.claim_ids, v.created_at AS link_created_at,
              r.report_status AS report_status, ${PREFIXED_JOB_COLUMNS}
       FROM comparison_verifications v
       LEFT JOIN investigation_jobs j ON j.investigation_id = v.child_investigation_id
       LEFT JOIN investigation_reports r ON r.investigation_id = v.child_investigation_id
       WHERE v.owner_id = $1 AND v.comparison_id = $2
       ORDER BY v.created_at DESC LIMIT 50;`,
      [ownerId, comparisonId],
    );
    return res.rows.map((row) => ({
      childInvestigationId: row.child_investigation_id,
      comparisonId: row.comparison_id,
      claimIds: parseJson<string[]>(row.claim_ids, []),
      createdAt: iso(row.link_created_at)!,
      job: row.investigation_id ? mapJobRow(row) : null,
      reportStatus: row.report_status ?? null,
    }));
  }

  /** The comparison an investigation verifies, when it is a linked verification. */
  async findVerificationParent(childInvestigationId: string): Promise<string | null> {
    const res = await this.client.query<{ comparison_id: string }>(
      'SELECT comparison_id FROM comparison_verifications WHERE child_investigation_id = $1;',
      [childInvestigationId],
    );
    return res.rows[0]?.comparison_id ?? null;
  }
}

/** Stores a comparison report in the caller's transaction (with the fenced job completion). */
export async function saveComparisonResult(
  session: IDatabaseSession,
  input: {
    comparisonId: string;
    ownerId: string;
    status: 'COMPLETED' | 'PARTIAL' | 'FAILED';
    analysisVersion: string;
    document: unknown;
    digest: string;
    now: Date;
  },
): Promise<void> {
  await session.query(
    `INSERT INTO comparison_results (
       comparison_id, owner_id, status, analysis_version, result_document, result_digest, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7);`,
    [
      input.comparisonId,
      input.ownerId,
      input.status,
      input.analysisVersion,
      JSON.stringify(input.document),
      input.digest,
      input.now.toISOString(),
    ],
  );
}

/** Stores a Challenge result in the caller's transaction (with the fenced job completion). */
export async function saveChallengeResult(
  session: IDatabaseSession,
  input: {
    childInvestigationId: string;
    ownerId: string;
    parentInvestigationId: string;
    outcome: string;
    analysisVersion: string;
    document: unknown;
    digest: string;
    now: Date;
  },
): Promise<void> {
  await session.query(
    `INSERT INTO challenge_results (
       investigation_id, owner_id, parent_investigation_id, outcome, analysis_version,
       result_document, result_digest, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
    [
      input.childInvestigationId,
      input.ownerId,
      input.parentInvestigationId,
      input.outcome,
      input.analysisVersion,
      JSON.stringify(input.document),
      input.digest,
      input.now.toISOString(),
    ],
  );
}

// ---------------------------------------------------------------------------
// Phase 10: editorial reviews
// ---------------------------------------------------------------------------

interface ReviewDraftRow {
  document_id: string;
  input_kind: ReviewDraftInput['inputKind'];
  schema_version: number;
  document: unknown;
  scope: unknown;
  text_sha256: string;
  extracted_text_sha256: string;
  scope_sha256: string;
  artifact_verification: ReviewDraftInput['artifactVerification'];
  created_at: string | Date;
}

const REVIEW_DRAFT_COLUMNS = `document_id, input_kind, schema_version, document, scope, text_sha256,
  extracted_text_sha256, scope_sha256, artifact_verification, created_at`;

function mapReviewDraft(row: ReviewDraftRow): ReviewDraftRecord {
  return {
    documentId: row.document_id,
    inputKind: row.input_kind,
    schemaVersion: Number(row.schema_version),
    document: parseJson<unknown>(row.document, null),
    scope: parseJson<unknown>(row.scope, null),
    textSha256: row.text_sha256,
    extractedTextSha256: row.extracted_text_sha256,
    scopeSha256: row.scope_sha256,
    artifactVerification: row.artifact_verification,
    createdAt: iso(row.created_at)!,
  };
}

/** Owner-scoped and worker-side reads and the mutable editorial state of reviews. */
export class PgReviewRepository {
  constructor(private readonly client: IDatabaseClient) {}

  /** Worker-side: the draft of a claimed review job (the worker holds its lease). */
  async findDraftForJob(reviewId: string): Promise<ReviewDraftRecord | null> {
    const res = await this.client.query<ReviewDraftRow>(
      `SELECT ${REVIEW_DRAFT_COLUMNS} FROM review_drafts WHERE review_id = $1;`,
      [reviewId],
    );
    return res.rows[0] ? mapReviewDraft(res.rows[0]) : null;
  }

  async findDraftForOwner(ownerId: string, reviewId: string): Promise<ReviewDraftRecord | null> {
    const res = await this.client.query<ReviewDraftRow>(
      `SELECT ${REVIEW_DRAFT_COLUMNS} FROM review_drafts WHERE review_id = $1 AND owner_id = $2;`,
      [reviewId, ownerId],
    );
    return res.rows[0] ? mapReviewDraft(res.rows[0]) : null;
  }

  async findResultForOwner(
    ownerId: string,
    reviewId: string,
  ): Promise<{ document: unknown; digest: string; status: string } | null> {
    const res = await this.client.query<{
      result_document: unknown;
      result_digest: string;
      status: string;
    }>(
      `SELECT result_document, result_digest, status FROM review_results
       WHERE review_id = $1 AND owner_id = $2;`,
      [reviewId, ownerId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      document: parseJson<unknown>(row.result_document, null),
      digest: row.result_digest,
      status: row.status,
    };
  }

  /** The owner's reviews, newest first, with job state, result status and saved state. */
  async listForOwner(
    ownerId: string,
    limit: number,
  ): Promise<Array<{ job: JobRecord; resultStatus: string | null; savedAt: string | null }>> {
    const res = await this.client.query<
      JobRow & { result_status: string | null; saved_at: string | Date | null }
    >(
      `SELECT ${PREFIXED_JOB_COLUMNS}, r.status AS result_status, i.saved_at AS saved_at
       FROM investigation_jobs j
       LEFT JOIN review_results r ON r.review_id = j.investigation_id
       LEFT JOIN investigations i ON i.id = j.investigation_id
       WHERE j.owner_id = $1 AND j.job_kind = 'REVIEW'
       ORDER BY j.created_at DESC, j.investigation_id DESC LIMIT $2;`,
      [ownerId, Math.min(Math.max(limit, 1), 100)],
    );
    return res.rows.map((row) => ({
      job: mapJobRow(row),
      resultStatus: row.result_status ?? null,
      savedAt: iso(row.saved_at),
    }));
  }

  async getSelection(
    ownerId: string,
    reviewId: string,
  ): Promise<{ claimIds: string[]; confirmedAt: string | null } | null> {
    const res = await this.client.query<{ claim_ids: unknown; confirmed_at: string | Date | null }>(
      'SELECT claim_ids, confirmed_at FROM review_selections WHERE review_id = $1 AND owner_id = $2;',
      [reviewId, ownerId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return { claimIds: parseJson<string[]>(row.claim_ids, []), confirmedAt: iso(row.confirmed_at) };
  }

  /** Replaces the selection. Refused (false) once checks were queued from it. */
  async updateSelection(
    ownerId: string,
    reviewId: string,
    claimIds: string[],
    now: Date,
  ): Promise<boolean> {
    const res = await this.client.query(
      `UPDATE review_selections SET claim_ids = $3, updated_at = $4
       WHERE review_id = $1 AND owner_id = $2 AND confirmed_at IS NULL;`,
      [reviewId, ownerId, JSON.stringify(claimIds), now.toISOString()],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** Marks the selection confirmed (checks were queued). Idempotent. */
  async confirmSelection(ownerId: string, reviewId: string, now: Date): Promise<void> {
    await this.client.query(
      `UPDATE review_selections SET confirmed_at = COALESCE(confirmed_at, $3), updated_at = $3
       WHERE review_id = $1 AND owner_id = $2;`,
      [reviewId, ownerId, now.toISOString()],
    );
  }

  /** Check investigations linked to an owned review, with job state and report status. */
  async listChecksForOwner(ownerId: string, reviewId: string): Promise<ReviewCheckRecord[]> {
    const res = await this.client.query<
      JobRow & {
        child_investigation_id: string;
        review_id: string;
        claim_ids: unknown;
        block_claims: unknown;
        link_created_at: string | Date;
        report_status: string | null;
      }
    >(
      `SELECT c.child_investigation_id, c.review_id, c.claim_ids, c.block_claims,
              c.created_at AS link_created_at, r.report_status AS report_status, ${PREFIXED_JOB_COLUMNS}
       FROM review_checks c
       LEFT JOIN investigation_jobs j ON j.investigation_id = c.child_investigation_id
       LEFT JOIN investigation_reports r ON r.investigation_id = c.child_investigation_id
       WHERE c.owner_id = $1 AND c.review_id = $2
       ORDER BY c.created_at ASC LIMIT 50;`,
      [ownerId, reviewId],
    );
    return res.rows.map((row) => ({
      childInvestigationId: row.child_investigation_id,
      reviewId: row.review_id,
      claimIds: parseJson<string[]>(row.claim_ids, []),
      blockClaims: parseJson<Record<string, string>>(row.block_claims, {}),
      createdAt: iso(row.link_created_at)!,
      job: row.investigation_id ? mapJobRow(row) : null,
      reportStatus: row.report_status ?? null,
    }));
  }

  /** The review an investigation checks, when it is a linked check. */
  async findCheckParent(childInvestigationId: string): Promise<string | null> {
    const res = await this.client.query<{ review_id: string }>(
      'SELECT review_id FROM review_checks WHERE child_investigation_id = $1;',
      [childInvestigationId],
    );
    return res.rows[0]?.review_id ?? null;
  }

  async listRecommendationStates(ownerId: string, reviewId: string): Promise<Map<string, string>> {
    const res = await this.client.query<{ recommendation_id: string; state: string }>(
      `SELECT recommendation_id, state FROM review_recommendation_states
       WHERE review_id = $1 AND owner_id = $2;`,
      [reviewId, ownerId],
    );
    return new Map(res.rows.map((r) => [r.recommendation_id, r.state]));
  }

  async setRecommendationState(
    ownerId: string,
    reviewId: string,
    recommendationId: string,
    state: 'PENDING' | 'ACCEPTED' | 'DISMISSED',
    now: Date,
  ): Promise<void> {
    await this.client.transaction(async (session) => {
      await session.query(
        'DELETE FROM review_recommendation_states WHERE review_id = $1 AND recommendation_id = $2 AND owner_id = $3;',
        [reviewId, recommendationId, ownerId],
      );
      await session.query(
        `INSERT INTO review_recommendation_states (review_id, recommendation_id, owner_id, state, updated_at)
         VALUES ($1, $2, $3, $4, $5);`,
        [reviewId, recommendationId, ownerId, state, now.toISOString()],
      );
    });
  }
}

/**
 * Stores a triage report, and the suggested selection as the initial editable selection, in the
 * caller's transaction (with the fenced job completion).
 */
export async function saveReviewResult(
  session: IDatabaseSession,
  input: {
    reviewId: string;
    ownerId: string;
    status: 'COMPLETED' | 'PARTIAL' | 'FAILED';
    analysisVersion: string;
    document: unknown;
    digest: string;
    suggestedClaimIds: string[];
    now: Date;
  },
): Promise<void> {
  await session.query(
    `INSERT INTO review_results (
       review_id, owner_id, status, analysis_version, result_document, result_digest, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7);`,
    [
      input.reviewId,
      input.ownerId,
      input.status,
      input.analysisVersion,
      JSON.stringify(input.document),
      input.digest,
      input.now.toISOString(),
    ],
  );
  await session.query(
    `INSERT INTO review_selections (review_id, owner_id, claim_ids, updated_at)
     VALUES ($1, $2, $3, $4);`,
    [
      input.reviewId,
      input.ownerId,
      JSON.stringify(input.suggestedClaimIds),
      input.now.toISOString(),
    ],
  );
}
