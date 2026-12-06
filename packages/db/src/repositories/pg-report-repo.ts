import type { IDatabaseSession } from '../client';
import { canonicalDigest } from '../canonical-json';

export type StoredReportStatus =
  'COMPLETED' | 'INSUFFICIENT_EVIDENCE' | 'EVALUATION_INCOMPLETE' | 'PARTIAL_FAILURE' | 'FAILED';

export interface StoredReportInput {
  investigationId: string;
  /** API report contract version (InvestigationResponse.schemaVersion). */
  reportSchemaVersion: string;
  /** Version of this storage format. */
  recordFormatVersion: number;
  /** Pipeline behavior version that produced the report. */
  behaviorVersion: string;
  /** Deployed commit (hexadecimal) when known. */
  deploymentCommit: string | null;
  reportStatus: StoredReportStatus;
  hasSufficientEvidence: boolean;
  evidenceComplete: boolean | null;
  technicalNoticeCodes: string[];
  /** Counts only (requests admitted, reserved, skipped). Never content. */
  budget: Record<string, number | boolean | null> | null;
  /** The API report document exactly as served live, with secrets removed. */
  responseDocument: Record<string, unknown>;
}

export interface StoredReportRecord extends StoredReportInput {
  responseDigest: string;
  createdAt: string;
}

/** Raised when a stored report no longer matches the digest recorded when it was written. */
export class ReportIntegrityError extends Error {
  readonly investigationId: string;
  constructor(investigationId: string) {
    super('Stored report does not match its recorded digest.');
    this.name = 'ReportIntegrityError';
    this.investigationId = investigationId;
  }
}

const HEX_COMMIT = /^[0-9a-f]{7,40}$/i;

interface ReportRow {
  investigation_id: string;
  report_schema_version: string;
  record_format_version: number;
  behavior_version: string;
  deployment_commit: string | null;
  report_status: StoredReportStatus;
  has_sufficient_evidence: boolean;
  evidence_complete: boolean | null;
  technical_notice_codes: unknown;
  budget: unknown;
  response_document: unknown;
  response_digest: string;
  created_at: string | Date;
}

function parseJson(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

/**
 * Immutable report records. A report is written once in the transaction that completes its
 * investigation and is never updated. Reads verify the canonical digest and fail closed.
 */
export class PgReportRepository {
  constructor(private readonly session: IDatabaseSession) {}

  async saveReport(input: StoredReportInput): Promise<StoredReportRecord> {
    if (input.deploymentCommit !== null && !HEX_COMMIT.test(input.deploymentCommit)) {
      throw new Error('deploymentCommit must be hexadecimal.');
    }
    const digest = canonicalDigest(input.responseDocument);
    const res = await this.session.query<ReportRow>(
      `INSERT INTO investigation_reports (
         investigation_id, report_schema_version, record_format_version, behavior_version,
         deployment_commit, report_status, has_sufficient_evidence, evidence_complete,
         technical_notice_codes, budget, response_document, response_digest, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
       RETURNING created_at;`,
      [
        input.investigationId,
        input.reportSchemaVersion,
        input.recordFormatVersion,
        input.behaviorVersion,
        input.deploymentCommit,
        input.reportStatus,
        input.hasSufficientEvidence,
        input.evidenceComplete,
        JSON.stringify(input.technicalNoticeCodes),
        input.budget ? JSON.stringify(input.budget) : null,
        JSON.stringify(input.responseDocument),
        digest,
      ],
    );
    const createdAt = res.rows[0]?.created_at;
    return {
      ...input,
      responseDigest: digest,
      createdAt: new Date(createdAt ?? Date.now()).toISOString(),
    };
  }

  /**
   * Loads a report and re-checks its digest. Returns null when no report exists. Throws
   * ReportIntegrityError when the stored document differs from what was written.
   */
  async findReport(investigationId: string): Promise<StoredReportRecord | null> {
    const res = await this.session.query<ReportRow>(
      `SELECT investigation_id, report_schema_version, record_format_version, behavior_version,
              deployment_commit, report_status, has_sufficient_evidence, evidence_complete,
              technical_notice_codes, budget, response_document, response_digest, created_at
       FROM investigation_reports WHERE investigation_id = $1;`,
      [investigationId],
    );
    const row = res.rows[0];
    if (!row) return null;

    const responseDocument = parseJson(row.response_document) as Record<string, unknown>;
    if (canonicalDigest(responseDocument) !== row.response_digest) {
      throw new ReportIntegrityError(investigationId);
    }
    return {
      investigationId: row.investigation_id,
      reportSchemaVersion: row.report_schema_version,
      recordFormatVersion: Number(row.record_format_version),
      behaviorVersion: row.behavior_version,
      deploymentCommit: row.deployment_commit,
      reportStatus: row.report_status,
      hasSufficientEvidence: row.has_sufficient_evidence,
      evidenceComplete: row.evidence_complete,
      technicalNoticeCodes: (parseJson(row.technical_notice_codes) as string[]) ?? [],
      budget: (parseJson(row.budget) as StoredReportInput['budget']) ?? null,
      responseDocument,
      responseDigest: row.response_digest,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }
}
