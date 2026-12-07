import crypto from 'node:crypto';
import os from 'node:os';
import type { StageExecutionRecord } from '@ghostwriter/core';
import {
  PgJobRepository,
  PgWorkspaceRepository,
  type ClaimedJob,
  type IDatabaseClient,
  type JobStageProgress,
  type RetentionPolicy,
  type TerminalJobState,
} from '@ghostwriter/db';
import type { InvestigationResponse } from '../api-types';
import type { ChallengeAttemptResult, WorkerAttemptResult } from '../challenge-service';
import { writeChallengeBundle } from '../challenge-service';
import { writeCompareBundle, type CompareAttemptResult } from '../compare-service';
import { toStoredDocument, writeReportBundle } from '../report-store';
import { writeReviewBundle, type ReviewAttemptResult } from '../review-service';

export interface JobRunnerConfig {
  /** Lease length. A worker that stops heartbeating loses the job after this long. */
  leaseMs: number;
  heartbeatMs: number;
  /** Jobs running at once across every worker sharing the database. */
  maxRunning: number;
  /** Attempts admitted across all owners in the trailing 24 hours. */
  globalDailyAttemptLimit: number;
  /** Model requests one attempt may make; recorded as the dispatch reservation. */
  reservedModelRequests: number;
  /** Reservation for a Challenge attempt (Phase 8), when it differs from an investigation's. */
  reservedChallengeModelRequests?: number;
  /** Reservation for a comparison attempt (Phase 9). */
  reservedCompareModelRequests?: number;
  /** Reservation for an editorial review triage attempt (Phase 10). */
  reservedReviewModelRequests?: number;
  /** Upper bound for one attempt (the service deadline). */
  attemptDeadlineMs: number;
  retention: RetentionPolicy;
  /** Minimum interval between retention sweeps. */
  purgeIntervalMs: number;
}

export interface AttemptContext {
  signal: AbortSignal;
  deadlineMs: number;
  onStageEvent: (record: StageExecutionRecord) => void;
}

export interface JobRunnerDeps {
  client: IDatabaseClient;
  config: JobRunnerConfig;
  executeAttempt: (job: ClaimedJob, ctx: AttemptContext) => Promise<WorkerAttemptResult>;
  /** In-process admission shared with the synchronous demo endpoint. */
  acquireSlot: () => boolean;
  releaseSlot: () => void;
  /** In-process allowance shared with the demo endpoint; checked before each claim. */
  isProcessAllowanceExhausted?: () => boolean;
  onAttemptAdmitted?: () => void;
  clock?: () => Date;
  workerId?: string;
}

export type AttemptDisposition =
  { kind: 'FINALIZED'; state: TerminalJobState; reportStored: boolean } | { kind: 'LEASE_LOST' };

/** Maps a report status to the job state. A technical shortfall is never reported as completed. */
export function jobStateForReport(status: InvestigationResponse['status']): TerminalJobState {
  switch (status) {
    case 'COMPLETED':
    case 'INSUFFICIENT_EVIDENCE':
      return 'COMPLETED';
    case 'EVALUATION_INCOMPLETE':
    case 'PARTIAL_FAILURE':
      return 'PARTIAL_FAILURE';
    case 'FAILED':
    default:
      return 'FAILED';
  }
}

class LeaseLostError extends Error {
  constructor() {
    super('Lease lost before completion.');
    this.name = 'LeaseLostError';
  }
}

function log(event: string, fields: Record<string, unknown> = {}): void {
  // Ids, codes and counts only. Never input text, report content or provider messages.
  console.log(JSON.stringify({ level: 'INFO', event, ...fields }));
}

/**
 * Request-driven durable job worker.
 *
 * There is no always-on worker on the free hosting tier. Any request to the workspace API calls
 * drain(), which recovers expired leases, claims runnable jobs up to the shared concurrency
 * limit, and runs them in this process after the response is sent. If the process is suspended
 * or restarted mid-run, the lease expires and the next drain recovers the job.
 */
export class JobRunner {
  private readonly jobs: PgJobRepository;
  private readonly workspace: PgWorkspaceRepository;
  private readonly clock: () => Date;
  readonly workerId: string;
  private draining: Promise<void> | null = null;
  private lastPurgeAt = 0;
  private readonly active = new Map<string, AbortController>();

  constructor(private readonly deps: JobRunnerDeps) {
    this.jobs = new PgJobRepository(deps.client);
    this.workspace = new PgWorkspaceRepository(deps.client);
    this.clock = deps.clock ?? (() => new Date());
    this.workerId =
      deps.workerId ??
      `${os.hostname().slice(0, 40)}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  }

  get runningCount(): number {
    return this.active.size;
  }

  /** Single-flight drain. Concurrent callers share the same promise. */
  drain(): Promise<void> {
    if (!this.draining) {
      this.draining = this.drainLoop().finally(() => {
        this.draining = null;
      });
    }
    return this.draining;
  }

  /** Aborts every attempt this process is running (shutdown). Leases then expire normally. */
  abortAll(reason = 'SHUTDOWN'): void {
    for (const controller of this.active.values()) controller.abort(reason);
  }

  private async drainLoop(): Promise<void> {
    try {
      const recovery = await this.jobs.recoverStale(this.clock());
      const recovered =
        recovery.requeued.length +
        recovery.interrupted.length +
        recovery.cancelled.length +
        recovery.expiredQueued.length;
      if (recovered > 0) {
        log('JOB_RECOVERY', {
          requeued: recovery.requeued.length,
          interrupted: recovery.interrupted.length,
          cancelled: recovery.cancelled.length,
          expiredQueued: recovery.expiredQueued.length,
        });
      }
      await this.maybePurge();
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'ERROR',
          event: 'JOB_RECOVERY_FAILED',
          errorClass: err instanceof Error ? err.name : 'UnknownError',
        }),
      );
      return;
    }

    for (;;) {
      if (this.deps.isProcessAllowanceExhausted?.()) return;
      if (!this.deps.acquireSlot()) return;
      let released = false;
      const release = () => {
        if (!released) {
          released = true;
          this.deps.releaseSlot();
        }
      };
      try {
        const outcome = await this.jobs.claimNext({
          workerId: this.workerId,
          now: this.clock(),
          leaseMs: this.deps.config.leaseMs,
          maxRunning: this.deps.config.maxRunning,
          globalDailyAttemptLimit: this.deps.config.globalDailyAttemptLimit,
          reservedModelRequests: this.deps.config.reservedModelRequests,
          reservedModelRequestsByKind: {
            ...(this.deps.config.reservedChallengeModelRequests !== undefined
              ? { CHALLENGE: this.deps.config.reservedChallengeModelRequests }
              : {}),
            ...(this.deps.config.reservedCompareModelRequests !== undefined
              ? { COMPARE: this.deps.config.reservedCompareModelRequests }
              : {}),
            ...(this.deps.config.reservedReviewModelRequests !== undefined
              ? { REVIEW: this.deps.config.reservedReviewModelRequests }
              : {}),
          },
        });
        if (outcome.kind === 'ALLOWANCE_EXHAUSTED') {
          log('JOB_ALLOWANCE_EXHAUSTED', { investigationId: outcome.failedInvestigationId });
          release();
          continue;
        }
        if (outcome.kind !== 'CLAIMED') {
          release();
          return;
        }
        this.deps.onAttemptAdmitted?.();
        await this.runClaimed(outcome.job);
      } catch (err) {
        console.error(
          JSON.stringify({
            level: 'ERROR',
            event: 'JOB_DRAIN_FAILED',
            errorClass: err instanceof Error ? err.name : 'UnknownError',
          }),
        );
        release();
        return;
      } finally {
        release();
      }
    }
  }

  private async maybePurge(): Promise<void> {
    const now = this.clock();
    if (now.getTime() - this.lastPurgeAt < this.deps.config.purgeIntervalMs) return;
    this.lastPurgeAt = now.getTime();
    const result = await this.workspace.purgeExpired(now, this.deps.config.retention);
    const total = Object.values(result).reduce((a, b) => a + b, 0);
    if (total > 0) log('RETENTION_PURGE', { ...result });
  }

  /** Runs one claimed attempt to a fenced terminal state. Exposed for tests. */
  async runClaimed(job: ClaimedJob): Promise<AttemptDisposition> {
    const { config } = this.deps;
    const controller = new AbortController();
    this.active.set(job.investigationId, controller);

    const stageProgress: JobStageProgress[] = [...job.stageProgress];
    let currentStage: string | null = null;
    let cancelRequested = false;
    let leaseLost = false;
    let lastConfirmedAt = this.clock().getTime();
    let flushChain: Promise<void> = Promise.resolve();

    const flush = () => {
      flushChain = flushChain.then(async () => {
        if (leaseLost) return;
        try {
          const hb = await this.jobs.heartbeat({
            investigationId: job.investigationId,
            leaseToken: job.leaseToken,
            now: this.clock(),
            leaseMs: config.leaseMs,
            currentStage,
            stageProgress,
            checkpoint: {
              attempt: job.attemptCount,
              completedStages: stageProgress.filter((s) => s.status === 'COMPLETED').length,
              lastCompletedStage:
                [...stageProgress].reverse().find((s) => s.status === 'COMPLETED')?.stage ?? null,
            },
          });
          if (!hb.ok) {
            leaseLost = true;
            controller.abort('LEASE_LOST');
          } else if (hb.cancelRequested && !cancelRequested) {
            cancelRequested = true;
            controller.abort('CANCELLED');
          }
        } catch {
          // A failed heartbeat is retried on the next tick; the lease covers short outages.
          // If the lease can no longer be confirmed it may already be expired and reclaimed by
          // another worker. Stop before the lease runs out so two workers never spend provider
          // quota on the same job at once.
          if (this.clock().getTime() - lastConfirmedAt >= config.leaseMs * 0.8) {
            leaseLost = true;
            controller.abort('LEASE_UNCONFIRMED');
          }
          return;
        }
        lastConfirmedAt = this.clock().getTime();
      });
      return flushChain;
    };

    const onStageEvent = (record: StageExecutionRecord) => {
      const progress: JobStageProgress = {
        stage: record.stage,
        status: record.status as JobStageProgress['status'],
        startedAt: record.startedAt ?? this.clock().toISOString(),
        ...(record.completedAt ? { completedAt: record.completedAt } : {}),
      };
      const index = stageProgress.findIndex(
        (s) => s.stage === record.stage && s.startedAt === progress.startedAt,
      );
      if (index >= 0) stageProgress[index] = progress;
      else stageProgress.push(progress);
      currentStage = record.status === 'RUNNING' ? record.stage : null;
      void flush();
    };

    const timer = setInterval(() => void flush(), config.heartbeatMs);
    const remainingMs = new Date(job.deadlineAt).getTime() - this.clock().getTime();
    const deadlineMs = Math.min(config.attemptDeadlineMs, remainingMs);

    let attempt: WorkerAttemptResult | null = null;
    try {
      if (deadlineMs > 0) {
        attempt = await this.deps.executeAttempt(job, {
          signal: controller.signal,
          deadlineMs,
          onStageEvent,
        });
      }
    } catch {
      attempt = null;
    } finally {
      clearInterval(timer);
      await flushChain;
      this.active.delete(job.investigationId);
    }

    if (leaseLost) {
      log('JOB_LEASE_LOST', { investigationId: job.investigationId, attempt: job.attemptCount });
      return { kind: 'LEASE_LOST' };
    }
    // A cancellation that arrived after the last heartbeat still counts.
    if (!cancelRequested && controller.signal.aborted && controller.signal.reason === 'CANCELLED') {
      cancelRequested = true;
    }

    let state: TerminalJobState;
    let errorCode: string | null = null;
    const report = attempt?.kind === 'REPORT' ? attempt : null;
    const challenge: ChallengeAttemptResult | null = attempt?.kind === 'CHALLENGE' ? attempt : null;
    const compare: CompareAttemptResult | null = attempt?.kind === 'COMPARE' ? attempt : null;
    const review: ReviewAttemptResult | null = attempt?.kind === 'REVIEW' ? attempt : null;
    if (cancelRequested) {
      state = 'CANCELLED';
    } else if (deadlineMs <= 0) {
      state = 'FAILED';
      errorCode = 'QUEUE_DEADLINE_EXCEEDED';
    } else if (report) {
      state = jobStateForReport(report.response.status);
      if (state === 'FAILED') errorCode = 'REPORT_FAILED';
    } else if (challenge) {
      state = challenge.result.outcome === 'INCOMPLETE_EXECUTION' ? 'PARTIAL_FAILURE' : 'COMPLETED';
    } else if (compare) {
      // A partial comparison is a technical shortfall, never reported as completed.
      state =
        compare.report.status === 'COMPLETED'
          ? 'COMPLETED'
          : compare.report.status === 'PARTIAL'
            ? 'PARTIAL_FAILURE'
            : 'FAILED';
      if (state === 'FAILED') errorCode = 'COMPARE_FAILED';
    } else if (review) {
      // A partial triage is a technical shortfall, never reported as completed.
      state =
        review.report.status === 'COMPLETED'
          ? 'COMPLETED'
          : review.report.status === 'PARTIAL'
            ? 'PARTIAL_FAILURE'
            : 'FAILED';
      if (state === 'FAILED') errorCode = 'REVIEW_FAILED';
    } else {
      state = 'FAILED';
      errorCode = attempt?.kind === 'ERROR' ? attempt.errorCode : 'INTERNAL_ERROR';
    }

    const finalize = async (
      finalState: TerminalJobState,
      finalErrorCode: string | null,
      withReport: boolean,
    ) =>
      this.deps.client.transaction(async (session) => {
        const now = this.clock();
        const fenced = await this.jobs.completeAttempt(session, {
          investigationId: job.investigationId,
          leaseToken: job.leaseToken,
          state: finalState,
          errorCode: finalErrorCode,
          now,
          stageProgress,
        });
        if (!fenced) throw new LeaseLostError();
        if (withReport && report) {
          await writeReportBundle(session, {
            result: report.result,
            document: toStoredDocument(report.response),
          });
        } else if (withReport && challenge) {
          await writeChallengeBundle(session, {
            childInvestigationId: job.investigationId,
            ownerId: job.ownerId,
            attempt: challenge,
            now,
          });
        } else if (withReport && compare) {
          await writeCompareBundle(session, {
            comparisonId: job.investigationId,
            ownerId: job.ownerId,
            attempt: compare,
            now,
          });
        } else if (withReport && review) {
          await writeReviewBundle(session, {
            reviewId: job.investigationId,
            ownerId: job.ownerId,
            attempt: review,
            now,
          });
        } else {
          await session.query(
            `UPDATE investigations SET status = 'FAILED', updated_at = $2 WHERE id = $1;`,
            [job.investigationId, now.toISOString()],
          );
        }
        const telemetry = report?.result.providerTelemetry;
        await this.jobs.settleLedger(session, {
          ledgerEntryId: job.ledgerEntryId,
          // Unknown observations keep the full reservation accounted.
          observedModelRequests: challenge
            ? challenge.observedModelRequests
            : compare
              ? compare.observedModelRequests
              : review
                ? review.observedModelRequests
                : telemetry
                  ? telemetry.physicalAttempts
                  : null,
          observedSearchRequests: challenge
            ? challenge.observedSearchRequests
            : compare || review
              ? 0
              : (report?.result.discoveryMetrics?.searchesAttempted ?? null),
          now,
        });
      });

    try {
      await finalize(
        state,
        errorCode,
        report !== null || challenge !== null || compare !== null || review !== null,
      );
      log('JOB_FINISHED', {
        investigationId: job.investigationId,
        attempt: job.attemptCount,
        state,
        errorCode,
        reportStored: report !== null || challenge !== null || compare !== null || review !== null,
      });
      return {
        kind: 'FINALIZED',
        state,
        reportStored: report !== null || challenge !== null || compare !== null || review !== null,
      };
    } catch (err) {
      if (err instanceof LeaseLostError) {
        log('JOB_LEASE_LOST', { investigationId: job.investigationId, attempt: job.attemptCount });
        return { kind: 'LEASE_LOST' };
      }
      console.error(
        JSON.stringify({
          level: 'ERROR',
          event: 'JOB_PERSISTENCE_FAILED',
          investigationId: job.investigationId,
          errorClass: err instanceof Error ? err.name : 'UnknownError',
        }),
      );
      if (report === null && challenge === null && compare === null && review === null) throw err;
      // The report could not be stored. Record the failure rather than leave the job running.
      const fallbackState: TerminalJobState = state === 'CANCELLED' ? 'CANCELLED' : 'FAILED';
      try {
        await finalize(fallbackState, 'PERSISTENCE_FAILED', false);
        return { kind: 'FINALIZED', state: fallbackState, reportStored: false };
      } catch (second) {
        if (second instanceof LeaseLostError) return { kind: 'LEASE_LOST' };
        throw second;
      }
    }
  }
}
