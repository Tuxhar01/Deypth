import {
  CitationRecordSchema,
  ClaimSourceComparisonSchema,
  DeterministicVerificationRecordSchema,
  MissingContextGapSchema,
  type CitationRecord,
  type ClaimSourceComparison,
  type DeterministicVerificationRecord,
  type MissingContextGap,
} from '@ghostwriter/core';
import type { IDatabaseSession } from '../client';
import {
  CitationVerificationMismatchError,
  InvalidVerifiedGapError,
  RecordCollisionError,
} from './errors';
import type { IComparisonGapRepository, IVerificationRepository } from './interfaces';

export class PgVerificationRepository implements IVerificationRepository {
  private session: IDatabaseSession;

  constructor(session: IDatabaseSession) {
    this.session = session;
  }

  async saveVerificationRecords(records: DeterministicVerificationRecord[]): Promise<void> {
    for (const rec of records) {
      const validated = DeterministicVerificationRecordSchema.parse(rec);
      await this.session.query(
        `INSERT INTO deterministic_verification_records (
           id, span_id, source_id, snapshot_hash_sha256, status, match_type,
           calculated_hash_sha256, expected_hash_sha256, verified_at, audit_log, origin
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           match_type = EXCLUDED.match_type,
           calculated_hash_sha256 = EXCLUDED.calculated_hash_sha256,
           audit_log = EXCLUDED.audit_log;`,
        [
          validated.id,
          validated.spanId,
          validated.sourceId ?? null,
          validated.snapshotHashSha256 ?? null,
          validated.status,
          validated.matchType ?? 'NONE',
          validated.calculatedHashSha256 ?? null,
          validated.expectedHashSha256,
          new Date(validated.verifiedAt).toISOString(),
          validated.auditLog,
          validated.origin ?? 'DETERMINISTICALLY_VERIFIED',
        ],
      );
    }
  }

  async findVerificationRecordById(id: string): Promise<DeterministicVerificationRecord | null> {
    const res = await this.session.query<{
      id: string;
      span_id: string;
      source_id: string | null;
      snapshot_hash_sha256: string | null;
      status: string;
      match_type: string;
      calculated_hash_sha256: string | null;
      expected_hash_sha256: string;
      verified_at: string;
      audit_log: string;
      origin: string;
    }>(
      `SELECT id, span_id, source_id, snapshot_hash_sha256, status, match_type,
              calculated_hash_sha256, expected_hash_sha256, verified_at, audit_log, origin
       FROM deterministic_verification_records WHERE id = $1;`,
      [id],
    );

    const row = res.rows[0];
    if (!row) return null;

    return DeterministicVerificationRecordSchema.parse({
      id: row.id,
      spanId: row.span_id,
      sourceId: row.source_id ?? undefined,
      snapshotHashSha256: row.snapshot_hash_sha256 ?? undefined,
      status: row.status,
      matchType: row.match_type,
      calculatedHashSha256: row.calculated_hash_sha256 ?? undefined,
      expectedHashSha256: row.expected_hash_sha256,
      verifiedAt: new Date(row.verified_at).toISOString(),
      auditLog: row.audit_log,
      origin: row.origin,
    });
  }

  async saveCitations(citations: CitationRecord[], investigationId: string): Promise<void> {
    for (const citation of citations) {
      const validated = CitationRecordSchema.parse(citation);

      // 1. Strict verification binding enforcement
      const isVerifiedStatus =
        validated.verificationStatus === 'EXACT_MATCH_VERIFIED' ||
        validated.verificationStatus === 'NORMALIZED_MATCH_VERIFIED';

      if (isVerifiedStatus) {
        if (!validated.verificationRecordId) {
          throw new CitationVerificationMismatchError(
            validated.id,
            'Verified citation must specify a verificationRecordId.',
          );
        }

        const verifRes = await this.session.query<{
          span_id: string;
          source_id: string | null;
          status: string;
        }>(
          'SELECT span_id, source_id, status FROM deterministic_verification_records WHERE id = $1;',
          [validated.verificationRecordId],
        );

        if (verifRes.rows.length === 0) {
          throw new CitationVerificationMismatchError(
            validated.id,
            `Referenced verification record ${validated.verificationRecordId} does not exist.`,
          );
        }

        const verif = verifRes.rows[0]!;
        if (verif.span_id !== validated.evidenceSpanId) {
          throw new CitationVerificationMismatchError(
            validated.id,
            `Verification record belongs to span ${verif.span_id}, not citation span ${validated.evidenceSpanId}.`,
          );
        }

        if (verif.source_id && verif.source_id !== validated.sourceId) {
          throw new CitationVerificationMismatchError(
            validated.id,
            `Verification record belongs to source ${verif.source_id}, not citation source ${validated.sourceId}.`,
          );
        }

        if (verif.status !== validated.verificationStatus) {
          throw new CitationVerificationMismatchError(
            validated.id,
            `Verification record status (${verif.status}) does not match citation status (${validated.verificationStatus}).`,
          );
        }
      }

      // 2. Collision check
      const existing = await this.session.query<{
        investigation_id: string;
        claim_id: string;
        source_id: string;
        evidence_span_id: string;
      }>(
        'SELECT investigation_id, claim_id, source_id, evidence_span_id FROM citations WHERE id = $1;',
        [validated.id],
      );

      if (existing.rows.length > 0) {
        const row = existing.rows[0]!;
        if (
          row.investigation_id !== investigationId ||
          row.claim_id !== validated.claimId ||
          row.source_id !== validated.sourceId ||
          row.evidence_span_id !== validated.evidenceSpanId
        ) {
          throw new RecordCollisionError(
            'citations',
            validated.id,
            'Existing citation has different investigation, claim, source, or span.',
          );
        }
      }

      await this.session.query(
        `INSERT INTO citations (
           id, investigation_id, claim_id, source_id, evidence_span_id,
           verification_record_id, verification_status, origin, created_at,
           stance, is_contextual_source, evidence_class, verdict_role
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), $9, $10, $11, $12)
         ON CONFLICT (id) DO UPDATE SET
           verification_status = EXCLUDED.verification_status,
           verification_record_id = EXCLUDED.verification_record_id,
           stance = EXCLUDED.stance,
           is_contextual_source = EXCLUDED.is_contextual_source,
           evidence_class = EXCLUDED.evidence_class,
           verdict_role = EXCLUDED.verdict_role;`,
        [
          validated.id,
          investigationId,
          validated.claimId,
          validated.sourceId,
          validated.evidenceSpanId,
          validated.verificationRecordId ?? null,
          validated.verificationStatus,
          validated.origin ?? 'MODEL_GENERATED',
          validated.stance ?? null,
          validated.isContextualSource ?? null,
          validated.evidenceClass ?? null,
          validated.verdictRole ?? null,
        ],
      );
    }
  }

  async findCitationsByInvestigationId(investigationId: string): Promise<CitationRecord[]> {
    const res = await this.session.query<{
      id: string;
      claim_id: string;
      source_id: string;
      evidence_span_id: string;
      verification_record_id: string | null;
      verification_status: string;
      origin: string;
      stance: string | null;
      is_contextual_source: boolean | null;
      evidence_class: string | null;
      verdict_role: string | null;
    }>(
      `SELECT id, claim_id, source_id, evidence_span_id, verification_record_id, verification_status, origin,
              stance, is_contextual_source, evidence_class, verdict_role
       FROM citations WHERE investigation_id = $1 ORDER BY created_at ASC, id ASC;`,
      [investigationId],
    );

    return res.rows.map((row) => {
      const citation: Record<string, unknown> = {
        id: row.id,
        claimId: row.claim_id,
        sourceId: row.source_id,
        evidenceSpanId: row.evidence_span_id,
        verificationRecordId: row.verification_record_id ?? undefined,
        verificationStatus: row.verification_status,
        origin: row.origin,
      };
      if (row.stance !== null && row.stance !== undefined) citation['stance'] = row.stance;
      if (row.is_contextual_source !== null && row.is_contextual_source !== undefined) {
        citation['isContextualSource'] = row.is_contextual_source;
      }
      if (row.evidence_class !== null && row.evidence_class !== undefined) {
        citation['evidenceClass'] = row.evidence_class;
      }
      if (row.verdict_role !== null && row.verdict_role !== undefined) {
        citation['verdictRole'] = row.verdict_role;
      }
      return CitationRecordSchema.parse(citation);
    });
  }
}

interface ComparisonDbRow {
  id: string;
  claim_id: string;
  source_id: string;
  divergence_notes: string;
  comparison_status: string;
  is_enforced: boolean;
  enforcement_reason: string | null;
  matched_span_ids: unknown;
  omitted_span_ids: unknown;
  origin: string;
  framing_metadata?: unknown;
}

export class PgComparisonGapRepository implements IComparisonGapRepository {
  private session: IDatabaseSession;

  constructor(session: IDatabaseSession) {
    this.session = session;
  }

  async saveComparisons(
    comparisons: ClaimSourceComparison[],
    investigationId: string,
  ): Promise<void> {
    for (const comp of comparisons) {
      const validated = ClaimSourceComparisonSchema.parse(comp);

      // Collision check
      const existing = await this.session.query<{
        investigation_id: string;
        claim_id: string;
        source_id: string;
      }>(
        'SELECT investigation_id, claim_id, source_id FROM claim_source_comparisons WHERE id = $1;',
        [validated.id],
      );

      if (existing.rows.length > 0) {
        const row = existing.rows[0]!;
        if (
          row.investigation_id !== investigationId ||
          row.claim_id !== validated.claimId ||
          row.source_id !== validated.sourceId
        ) {
          throw new RecordCollisionError(
            'claim_source_comparisons',
            validated.id,
            'Existing comparison has different investigation, claim, or source.',
          );
        }
      }

      await this.session.query(
        `INSERT INTO claim_source_comparisons (
           id, investigation_id, claim_id, source_id, divergence_notes,
           comparison_status, is_enforced, enforcement_reason,
           matched_span_ids, omitted_span_ids, origin, framing_metadata, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
         ON CONFLICT (id) DO UPDATE SET
           divergence_notes = EXCLUDED.divergence_notes,
           comparison_status = EXCLUDED.comparison_status,
           is_enforced = EXCLUDED.is_enforced,
           enforcement_reason = EXCLUDED.enforcement_reason,
           matched_span_ids = EXCLUDED.matched_span_ids,
           omitted_span_ids = EXCLUDED.omitted_span_ids,
           framing_metadata = EXCLUDED.framing_metadata;`,
        [
          validated.id,
          investigationId,
          validated.claimId,
          validated.sourceId,
          validated.divergenceNotes,
          validated.comparisonStatus ?? 'VERIFIED',
          validated.isEnforced ?? false,
          validated.enforcementReason ?? null,
          JSON.stringify(validated.matchedSpans),
          JSON.stringify(validated.omittedOriginalSpans),
          validated.origin ?? 'MODEL_GENERATED',
          validated.framingMetadata ? JSON.stringify(validated.framingMetadata) : null,
        ],
      );
    }
  }

  async findComparisonsByInvestigationId(
    investigationId: string,
  ): Promise<ClaimSourceComparison[]> {
    const res = await this.session.query<ComparisonDbRow>(
      `SELECT id, claim_id, source_id, divergence_notes, comparison_status, is_enforced,
              enforcement_reason, matched_span_ids, omitted_span_ids, origin, framing_metadata
       FROM claim_source_comparisons WHERE investigation_id = $1;`,
      [investigationId],
    );

    return res.rows.map((row) => {
      const matched =
        typeof row.matched_span_ids === 'string'
          ? JSON.parse(row.matched_span_ids)
          : (row.matched_span_ids ?? []);
      const omitted =
        typeof row.omitted_span_ids === 'string'
          ? JSON.parse(row.omitted_span_ids)
          : (row.omitted_span_ids ?? []);
      const framing =
        row.framing_metadata && typeof row.framing_metadata === 'string'
          ? JSON.parse(row.framing_metadata)
          : (row.framing_metadata ?? undefined);

      return ClaimSourceComparisonSchema.parse({
        id: row.id,
        claimId: row.claim_id,
        sourceId: row.source_id,
        divergenceNotes: row.divergence_notes,
        comparisonStatus: row.comparison_status,
        isEnforced: row.is_enforced,
        enforcementReason: row.enforcement_reason ?? undefined,
        matchedSpans: matched,
        omittedOriginalSpans: omitted,
        framingMetadata: framing ?? undefined,
        origin: row.origin,
      });
    });
  }

  async saveContextGaps(gaps: MissingContextGap[], investigationId: string): Promise<void> {
    for (const gap of gaps) {
      const validated = MissingContextGapSchema.parse(gap);

      // 1. Strict verification enforcement when gap is published as verified
      if (validated.isVerified === true) {
        if (!validated.comparisonId) {
          throw new InvalidVerifiedGapError(
            validated.id,
            'A context gap cannot be marked verified without an authorizing comparisonId.',
          );
        }

        const compRes = await this.session.query<{
          claim_id: string;
          comparison_status: string;
        }>(
          'SELECT claim_id, comparison_status FROM claim_source_comparisons WHERE id = $1 AND investigation_id = $2;',
          [validated.comparisonId, investigationId],
        );

        if (compRes.rows.length === 0) {
          throw new InvalidVerifiedGapError(
            validated.id,
            `Referenced comparison ${validated.comparisonId} does not exist in investigation ${investigationId}.`,
          );
        }

        const comp = compRes.rows[0]!;
        if (comp.claim_id !== validated.claimId) {
          throw new InvalidVerifiedGapError(
            validated.id,
            `Referenced comparison belongs to claim ${comp.claim_id}, not gap claim ${validated.claimId}.`,
          );
        }

        if (comp.comparison_status !== 'VERIFIED') {
          throw new InvalidVerifiedGapError(
            validated.id,
            `Referenced comparison is not verified (status: ${comp.comparison_status}).`,
          );
        }

        if (!validated.presentedSpanRef) {
          throw new InvalidVerifiedGapError(
            validated.id,
            'A verified context gap must specify presentedSpanRef.',
          );
        }

        const presVerif = await this.session.query<{ id: string }>(
          "SELECT id FROM deterministic_verification_records WHERE span_id = $1 AND status IN ('EXACT_MATCH_VERIFIED', 'NORMALIZED_MATCH_VERIFIED');",
          [validated.presentedSpanRef],
        );

        if (presVerif.rows.length === 0) {
          throw new InvalidVerifiedGapError(
            validated.id,
            `Presented span ${validated.presentedSpanRef} has no successful deterministic verification record.`,
          );
        }

        const origSpanId = validated.originalEvidenceSpanId ?? validated.omittedEvidenceSpanId;
        if (!origSpanId) {
          throw new InvalidVerifiedGapError(
            validated.id,
            'A verified context gap must specify originalEvidenceSpanId.',
          );
        }

        const origVerif = await this.session.query<{ id: string }>(
          "SELECT id FROM deterministic_verification_records WHERE span_id = $1 AND status IN ('EXACT_MATCH_VERIFIED', 'NORMALIZED_MATCH_VERIFIED');",
          [origSpanId],
        );

        if (origVerif.rows.length === 0) {
          throw new InvalidVerifiedGapError(
            validated.id,
            `Original evidence span ${origSpanId} has no successful deterministic verification record.`,
          );
        }
      }

      // 2. Collision check
      const existing = await this.session.query<{
        investigation_id: string;
        claim_id: string;
      }>('SELECT investigation_id, claim_id FROM missing_context_gaps WHERE id = $1;', [
        validated.id,
      ]);

      if (existing.rows.length > 0) {
        const row = existing.rows[0]!;
        if (row.investigation_id !== investigationId || row.claim_id !== validated.claimId) {
          throw new RecordCollisionError(
            'missing_context_gaps',
            validated.id,
            'Existing context gap has different investigation or claim.',
          );
        }
      }

      await this.session.query(
        `INSERT INTO missing_context_gaps (
           id, investigation_id, claim_id, comparison_id, category,
           gap_description, presented_context, original_source_context,
           presented_span_id, original_evidence_span_id, severity,
           is_verified, enforcement_reason, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
         ON CONFLICT (id) DO UPDATE SET
           category = EXCLUDED.category,
           gap_description = EXCLUDED.gap_description,
           presented_context = EXCLUDED.presented_context,
           original_source_context = EXCLUDED.original_source_context,
           presented_span_id = EXCLUDED.presented_span_id,
           original_evidence_span_id = EXCLUDED.original_evidence_span_id,
           severity = EXCLUDED.severity,
           is_verified = EXCLUDED.is_verified,
           enforcement_reason = EXCLUDED.enforcement_reason;`,
        [
          validated.id,
          investigationId,
          validated.claimId,
          validated.comparisonId ?? null,
          validated.category,
          validated.gapDescription,
          validated.presentedContext,
          validated.originalSourceContext,
          validated.presentedSpanRef ?? null,
          validated.originalEvidenceSpanId ?? validated.omittedEvidenceSpanId ?? null,
          validated.severity,
          validated.isVerified ?? false,
          validated.enforcementReason ?? null,
        ],
      );
    }
  }

  async findContextGapsByInvestigationId(investigationId: string): Promise<MissingContextGap[]> {
    const res = await this.session.query<{
      id: string;
      claim_id: string;
      comparison_id: string | null;
      category: string;
      gap_description: string;
      presented_context: string;
      original_source_context: string;
      presented_span_id: string | null;
      original_evidence_span_id: string | null;
      severity: string;
      is_verified: boolean;
      enforcement_reason: string | null;
    }>(
      `SELECT id, claim_id, comparison_id, category, gap_description, presented_context,
              original_source_context, presented_span_id, original_evidence_span_id,
              severity, is_verified, enforcement_reason
       FROM missing_context_gaps WHERE investigation_id = $1;`,
      [investigationId],
    );

    return res.rows.map((row) =>
      MissingContextGapSchema.parse({
        id: row.id,
        claimId: row.claim_id,
        comparisonId: row.comparison_id ?? undefined,
        category: row.category,
        gapDescription: row.gap_description,
        presentedContext: row.presented_context,
        originalSourceContext: row.original_source_context,
        presentedSpanRef: row.presented_span_id ?? undefined,
        originalEvidenceSpanId: row.original_evidence_span_id ?? undefined,
        severity: row.severity,
        isVerified: row.is_verified,
        enforcementReason: row.enforcement_reason ?? undefined,
      }),
    );
  }
}
