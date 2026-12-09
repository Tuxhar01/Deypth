import crypto from 'node:crypto';
import {
  ANALYSIS_VERSIONS,
  ChallengeLimitsSchema,
  ChallengeRequestSchema,
  ChallengeResultSchema,
  DEFAULT_CHALLENGE_LIMITS,
  buildTraceGraph,
  challengeModelRequestReservation,
  type ChallengeLimits,
  type ChallengeResult,
  type EvidenceSource,
  type LensAnalysis,
  type TraceGraph,
} from '@ghostwriter/core';
import {
  canonicalJson,
  createRepositories,
  PgEvidenceRepository,
  PgJobRepository,
  saveChallengeResult,
  type ClaimedJob,
  type IDatabaseClient,
  type IDatabaseSession,
} from '@ghostwriter/db';
import {
  buildLensAnalysis,
  type ChallengeExecutionOutput,
  type ParentCitationInput,
} from '@ghostwriter/pipeline';
import { computeSha256 } from '@ghostwriter/verification';
import type { InvestigationResponse } from './api-types';
import {
  createProductionPipeline,
  type InvestigationAttemptResult,
  type InvestigationExecutionOptions,
} from './investigation-service';
import { loadVerifiedReport } from './report-store';
import type { CompareAttemptResult } from './compare-service';
import type { ReviewAttemptResult } from './review-service';

/**
 * Phase 8 Challenge service: limits, the worker attempt, persistence of the result and its
 * verified retrieval. A Challenge is a child investigation with its own durable job, so it uses the
 * same claim, lease, cancellation, fencing, dispatch ledger and daily allowance as an
 * investigation. The parent report is never modified.
 */

const intEnv = (name: string, fallback: number, min: number, max: number): number => {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v >= min && v <= max ? v : fallback;
};

/** Engineering limits (upper bounds, not targets). Environment overrides are clamped. */
export function readChallengeLimits(): ChallengeLimits {
  return ChallengeLimitsSchema.parse({
    maxQueries: intEnv('CHALLENGE_MAX_QUERIES', DEFAULT_CHALLENGE_LIMITS.maxQueries, 1, 8),
    maxRounds: intEnv('CHALLENGE_MAX_ROUNDS', DEFAULT_CHALLENGE_LIMITS.maxRounds, 1, 3),
    maxCandidateUrls: intEnv(
      'CHALLENGE_MAX_CANDIDATE_URLS',
      DEFAULT_CHALLENGE_LIMITS.maxCandidateUrls,
      1,
      24,
    ),
    maxNewSnapshots: intEnv(
      'CHALLENGE_MAX_NEW_SNAPSHOTS',
      DEFAULT_CHALLENGE_LIMITS.maxNewSnapshots,
      0,
      12,
    ),
    maxComparisons: intEnv(
      'CHALLENGE_MAX_COMPARISONS',
      DEFAULT_CHALLENGE_LIMITS.maxComparisons,
      1,
      12,
    ),
    maxHypothesisRequests: intEnv(
      'CHALLENGE_MAX_HYPOTHESIS_REQUESTS',
      DEFAULT_CHALLENGE_LIMITS.maxHypothesisRequests,
      0,
      1,
    ),
  });
}

export function challengeReservation(limits: ChallengeLimits = readChallengeLimits()): number {
  return challengeModelRequestReservation(limits);
}

export interface ChallengeAttemptResult {
  kind: 'CHALLENGE';
  result: ChallengeResult;
  output: ChallengeExecutionOutput;
  observedModelRequests: number | null;
  observedSearchRequests: number;
}

export type WorkerAttemptResult =
  InvestigationAttemptResult | ChallengeAttemptResult | CompareAttemptResult | ReviewAttemptResult;

function errorAttempt(
  status: number,
  code: string,
  message: string,
  id: string,
): InvestigationAttemptResult {
  return {
    kind: 'ERROR',
    status,
    errorCode: code,
    body: { error: code, message, requestId: `job-${id}` },
  };
}

/** Loads the verified parent report and evidence, then runs the Challenge with the shared budget. */
export async function runChallengeAttempt(
  client: IDatabaseClient,
  job: ClaimedJob,
  ctx: { signal: AbortSignal; deadlineMs: number },
  options?: InvestigationExecutionOptions,
): Promise<WorkerAttemptResult> {
  const jobs = new PgJobRepository(client);
  const link = await jobs.findChallengeLinkForJob(job.investigationId);
  const request = ChallengeRequestSchema.safeParse(link?.request);
  if (!link || !request.success) {
    return errorAttempt(
      500,
      'CHALLENGE_LINK_INVALID',
      'The Challenge record could not be read.',
      job.investigationId,
    );
  }
  const loaded = await loadVerifiedReport(client, link.parentInvestigationId);
  if (loaded.kind !== 'OK') {
    return errorAttempt(
      409,
      'PARENT_REPORT_UNAVAILABLE',
      'The parent report is not available or failed its integrity checks.',
      job.investigationId,
    );
  }
  const parent = loaded.response;
  const claim = parent.claims.find((c) => c.id === link.targetClaimId);
  if (!claim) {
    return errorAttempt(
      422,
      'CHALLENGE_TARGET_NOT_FOUND',
      'The challenged claim is not in the parent report.',
      job.investigationId,
    );
  }

  // Parent evidence, re-verified: only snapshots whose hash still matches are reused.
  const evidence = new PgEvidenceRepository(client);
  const storedSources = await evidence.findSourcesByInvestigationId(link.parentInvestigationId);
  const parentSources: EvidenceSource[] = [];
  const parentSnapshots = new Map<string, string>();
  for (const s of storedSources.slice(0, 40)) {
    const snap = await evidence.findSnapshotBySourceId(s.id);
    if (!snap || !s.snapshotHashSha256) continue;
    if (computeSha256(snap.rawContent).toLowerCase() !== s.snapshotHashSha256.toLowerCase())
      continue;
    parentSources.push(s);
    parentSnapshots.set(s.id, snap.rawContent);
  }
  const parentCitations: ParentCitationInput[] = parent.citations
    .filter((c) => c.claimId === claim.id)
    .map((c) => ({
      id: c.id,
      sourceId: c.sourceId,
      quotation: c.quotation,
      startOffset: c.offsets.startOffset,
      endOffset: c.offsets.endOffset,
      spanHashSha256: c.spanHashSha256,
      ...(c.evidenceSpanId ? { evidenceSpanId: c.evidenceSpanId } : {}),
      ...(c.stance ? { stance: c.stance } : {}),
      verificationStatus: c.verificationStatus,
    }));
  // Only sources actually compared against this claim in the parent investigation count as
  // already compared; discovered-but-omitted sources must remain eligible for snapshot reuse.
  const comparedSourceIds = new Set<string>([
    ...parentCitations.map((c) => c.sourceId),
    ...parent.sources.filter((s) => s.perClaimStatus?.[claim.id] === 'EVALUATED').map((s) => s.id),
  ]);

  const limits = readChallengeLimits();
  const reservation = challengeReservation(limits);
  const { pipeline } = createProductionPipeline(options ?? {}, {
    maxTotalBudget: reservation,
    protectedComparisonBudget: limits.maxComparisons,
    reservedForFraming: 0,
    framingReserveMs: 0,
    reservedFramingWindowSlots: 0,
  });
  const output = await pipeline.runChallenge(
    {
      challengeId: job.investigationId,
      parentInvestigationId: link.parentInvestigationId,
      request: request.data,
      claim: { id: claim.id, claimText: claim.claimText, factualStatus: claim.factualStatus },
      parentSources,
      parentSnapshots,
      parentCitations,
      comparedSourceIds,
      limits,
    },
    { signal: ctx.signal, deadlineMs: ctx.deadlineMs },
  );
  return {
    kind: 'CHALLENGE',
    result: output.result,
    output,
    observedModelRequests: output.providerTelemetry
      ? output.providerTelemetry.physicalAttempts
      : null,
    observedSearchRequests: output.result.resources.searchRequests,
  };
}

export function challengeDigest(result: ChallengeResult): string {
  return crypto.createHash('sha256').update(canonicalJson(result)).digest('hex');
}

/** Writes new sources and snapshots and the result record in the caller's transaction. */
export async function writeChallengeBundle(
  session: IDatabaseSession,
  input: {
    childInvestigationId: string;
    ownerId: string;
    attempt: ChallengeAttemptResult;
    now: Date;
  },
): Promise<void> {
  const repos = createRepositories(session);
  for (const source of input.attempt.output.newSources) {
    await repos.evidence.saveSource(source, input.childInvestigationId);
    const text = input.attempt.output.newSnapshots.get(source.id);
    if (text !== undefined && source.snapshotHashSha256) {
      await repos.evidence.saveSnapshot(source.id, text, source.snapshotHashSha256);
    }
  }
  const result = input.attempt.result;
  await saveChallengeResult(session, {
    childInvestigationId: input.childInvestigationId,
    ownerId: input.ownerId,
    parentInvestigationId: result.parentInvestigationId,
    outcome: result.outcome,
    analysisVersion: ANALYSIS_VERSIONS.CHALLENGE,
    document: result,
    digest: challengeDigest(result),
    now: input.now,
  });
  await session.query(`UPDATE investigations SET status = $2, updated_at = $3 WHERE id = $1;`, [
    input.childInvestigationId,
    result.outcome === 'INCOMPLETE_EXECUTION' ? 'INCOMPLETE' : 'COMPLETED',
    input.now.toISOString(),
  ]);
}

export type LoadedChallenge =
  | { kind: 'OK'; result: ChallengeResult }
  | { kind: 'MISSING' }
  | { kind: 'INTEGRITY_FAILED'; reason: 'DIGEST' | 'SCHEMA' | 'IDENTITY' | 'PASSAGE' };

/**
 * Loads a stored Challenge result for its owner and re-verifies it: digest, schema, identity, and
 * every passage against the preserved snapshot of its source (in the Challenge or its parent):
 * snapshot hash, verbatim slice at the UTF-16 offsets and span hash. A failure is reported, never
 * repaired. Containment shows the passage is in the snapshot, not that it supports anything.
 */
export async function loadVerifiedChallenge(
  client: IDatabaseClient,
  ownerId: string,
  childInvestigationId: string,
): Promise<LoadedChallenge> {
  const jobs = new PgJobRepository(client);
  const record = await jobs.findChallengeResultForOwner(ownerId, childInvestigationId);
  if (!record) return { kind: 'MISSING' };
  const parsed = ChallengeResultSchema.safeParse(record.document);
  if (!parsed.success) return { kind: 'INTEGRITY_FAILED', reason: 'SCHEMA' };
  const result = parsed.data;
  if (challengeDigest(record.document as ChallengeResult) !== record.digest) {
    return { kind: 'INTEGRITY_FAILED', reason: 'DIGEST' };
  }
  if (result.challengeId !== childInvestigationId)
    return { kind: 'INTEGRITY_FAILED', reason: 'IDENTITY' };
  const cache = new Map<string, { raw: string; hash: string } | null>();
  for (const p of result.passages) {
    if (!cache.has(p.sourceId)) {
      const snap = await client.query<{ raw_content: string; snapshot_hash_sha256: string }>(
        `SELECT ss.raw_content, s.snapshot_hash_sha256
         FROM evidence_sources s JOIN source_snapshots ss ON ss.source_id = s.id
         WHERE s.id = $1 AND (s.investigation_id = $2 OR s.investigation_id = $3);`,
        [p.sourceId, childInvestigationId, result.parentInvestigationId],
      );
      const row = snap.rows[0];
      cache.set(
        p.sourceId,
        row ? { raw: row.raw_content, hash: row.snapshot_hash_sha256.toLowerCase() } : null,
      );
    }
    const snapshot = cache.get(p.sourceId);
    const slice = snapshot?.raw.slice(p.startOffset, p.endOffset);
    if (
      !snapshot ||
      computeSha256(snapshot.raw).toLowerCase() !== snapshot.hash ||
      slice !== p.quotation ||
      computeSha256(slice).toLowerCase() !== p.spanHashSha256.toLowerCase()
    ) {
      return { kind: 'INTEGRITY_FAILED', reason: 'PASSAGE' };
    }
  }
  return { kind: 'OK', result };
}

/** Lens for a report: the stored one, or derived on read for reports stored before Phase 8. */
export function lensForReport(report: InvestigationResponse): {
  lens: LensAnalysis;
  source: 'STORED' | 'DERIVED_ON_READ';
} {
  if (report.lens) return { lens: report.lens, source: 'STORED' };
  return {
    lens: buildLensAnalysis({
      statement: report.submittedText,
      claims: report.claims,
      sources: report.sources,
      ...(report.statementFraming ? { statementFraming: report.statementFraming } : {}),
      ...(report.evidenceCoverage ? { evidenceCoverage: report.evidenceCoverage } : {}),
    }),
    source: 'DERIVED_ON_READ',
  };
}

export function traceForReport(
  report: InvestigationResponse,
  lens: LensAnalysis,
  challenges: ChallengeResult[],
): TraceGraph {
  return buildTraceGraph({ ...report, lens }, challenges);
}
