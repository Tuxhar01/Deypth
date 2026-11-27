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
import { createRepositories, type IDatabaseClient, type IDatabaseSession } from '@ghostwriter/db';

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
}

export interface PersistenceResult {
  persisted: boolean;
  persistenceStatus: 'PERSISTED' | 'TRANSIENT_NON_PERSISTED' | 'PERSISTENCE_FAILED';
  investigationId?: string;
  error?: string;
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
    await dbClient.transaction(async (session: IDatabaseSession) => {
      const repos = createRepositories(session);

      // 1. Investigation root
      await repos.investigations.createInvestigation({
        id: payload.investigationId,
        targetClaimOrEvent: payload.statement.slice(0, 255),
        status: 'COMPLETED',
        metadata: {
          claimsCount: payload.claims.length,
          citationsCount: payload.citations.length,
          ...(payload.metadata ?? {}),
        },
        statementFraming: payload.statementFraming,
      });

      // 2. Input document
      await repos.documentsAndClaims.saveDocument(payload.document, payload.investigationId);

      // 3. Claims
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

      // 8. Citations
      if (payload.citations.length > 0) {
        await repos.verifications.saveCitations(payload.citations, payload.investigationId);
      }

      // 9. Comparisons
      if (payload.comparisons.length > 0) {
        await repos.comparisonsAndGaps.saveComparisons(
          payload.comparisons,
          payload.investigationId,
        );
      }

      // 10. Context gaps
      if (payload.contextGaps.length > 0) {
        await repos.comparisonsAndGaps.saveContextGaps(
          payload.contextGaps,
          payload.investigationId,
        );
      }

      // 11. Pipeline run telemetry
      await repos.pipelineRuns.createRun(payload.pipelineRun);
    });

    return {
      persisted: true,
      persistenceStatus: 'PERSISTED',
      investigationId: payload.investigationId,
    };
  } catch (err: unknown) {
    console.error('Database persistence failed:', err);
    return {
      persisted: false,
      persistenceStatus: 'PERSISTENCE_FAILED',
      investigationId: payload.investigationId,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
