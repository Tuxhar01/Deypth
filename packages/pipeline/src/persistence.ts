import type {
  AtomicClaim,
  CitationRecord,
  ClaimRelationship,
  ClaimSourceComparison,
  DeterministicVerificationRecord,
  DocumentRecord,
  EvidenceSource,
  EvidenceSpan,
  MissingContextGap,
  PipelineRun,
  StatementFramingAssessment,
} from '@ghostwriter/core';
import {
  createRepositories,
  type IDatabaseClient,
  type IDatabaseSession,
  type InvestigationEntity,
} from '@ghostwriter/db';
import type { InvestigationOutcomeStatus } from './status';

export interface PersistencePayload {
  investigationId: string;
  statement: string;
  document: DocumentRecord;
  claims: AtomicClaim[];
  relationships: ClaimRelationship[];
  sources: EvidenceSource[];
  snapshotsBySourceId: Map<string, string>;
  evidenceSpans: EvidenceSpan[];
  verifications: DeterministicVerificationRecord[];
  citations: CitationRecord[];
  comparisons: ClaimSourceComparison[];
  contextGaps: MissingContextGap[];
  pipelineRun: PipelineRun;
  statementFraming?: StatementFramingAssessment;
  metadata?: Record<string, unknown>;
  /**
   * Status derived by deriveInvestigationStatus. Stored exactly; an incomplete or partial run is
   * never recorded as completed. Absent only for callers that predate Phase 6.
   */
  reportStatus?: InvestigationOutcomeStatus;
}

export interface PersistenceResult {
  persisted: boolean;
  persistenceStatus: 'PERSISTED' | 'TRANSIENT_NON_PERSISTED' | 'PERSISTENCE_FAILED';
  investigationId?: string;
  /** Failure category only. Never a database or provider message. */
  error?: string;
}

/**
 * Coarse investigation row status for a derived report status. The exact derived status is kept
 * in metadata.reportStatus and in the report record.
 */
export function investigationRowStatus(
  reportStatus: InvestigationOutcomeStatus | undefined,
): InvestigationEntity['status'] {
  switch (reportStatus) {
    case 'COMPLETED':
    case 'INSUFFICIENT_EVIDENCE':
      return 'COMPLETED';
    case 'EVALUATION_INCOMPLETE':
    case 'PARTIAL_FAILURE':
      return 'INCOMPLETE';
    case 'FAILED':
      return 'FAILED';
    default:
      // Unknown status: do not claim completion.
      return 'INCOMPLETE';
  }
}

/**
 * Writes every evidence-bearing row of one investigation inside the caller's transaction.
 * Durable jobs call this together with the report record and the fenced job completion so the
 * three commit or roll back together.
 */
export async function writeInvestigationRecord(
  session: IDatabaseSession,
  payload: PersistencePayload,
): Promise<void> {
  const repos = createRepositories(session);

  // 1. Investigation root. The upsert never changes owner_id or access_mode.
  await repos.investigations.createInvestigation({
    id: payload.investigationId,
    targetClaimOrEvent: payload.statement.slice(0, 255),
    status: investigationRowStatus(payload.reportStatus),
    metadata: {
      claimsCount: payload.claims.length,
      citationsCount: payload.citations.length,
      ...(payload.reportStatus ? { reportStatus: payload.reportStatus } : {}),
      ...(payload.metadata ?? {}),
    },
    statementFraming: payload.statementFraming,
  });

  // 2. Input document (full submitted text; the root row keeps only a 255-character label)
  await repos.documentsAndClaims.saveDocument(payload.document, payload.investigationId);

  // 3. Claims (with context notes, uncertainty reasons and report order)
  if (payload.claims.length > 0) {
    await repos.documentsAndClaims.saveClaims(payload.claims, payload.investigationId);
  }

  // 4. Claim relationships
  if (payload.relationships.length > 0) {
    await repos.documentsAndClaims.saveClaimRelationships(
      payload.relationships,
      payload.investigationId,
    );
  }

  // 5. Evidence sources & snapshots
  for (const source of payload.sources) {
    await repos.evidence.saveSource(source, payload.investigationId);
    const snapshotText = payload.snapshotsBySourceId.get(source.id);
    if (snapshotText !== undefined) {
      await repos.evidence.saveSnapshot(source.id, snapshotText, source.snapshotHashSha256);
    }
  }

  // 6. Evidence spans
  if (payload.evidenceSpans.length > 0) {
    await repos.evidence.saveEvidenceSpans(payload.evidenceSpans);
  }

  // 7. Deterministic verification records
  if (payload.verifications.length > 0) {
    await repos.verifications.saveVerificationRecords(payload.verifications);
  }

  // 8. Citations (with stance, verdict role, evidence class and contextual flag)
  if (payload.citations.length > 0) {
    await repos.verifications.saveCitations(payload.citations, payload.investigationId);
  }

  // 9. Comparisons
  if (payload.comparisons.length > 0) {
    await repos.comparisonsAndGaps.saveComparisons(payload.comparisons, payload.investigationId);
  }

  // 10. Context gaps
  if (payload.contextGaps.length > 0) {
    await repos.comparisonsAndGaps.saveContextGaps(payload.contextGaps, payload.investigationId);
  }

  // 11. Pipeline run telemetry
  await repos.pipelineRuns.createRun(payload.pipelineRun);
}

export async function persistInvestigation(
  payload: PersistencePayload,
  dbClient?: IDatabaseClient,
): Promise<PersistenceResult> {
  if (!dbClient) {
    return {
      persisted: false,
      persistenceStatus: 'TRANSIENT_NON_PERSISTED',
      investigationId: payload.investigationId,
    };
  }

  try {
    await dbClient.transaction((session) => writeInvestigationRecord(session, payload));
    return {
      persisted: true,
      persistenceStatus: 'PERSISTED',
      investigationId: payload.investigationId,
    };
  } catch (err: unknown) {
    // Error class only. Database errors can echo row values, which include user text.
    const category = err instanceof Error ? err.name : 'UnknownError';
    console.error(
      JSON.stringify({
        level: 'ERROR',
        event: 'INVESTIGATION_PERSISTENCE_FAILED',
        investigationId: payload.investigationId,
        errorClass: category,
      }),
    );
    return {
      persisted: false,
      persistenceStatus: 'PERSISTENCE_FAILED',
      investigationId: payload.investigationId,
      error: category,
    };
  }
}
