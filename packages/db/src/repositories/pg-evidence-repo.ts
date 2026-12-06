import {
  EvidenceSourceSchema,
  EvidenceSpanSchema,
  type EvidenceSource,
  type EvidenceSpan,
} from '@ghostwriter/core';
import type { IDatabaseSession } from '../client';
import { RecordCollisionError, SnapshotImmutabilityError } from './errors';
import type { IEvidenceRepository } from './interfaces';

export { SnapshotImmutabilityError, RecordCollisionError };

interface EvidenceSourceDbRow {
  id: string;
  url: string;
  title: string;
  published_at: string | null;
  retrieved_at: string;
  snapshot_hash_sha256: string;
  trust_tier: string;
  origin: string;
  original_publisher: string | null;
  syndication_chain: unknown;
  citing_original_url: string | null;
  is_circular_reporting: boolean;
  corroboration_status: string;
  independence_rationale: string | null;
  domain_verification: string | null;
  has_editorial_process: boolean | null;
  quality_classification_rationale: string | null;
  is_contextual?: boolean | null;
  discovered_for_claim_ids?: unknown;
}

const SOURCE_COLUMNS = `id, url, title, published_at, retrieved_at, snapshot_hash_sha256, trust_tier, origin,
              original_publisher, syndication_chain, citing_original_url, is_circular_reporting,
              corroboration_status, independence_rationale, domain_verification, has_editorial_process,
              quality_classification_rationale, is_contextual, discovered_for_claim_ids`;

export class PgEvidenceRepository implements IEvidenceRepository {
  private session: IDatabaseSession;

  constructor(session: IDatabaseSession) {
    this.session = session;
  }

  async saveSource(source: EvidenceSource, investigationId: string): Promise<void> {
    const validated = EvidenceSourceSchema.parse(source);

    // Collision check: verify if record with this ID already exists
    const existing = await this.session.query<{
      investigation_id: string;
      url: string;
      snapshot_hash_sha256: string;
    }>('SELECT investigation_id, url, snapshot_hash_sha256 FROM evidence_sources WHERE id = $1;', [
      validated.id,
    ]);

    if (existing.rows.length > 0) {
      const row = existing.rows[0]!;
      if (
        row.investigation_id !== investigationId ||
        row.url !== validated.url ||
        row.snapshot_hash_sha256.toLowerCase() !== validated.snapshotHashSha256.toLowerCase()
      ) {
        throw new RecordCollisionError(
          'evidence_sources',
          validated.id,
          'Existing evidence source has a different investigation, URL, or snapshot hash.',
        );
      }
    }

    await this.session.query(
      `INSERT INTO evidence_sources (
         id, investigation_id, url, title, published_at, retrieved_at,
         snapshot_hash_sha256, trust_tier, origin, original_publisher,
         syndication_chain, citing_original_url, is_circular_reporting,
         corroboration_status, independence_rationale, domain_verification,
         has_editorial_process, quality_classification_rationale,
         is_contextual, discovered_for_claim_ids
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       ON CONFLICT (id) DO UPDATE SET
         url = EXCLUDED.url,
         title = EXCLUDED.title,
         trust_tier = EXCLUDED.trust_tier,
         original_publisher = EXCLUDED.original_publisher,
         syndication_chain = EXCLUDED.syndication_chain,
         citing_original_url = EXCLUDED.citing_original_url,
         is_circular_reporting = EXCLUDED.is_circular_reporting,
         corroboration_status = EXCLUDED.corroboration_status,
         independence_rationale = EXCLUDED.independence_rationale,
         domain_verification = EXCLUDED.domain_verification,
         has_editorial_process = EXCLUDED.has_editorial_process,
         quality_classification_rationale = EXCLUDED.quality_classification_rationale,
         is_contextual = EXCLUDED.is_contextual,
         discovered_for_claim_ids = EXCLUDED.discovered_for_claim_ids;`,
      [
        validated.id,
        investigationId,
        validated.url,
        validated.title,
        validated.publishedAt ? new Date(validated.publishedAt).toISOString() : null,
        new Date(validated.retrievedAt).toISOString(),
        validated.snapshotHashSha256,
        validated.trustTier,
        validated.origin ?? 'EXTERNAL_UNTRUSTED',
        validated.lineage?.originalPublisher ?? null,
        JSON.stringify(validated.lineage?.syndicationChain ?? []),
        validated.lineage?.citingOriginalUrl ?? null,
        validated.lineage?.isCircularReporting ?? false,
        validated.lineage?.corroborationStatus ?? 'UNCONFIRMED_INDEPENDENCE',
        validated.lineage?.independenceAnalysisRationale ?? null,
        validated.quality?.domainVerification ?? null,
        validated.quality?.hasEditorialProcess ?? null,
        validated.quality?.classificationRationale ?? null,
        validated.isContextual ?? false,
        JSON.stringify(validated.discoveredForClaimIds ?? []),
      ],
    );
  }

  async findSourceById(id: string): Promise<EvidenceSource | null> {
    const res = await this.session.query<EvidenceSourceDbRow>(
      `SELECT ${SOURCE_COLUMNS}
       FROM evidence_sources WHERE id = $1;`,
      [id],
    );

    const row = res.rows[0];
    if (!row) return null;

    return this.mapSourceRow(row);
  }

  async findSourcesByInvestigationId(investigationId: string): Promise<EvidenceSource[]> {
    const res = await this.session.query<EvidenceSourceDbRow>(
      `SELECT ${SOURCE_COLUMNS}
       FROM evidence_sources WHERE investigation_id = $1 ORDER BY retrieved_at ASC, id ASC;`,
      [investigationId],
    );

    return res.rows.map((row) => this.mapSourceRow(row));
  }

  private mapSourceRow(row: EvidenceSourceDbRow): EvidenceSource {
    const sourceObj: Record<string, unknown> = {
      id: row.id,
      url: row.url,
      title: row.title,
      publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
      retrievedAt: new Date(row.retrieved_at).toISOString(),
      snapshotHashSha256: row.snapshot_hash_sha256,
      trustTier: row.trust_tier,
      origin: row.origin,
      isContextual: row.is_contextual ?? false,
      discoveredForClaimIds:
        typeof row.discovered_for_claim_ids === 'string'
          ? JSON.parse(row.discovered_for_claim_ids)
          : (row.discovered_for_claim_ids ?? []),
    };

    if (row.original_publisher || row.is_circular_reporting || row.independence_rationale) {
      sourceObj['lineage'] = {
        sourceId: row.id,
        originalPublisher: row.original_publisher ?? undefined,
        syndicationChain:
          typeof row.syndication_chain === 'string'
            ? JSON.parse(row.syndication_chain)
            : (row.syndication_chain ?? []),
        citingOriginalUrl: row.citing_original_url ?? undefined,
        isCircularReporting: row.is_circular_reporting ?? false,
        corroborationStatus: row.corroboration_status ?? 'UNCONFIRMED_INDEPENDENCE',
        independenceAnalysisRationale:
          row.independence_rationale ?? 'No independence rationale recorded',
      };
    }

    if (row.domain_verification || row.has_editorial_process !== null) {
      sourceObj['quality'] = {
        sourceId: row.id,
        trustTier: row.trust_tier,
        domainVerification: row.domain_verification ?? 'UNVERIFIED_THIRD_PARTY',
        hasEditorialProcess: row.has_editorial_process ?? false,
        classificationRationale:
          row.quality_classification_rationale ?? 'No classification rationale recorded',
      };
    }

    return EvidenceSourceSchema.parse(sourceObj);
  }

  async saveSnapshot(
    sourceId: string,
    rawContent: string,
    contentHashSha256: string,
  ): Promise<void> {
    // Check if snapshot already exists
    const existing = await this.findSnapshotBySourceId(sourceId);
    if (existing) {
      if (
        existing.contentHashSha256.toLowerCase() !== contentHashSha256.toLowerCase() ||
        existing.rawContent !== rawContent
      ) {
        throw new SnapshotImmutabilityError(sourceId);
      }
      return; // Idempotent no-op when exact same content and hash
    }

    try {
      await this.session.query(
        `INSERT INTO source_snapshots (source_id, raw_content, content_hash_sha256, stored_at)
         VALUES ($1, $2, $3, NOW());`,
        [sourceId, rawContent, contentHashSha256],
      );
    } catch (err: unknown) {
      // Defend against concurrent insert race: recheck if identical snapshot was committed
      const concurrent = await this.findSnapshotBySourceId(sourceId);
      if (concurrent) {
        if (
          concurrent.contentHashSha256.toLowerCase() !== contentHashSha256.toLowerCase() ||
          concurrent.rawContent !== rawContent
        ) {
          throw new SnapshotImmutabilityError(sourceId);
        }
        return;
      }
      throw err;
    }
  }

  async findSnapshotBySourceId(
    sourceId: string,
  ): Promise<{ rawContent: string; contentHashSha256: string } | null> {
    const res = await this.session.query<{
      raw_content: string;
      content_hash_sha256: string;
    }>(`SELECT raw_content, content_hash_sha256 FROM source_snapshots WHERE source_id = $1;`, [
      sourceId,
    ]);

    const row = res.rows[0];
    if (!row) return null;

    return {
      rawContent: row.raw_content,
      contentHashSha256: row.content_hash_sha256,
    };
  }

  async saveEvidenceSpans(spans: EvidenceSpan[]): Promise<void> {
    for (const span of spans) {
      const validated = EvidenceSpanSchema.parse(span);

      // Collision check: verify if span with this ID already exists
      const existing = await this.session.query<{
        source_id: string;
        exact_text: string;
        start_offset: number;
        end_offset: number;
        span_hash_sha256: string;
      }>(
        'SELECT source_id, exact_text, start_offset, end_offset, span_hash_sha256 FROM evidence_spans WHERE id = $1;',
        [validated.id],
      );

      if (existing.rows.length > 0) {
        const row = existing.rows[0]!;
        if (
          row.source_id !== validated.sourceId ||
          row.exact_text !== validated.exactText ||
          row.start_offset !== validated.startOffset ||
          row.end_offset !== validated.endOffset ||
          row.span_hash_sha256.toLowerCase() !== validated.spanHashSha256.toLowerCase()
        ) {
          throw new RecordCollisionError(
            'evidence_spans',
            validated.id,
            'Existing evidence span has different text, offsets, hash, or source.',
          );
        }
      }

      await this.session.query(
        `INSERT INTO evidence_spans (id, source_id, exact_text, start_offset, end_offset, span_hash_sha256, origin, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
         ON CONFLICT (id) DO UPDATE SET
           exact_text = EXCLUDED.exact_text,
           start_offset = EXCLUDED.start_offset,
           end_offset = EXCLUDED.end_offset,
           span_hash_sha256 = EXCLUDED.span_hash_sha256;`,
        [
          validated.id,
          validated.sourceId,
          validated.exactText,
          validated.startOffset,
          validated.endOffset,
          validated.spanHashSha256,
          validated.origin ?? 'EXTERNAL_UNTRUSTED',
        ],
      );
    }
  }

  async findEvidenceSpansBySourceId(sourceId: string): Promise<EvidenceSpan[]> {
    const res = await this.session.query<{
      id: string;
      source_id: string;
      exact_text: string;
      start_offset: number;
      end_offset: number;
      span_hash_sha256: string;
      origin: string;
    }>(
      `SELECT id, source_id, exact_text, start_offset, end_offset, span_hash_sha256, origin
       FROM evidence_spans WHERE source_id = $1 ORDER BY start_offset ASC;`,
      [sourceId],
    );

    return res.rows.map((row) =>
      EvidenceSpanSchema.parse({
        id: row.id,
        sourceId: row.source_id,
        exactText: row.exact_text,
        startOffset: row.start_offset,
        endOffset: row.end_offset,
        spanHashSha256: row.span_hash_sha256,
        origin: row.origin,
      }),
    );
  }

  async findEvidenceSpanById(id: string): Promise<EvidenceSpan | null> {
    const res = await this.session.query<{
      id: string;
      source_id: string;
      exact_text: string;
      start_offset: number;
      end_offset: number;
      span_hash_sha256: string;
      origin: string;
    }>(
      `SELECT id, source_id, exact_text, start_offset, end_offset, span_hash_sha256, origin
       FROM evidence_spans WHERE id = $1;`,
      [id],
    );

    const row = res.rows[0];
    if (!row) return null;

    return EvidenceSpanSchema.parse({
      id: row.id,
      sourceId: row.source_id,
      exactText: row.exact_text,
      startOffset: row.start_offset,
      endOffset: row.end_offset,
      spanHashSha256: row.span_hash_sha256,
      origin: row.origin,
    });
  }
}
