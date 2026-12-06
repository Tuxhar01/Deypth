import {
  PgReportRepository,
  ReportIntegrityError,
  type IDatabaseClient,
  type IDatabaseSession,
  type StoredReportInput,
} from '@ghostwriter/db';
import {
  resolveDeploymentCommit,
  writeInvestigationRecord,
  type InvestigationExecutionResult,
} from '@ghostwriter/pipeline';
import { computeSha256 } from '@ghostwriter/verification';
import { InvestigationResponseSchema, type InvestigationResponse } from './api-types';

/** Storage format of investigation_reports rows written by this build. */
export const REPORT_RECORD_FORMAT_VERSION = 1;

/**
 * Pipeline behavior version recorded with every stored report. Change it whenever pipeline,
 * prompt or policy behavior changes, so stored reports can be told apart by the behavior that
 * produced them. The deployed commit is recorded separately when the platform provides it.
 */
export const PIPELINE_BEHAVIOR_VERSION = 'pipeline-2026.12.06-phase6';

const HEX_COMMIT = /^[0-9a-f]{7,40}$/i;

/**
 * The document that is stored and served on retrieval: the live response without the one-time
 * access token, marked as persisted. Nothing else is changed.
 */
export function toStoredDocument(response: InvestigationResponse): InvestigationResponse {
  const { accessToken: _omit, ...rest } = response;
  void _omit;
  return { ...rest, persisted: true, persistenceStatus: 'PERSISTED' };
}

export function buildReportRecord(
  document: InvestigationResponse,
  result: InvestigationExecutionResult,
): StoredReportInput {
  const commit = resolveDeploymentCommit();
  const telemetry = result.providerTelemetry;
  return {
    investigationId: document.investigationId,
    reportSchemaVersion: document.schemaVersion,
    recordFormatVersion: REPORT_RECORD_FORMAT_VERSION,
    behaviorVersion: PIPELINE_BEHAVIOR_VERSION,
    deploymentCommit: commit && HEX_COMMIT.test(commit) ? commit.toLowerCase() : null,
    reportStatus: document.status,
    hasSufficientEvidence: document.hasSufficientEvidence,
    evidenceComplete: document.evidenceCoverage?.isComplete ?? null,
    technicalNoticeCodes: Array.from(new Set((document.technicalNotices ?? []).map((n) => n.code))),
    budget: telemetry
      ? {
          physicalAttempts: telemetry.physicalAttempts,
          successfulOperations: telemetry.successfulOperations,
          failedOperations: telemetry.failedOperations,
          retryAttempts: telemetry.retryAttempts,
          budgetExclusions: telemetry.budgetExclusions,
          rateLimitHits: telemetry.rateLimitHits,
          timeReservedSkips: telemetry.timeReservedSkips,
          cancelledOperations: telemetry.cancelledOperations,
          searchesAttempted: result.discoveryMetrics?.searchesAttempted ?? null,
          durationMs: document.durationMs,
        }
      : { durationMs: document.durationMs },
    responseDocument: document as unknown as Record<string, unknown>,
  };
}

export class PersistencePayloadMissingError extends Error {
  constructor() {
    super('Pipeline result carries no persistence payload.');
    this.name = 'PersistencePayloadMissingError';
  }
}

/**
 * Writes the evidence rows and the report record in the caller's transaction. The stored status
 * is the response status, so retrieval can never present a different outcome.
 */
export async function writeReportBundle(
  session: IDatabaseSession,
  input: {
    result: InvestigationExecutionResult;
    document: InvestigationResponse;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  const payload = input.result.persistencePayload;
  if (!payload) throw new PersistencePayloadMissingError();
  await writeInvestigationRecord(session, {
    ...payload,
    reportStatus: input.document.status,
    metadata: { ...(payload.metadata ?? {}), ...(input.metadata ?? {}) },
  });
  await new PgReportRepository(session).saveReport(buildReportRecord(input.document, input.result));
}

export type LoadedReport =
  | { kind: 'OK'; response: InvestigationResponse }
  | { kind: 'MISSING' }
  | {
      kind: 'INTEGRITY_FAILED';
      reason: 'DIGEST' | 'SCHEMA' | 'IDENTITY' | 'CITATION' | 'SNAPSHOT';
    };

/**
 * Loads a stored report and checks it before serving it:
 *  1. the canonical digest recorded at write time still matches;
 *  2. the document still satisfies the API schema and names this investigation;
 *  3. every served citation exists in the citations table with the same verification status,
 *     its source snapshot still hashes to the recorded snapshot hash, and the quotation is still
 *     found verbatim at its UTF-16 offsets with the recorded span hash.
 * Any failure is reported, never repaired. A report that fails is not served.
 *
 * These checks show the stored report is the one that was produced and that its quotations are
 * contained in the preserved snapshots. They do not show the quotations support the claims.
 */
export async function loadVerifiedReport(
  client: IDatabaseSession,
  investigationId: string,
): Promise<LoadedReport> {
  let record;
  try {
    record = await new PgReportRepository(client).findReport(investigationId);
  } catch (err) {
    if (err instanceof ReportIntegrityError) return { kind: 'INTEGRITY_FAILED', reason: 'DIGEST' };
    throw err;
  }
  if (!record) return { kind: 'MISSING' };

  const parsed = InvestigationResponseSchema.safeParse(record.responseDocument);
  if (!parsed.success) return { kind: 'INTEGRITY_FAILED', reason: 'SCHEMA' };
  // Serve the stored document itself, not the parsed copy, so schema defaults cannot add fields.
  const response = record.responseDocument as unknown as InvestigationResponse;
  if (response.investigationId !== investigationId) {
    return { kind: 'INTEGRITY_FAILED', reason: 'IDENTITY' };
  }

  if (response.citations.length > 0) {
    const stored = await client.query<{ id: string; verification_status: string }>(
      'SELECT id, verification_status FROM citations WHERE investigation_id = $1;',
      [investigationId],
    );
    const statusById = new Map(stored.rows.map((r) => [r.id, r.verification_status]));

    const snapshotCache = new Map<string, { raw: string; hash: string } | null>();
    for (const citation of response.citations) {
      if (statusById.get(citation.id) !== citation.verificationStatus) {
        return { kind: 'INTEGRITY_FAILED', reason: 'CITATION' };
      }
      if (!snapshotCache.has(citation.sourceId)) {
        const snap = await client.query<{ raw_content: string; snapshot_hash_sha256: string }>(
          `SELECT ss.raw_content, s.snapshot_hash_sha256
           FROM evidence_sources s JOIN source_snapshots ss ON ss.source_id = s.id
           WHERE s.id = $1 AND s.investigation_id = $2;`,
          [citation.sourceId, investigationId],
        );
        const row = snap.rows[0];
        snapshotCache.set(
          citation.sourceId,
          row ? { raw: row.raw_content, hash: row.snapshot_hash_sha256.toLowerCase() } : null,
        );
      }
      const snapshot = snapshotCache.get(citation.sourceId);
      const source = response.sources.find((s) => s.id === citation.sourceId);
      if (
        !snapshot ||
        computeSha256(snapshot.raw).toLowerCase() !== snapshot.hash ||
        (source && source.snapshotHashSha256.toLowerCase() !== snapshot.hash)
      ) {
        return { kind: 'INTEGRITY_FAILED', reason: 'SNAPSHOT' };
      }
      const { startOffset, endOffset } = citation.offsets;
      const slice = snapshot.raw.slice(startOffset, endOffset);
      if (
        slice !== citation.quotation ||
        computeSha256(slice).toLowerCase() !== citation.spanHashSha256.toLowerCase()
      ) {
        return { kind: 'INTEGRITY_FAILED', reason: 'CITATION' };
      }
    }
  }
  return { kind: 'OK', response };
}

/** Persists an anonymous demo-mode report under its one-time access token hash. */
export async function persistLegacyTokenReport(
  client: IDatabaseClient,
  input: {
    result: InvestigationExecutionResult;
    response: InvestigationResponse;
    accessTokenHash: string;
  },
): Promise<boolean> {
  try {
    await client.transaction((session) =>
      writeReportBundle(session, {
        result: input.result,
        document: toStoredDocument(input.response),
        metadata: { accessTokenHash: input.accessTokenHash },
      }),
    );
    return true;
  } catch (err) {
    console.error(
      JSON.stringify({
        level: 'ERROR',
        event: 'INVESTIGATION_PERSISTENCE_FAILED',
        investigationId: input.response.investigationId,
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      }),
    );
    return false;
  }
}
