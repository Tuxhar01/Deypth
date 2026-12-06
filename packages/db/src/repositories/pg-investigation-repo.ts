import {
  AtomicClaimSchema,
  ClaimRelationshipSchema,
  DocumentRecordSchema,
  type AtomicClaim,
  type ClaimRelationship,
  type DocumentRecord,
} from '@ghostwriter/core';
import type { IDatabaseSession } from '../client';
import { RecordCollisionError } from './errors';
import type {
  IDocumentClaimRepository,
  IInvestigationRepository,
  InvestigationEntity,
} from './interfaces';

export class PgInvestigationRepository implements IInvestigationRepository {
  private session: IDatabaseSession;

  constructor(session: IDatabaseSession) {
    this.session = session;
  }

  async createInvestigation(
    inv: Omit<InvestigationEntity, 'createdAt' | 'updatedAt'>,
  ): Promise<InvestigationEntity> {
    const res = await this.session.query<InvestigationEntity>(
      `INSERT INTO investigations (id, target_claim_or_event, status, metadata, statement_framing, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET
         target_claim_or_event = EXCLUDED.target_claim_or_event,
         status = EXCLUDED.status,
         metadata = EXCLUDED.metadata,
         statement_framing = EXCLUDED.statement_framing,
         updated_at = NOW()
       RETURNING id, target_claim_or_event as "targetClaimOrEvent", status, metadata, 
                 statement_framing as "statementFraming", owner_id as "ownerId", access_mode as "accessMode",
                 created_at as "createdAt", updated_at as "updatedAt";`,
      [
        inv.id,
        inv.targetClaimOrEvent,
        inv.status,
        JSON.stringify(inv.metadata ?? {}),
        inv.statementFraming ? JSON.stringify(inv.statementFraming) : null,
      ],
    );

    return res.rows[0]!;
  }

  async findInvestigationById(id: string): Promise<InvestigationEntity | null> {
    const res = await this.session.query<InvestigationEntity>(
      `SELECT id, target_claim_or_event as "targetClaimOrEvent", status, metadata, 
              statement_framing as "statementFraming", owner_id as "ownerId", access_mode as "accessMode",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM investigations WHERE id = $1;`,
      [id],
    );

    return res.rows[0] ?? null;
  }

  async updateInvestigationStatus(
    id: string,
    status: InvestigationEntity['status'],
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    if (metadata) {
      const existing = await this.findInvestigationById(id);
      const merged = { ...(existing?.metadata ?? {}), ...metadata };
      await this.session.query(
        `UPDATE investigations 
         SET status = $2, metadata = $3, updated_at = NOW() 
         WHERE id = $1;`,
        [id, status, JSON.stringify(merged)],
      );
    } else {
      await this.session.query(
        `UPDATE investigations SET status = $2, updated_at = NOW() WHERE id = $1;`,
        [id, status],
      );
    }
  }

  async listInvestigations(limit = 20): Promise<InvestigationEntity[]> {
    const res = await this.session.query<InvestigationEntity>(
      `SELECT id, target_claim_or_event as "targetClaimOrEvent", status, metadata, 
              statement_framing as "statementFraming", owner_id as "ownerId", access_mode as "accessMode",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM investigations ORDER BY created_at DESC LIMIT $1;`,
      [limit],
    );

    return res.rows;
  }
}

interface InputDocumentDbRow {
  id: string;
  input_id: string;
  mime_type: string;
  raw_content: string;
  content_hash_sha256: string;
  origin: string;
  ocr_regions: unknown;
  crop_limitation: unknown;
  ingested_at: string;
}

export class PgDocumentClaimRepository implements IDocumentClaimRepository {
  private session: IDatabaseSession;

  constructor(session: IDatabaseSession) {
    this.session = session;
  }

  async saveDocument(doc: DocumentRecord, investigationId: string): Promise<void> {
    const validated = DocumentRecordSchema.parse(doc);

    // Collision check: verify if document with this ID already exists
    const existing = await this.session.query<{
      investigation_id: string;
      raw_content: string;
      content_hash_sha256: string;
    }>(
      'SELECT investigation_id, raw_content, content_hash_sha256 FROM input_documents WHERE id = $1;',
      [validated.id],
    );

    if (existing.rows.length > 0) {
      const row = existing.rows[0]!;
      if (
        row.investigation_id !== investigationId ||
        row.raw_content !== validated.rawContent ||
        row.content_hash_sha256.toLowerCase() !== validated.contentHashSha256.toLowerCase()
      ) {
        throw new RecordCollisionError(
          'input_documents',
          validated.id,
          'Existing document has different investigation, content, or hash.',
        );
      }
    }

    await this.session.query(
      `INSERT INTO input_documents (
         id, investigation_id, input_id, mime_type, raw_content, content_hash_sha256,
         origin, source_type, source_url, ocr_regions, crop_limitation, ingested_at, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
       ON CONFLICT (id) DO UPDATE SET
         mime_type = EXCLUDED.mime_type,
         raw_content = EXCLUDED.raw_content,
         content_hash_sha256 = EXCLUDED.content_hash_sha256,
         origin = EXCLUDED.origin,
         ocr_regions = EXCLUDED.ocr_regions,
         crop_limitation = EXCLUDED.crop_limitation,
         ingested_at = EXCLUDED.ingested_at;`,
      [
        validated.id,
        investigationId,
        validated.inputId,
        validated.mimeType,
        validated.rawContent,
        validated.contentHashSha256,
        validated.origin,
        'USER_INPUT',
        null,
        JSON.stringify(validated.ocrRegions ?? []),
        validated.cropLimitation ? JSON.stringify(validated.cropLimitation) : null,
        new Date(validated.ingestedAt).toISOString(),
      ],
    );
  }

  async findDocumentById(id: string): Promise<DocumentRecord | null> {
    const res = await this.session.query<InputDocumentDbRow>(
      `SELECT id, input_id, mime_type, raw_content, content_hash_sha256, origin,
              ocr_regions, crop_limitation, ingested_at
       FROM input_documents WHERE id = $1;`,
      [id],
    );

    const row = res.rows[0];
    if (!row) return null;

    const ocr =
      typeof row.ocr_regions === 'string' ? JSON.parse(row.ocr_regions) : (row.ocr_regions ?? []);
    const crop =
      typeof row.crop_limitation === 'string'
        ? JSON.parse(row.crop_limitation)
        : (row.crop_limitation ?? undefined);

    return DocumentRecordSchema.parse({
      id: row.id,
      inputId: row.input_id,
      mimeType: row.mime_type,
      rawContent: row.raw_content,
      contentHashSha256: row.content_hash_sha256,
      origin: row.origin,
      ocrRegions: ocr,
      cropLimitation: crop,
      ingestedAt: new Date(row.ingested_at).toISOString(),
    });
  }

  async findDocumentsByInvestigationId(investigationId: string): Promise<DocumentRecord[]> {
    const res = await this.session.query<InputDocumentDbRow>(
      `SELECT id, input_id, mime_type, raw_content, content_hash_sha256, origin,
              ocr_regions, crop_limitation, ingested_at
       FROM input_documents WHERE investigation_id = $1 ORDER BY ingested_at ASC;`,
      [investigationId],
    );

    return res.rows.map((row) => {
      const ocr =
        typeof row.ocr_regions === 'string' ? JSON.parse(row.ocr_regions) : (row.ocr_regions ?? []);
      const crop =
        typeof row.crop_limitation === 'string'
          ? JSON.parse(row.crop_limitation)
          : (row.crop_limitation ?? undefined);

      return DocumentRecordSchema.parse({
        id: row.id,
        inputId: row.input_id,
        mimeType: row.mime_type,
        rawContent: row.raw_content,
        contentHashSha256: row.content_hash_sha256,
        origin: row.origin,
        ocrRegions: ocr,
        cropLimitation: crop,
        ingestedAt: new Date(row.ingested_at).toISOString(),
      });
    });
  }

  async saveClaims(claims: AtomicClaim[], investigationId: string): Promise<void> {
    for (const [position, claim] of claims.entries()) {
      const validated = AtomicClaimSchema.parse(claim);

      // Collision check: verify if claim with this ID already exists
      const existing = await this.session.query<{
        investigation_id: string;
        claim_text: string;
      }>('SELECT investigation_id, claim_text FROM atomic_claims WHERE id = $1;', [validated.id]);

      if (existing.rows.length > 0) {
        const row = existing.rows[0]!;
        if (row.investigation_id !== investigationId || row.claim_text !== validated.claimText) {
          throw new RecordCollisionError(
            'atomic_claims',
            validated.id,
            'Existing claim has different investigation or claim text.',
          );
        }
      }

      await this.session.query(
        `INSERT INTO atomic_claims (
           id, investigation_id, document_id, claim_text,
           span_start_offset, span_end_offset,
           factual_status, framing_status,
           confidence_raw_model_score, confidence_evidence_quality_score,
           confidence_calibrated_band, confidence_calibration_status, confidence_audit_rationale,
           origin, extracted_at, context_notes, uncertainty_reasons, report_position
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
         ON CONFLICT (id) DO UPDATE SET
           claim_text = EXCLUDED.claim_text,
           span_start_offset = EXCLUDED.span_start_offset,
           span_end_offset = EXCLUDED.span_end_offset,
           factual_status = EXCLUDED.factual_status,
           framing_status = EXCLUDED.framing_status,
           confidence_raw_model_score = EXCLUDED.confidence_raw_model_score,
           confidence_evidence_quality_score = EXCLUDED.confidence_evidence_quality_score,
           confidence_calibrated_band = EXCLUDED.confidence_calibrated_band,
           confidence_calibration_status = EXCLUDED.confidence_calibration_status,
           confidence_audit_rationale = EXCLUDED.confidence_audit_rationale,
           origin = EXCLUDED.origin,
           context_notes = EXCLUDED.context_notes,
           uncertainty_reasons = EXCLUDED.uncertainty_reasons,
           report_position = EXCLUDED.report_position;`,
        [
          validated.id,
          investigationId,
          validated.documentId ?? null,
          validated.claimText,
          validated.span?.startOffset ?? null,
          validated.span?.endOffset ?? null,
          validated.factualStatus ?? 'UNVERIFIABLE',
          validated.framingStatus ?? 'UNDETERMINED',
          validated.confidence?.rawModelScore ?? null,
          validated.confidence?.evidenceQualityScore ?? null,
          validated.confidence?.calibratedBand ?? null,
          validated.confidence?.calibrationStatus ?? 'UNCALIBRATED',
          validated.confidence?.auditRationale ?? null,
          validated.origin ?? 'MODEL_GENERATED',
          validated.extractedAt ?? new Date().toISOString(),
          validated.contextNotes ?? null,
          validated.uncertaintyReasons ? JSON.stringify(validated.uncertaintyReasons) : null,
          position,
        ],
      );
    }
  }

  async findClaimsByInvestigationId(investigationId: string): Promise<AtomicClaim[]> {
    const res = await this.session.query<{
      id: string;
      document_id: string | null;
      claim_text: string;
      span_start_offset: number | null;
      span_end_offset: number | null;
      factual_status: string;
      framing_status: string;
      confidence_raw_model_score: string | null;
      confidence_evidence_quality_score: string | null;
      confidence_calibrated_band: string | null;
      confidence_calibration_status: string;
      confidence_audit_rationale: string | null;
      origin: string;
      extracted_at: string;
      context_notes: string | null;
      uncertainty_reasons: unknown;
      report_position: number | null;
    }>(
      `SELECT id, document_id, claim_text, span_start_offset, span_end_offset,
              factual_status, framing_status, confidence_raw_model_score, confidence_evidence_quality_score,
              confidence_calibrated_band, confidence_calibration_status, confidence_audit_rationale,
              origin, extracted_at, context_notes, uncertainty_reasons, report_position
       FROM atomic_claims WHERE investigation_id = $1
       ORDER BY COALESCE(report_position, 2147483647) ASC, extracted_at ASC;`,
      [investigationId],
    );

    return res.rows.map((row) => {
      const claimObj: Record<string, unknown> = {
        id: row.id,
        documentId: row.document_id ?? undefined,
        claimText: row.claim_text,
        factualStatus: row.factual_status,
        framingStatus: row.framing_status,
        origin: row.origin,
        extractedAt: new Date(row.extracted_at).toISOString(),
      };
      if (row.context_notes !== null && row.context_notes !== undefined) {
        claimObj['contextNotes'] = row.context_notes;
      }
      if (row.uncertainty_reasons !== null && row.uncertainty_reasons !== undefined) {
        claimObj['uncertaintyReasons'] =
          typeof row.uncertainty_reasons === 'string'
            ? JSON.parse(row.uncertainty_reasons)
            : row.uncertainty_reasons;
      }

      if (row.span_start_offset !== null && row.span_end_offset !== null) {
        claimObj['span'] = {
          startOffset: row.span_start_offset,
          endOffset: row.span_end_offset,
        };
      }

      if (row.confidence_audit_rationale) {
        claimObj['confidence'] = {
          rawModelScore:
            row.confidence_raw_model_score !== null
              ? Number(row.confidence_raw_model_score)
              : undefined,
          evidenceQualityScore:
            row.confidence_evidence_quality_score !== null
              ? Number(row.confidence_evidence_quality_score)
              : undefined,
          calibratedBand: row.confidence_calibrated_band ?? undefined,
          calibrationStatus: row.confidence_calibration_status,
          auditRationale: row.confidence_audit_rationale,
        };
      }

      return AtomicClaimSchema.parse(claimObj);
    });
  }

  async saveClaimRelationships(
    relationships: ClaimRelationship[],
    investigationId: string,
  ): Promise<void> {
    for (const rel of relationships) {
      const validated = ClaimRelationshipSchema.parse(rel);

      // Collision check
      const existing = await this.session.query<{
        investigation_id: string;
        source_claim_id: string;
        target_claim_id: string;
      }>(
        'SELECT investigation_id, source_claim_id, target_claim_id FROM claim_relationships WHERE id = $1;',
        [validated.id],
      );

      if (existing.rows.length > 0) {
        const row = existing.rows[0]!;
        if (
          row.investigation_id !== investigationId ||
          row.source_claim_id !== validated.sourceClaimId ||
          row.target_claim_id !== validated.targetClaimId
        ) {
          throw new RecordCollisionError(
            'claim_relationships',
            validated.id,
            'Existing relationship has different investigation, source, or target.',
          );
        }
      }

      await this.session.query(
        `INSERT INTO claim_relationships (id, investigation_id, source_claim_id, target_claim_id, relationship_type, rationale, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (source_claim_id, target_claim_id, relationship_type) DO UPDATE SET
           rationale = EXCLUDED.rationale;`,
        [
          validated.id,
          investigationId,
          validated.sourceClaimId,
          validated.targetClaimId,
          validated.type,
          validated.rationale,
        ],
      );
    }
  }

  async findRelationshipsByInvestigationId(investigationId: string): Promise<ClaimRelationship[]> {
    const res = await this.session.query<{
      id: string;
      source_claim_id: string;
      target_claim_id: string;
      relationship_type: string;
      rationale: string;
    }>(
      `SELECT id, source_claim_id, target_claim_id, relationship_type, rationale
       FROM claim_relationships WHERE investigation_id = $1;`,
      [investigationId],
    );

    return res.rows.map((row) =>
      ClaimRelationshipSchema.parse({
        id: row.id,
        sourceClaimId: row.source_claim_id,
        targetClaimId: row.target_claim_id,
        type: row.relationship_type,
        rationale: row.rationale,
      }),
    );
  }
}
