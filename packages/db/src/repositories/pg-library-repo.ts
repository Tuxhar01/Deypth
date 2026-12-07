import crypto from 'node:crypto';
import type { IDatabaseClient } from '../client';

/**
 * Phase 11: the owner's unified workspace library (investigations, comparisons and reviews),
 * dossiers and investigation versions. Every query is owner-scoped in its WHERE clause; a record
 * owned by someone else is indistinguishable from a missing one.
 */

export type LibraryModule = 'INVESTIGATION' | 'COMPARE' | 'REVIEW';

export interface LibraryQuery {
  q?: string;
  module?: LibraryModule;
  state?: string;
  saved?: boolean;
  createdFrom?: Date;
  createdTo?: Date;
  limit: number;
  offset: number;
}

export interface LibraryItem {
  id: string;
  module: LibraryModule;
  state: string;
  title: string | null;
  preview: string;
  resultStatus: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  savedAt: string | null;
  versionOf: string | null;
}

export interface Dossier {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  itemCount: number;
}

const iso = (v: string | Date | null | undefined): string | null =>
  v === null || v === undefined ? null : new Date(v).toISOString();

/** Search terms are matched literally: LIKE wildcards in the query are removed. */
export function likePattern(q: string): string {
  return `%${q
    .toLowerCase()
    .replace(/[%_\\]/g, ' ')
    .trim()
    .slice(0, 200)}%`;
}

interface ItemRow {
  id: string;
  job_kind: string;
  state: string;
  display_title: string | null;
  preview: string | null;
  report_status: string | null;
  compare_status: string | null;
  review_status: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  finished_at: string | Date | null;
  saved_at: string | Date | null;
  version_of: string | null;
}

const ITEM_SELECT = `SELECT i.id, j.job_kind, j.state, i.display_title,
    SUBSTRING(j.input_text FROM 1 FOR 200) AS preview,
    r.report_status, cr.status AS compare_status, rr.status AS review_status,
    j.created_at, j.updated_at, j.finished_at, i.saved_at,
    v.original_investigation_id AS version_of
  FROM investigation_jobs j
  JOIN investigations i ON i.id = j.investigation_id
  LEFT JOIN investigation_reports r ON r.investigation_id = j.investigation_id
  LEFT JOIN comparison_results cr ON cr.comparison_id = j.investigation_id
  LEFT JOIN review_results rr ON rr.review_id = j.investigation_id
  LEFT JOIN investigation_versions v ON v.child_investigation_id = j.investigation_id
  LEFT JOIN comparison_verifications cv ON cv.child_investigation_id = j.investigation_id
  LEFT JOIN review_checks rc ON rc.child_investigation_id = j.investigation_id`;

/** Top-level work only: linked verifications, review checks and Challenges belong to a parent. */
const ITEM_SCOPE = `j.owner_id = $1 AND j.job_kind IN ('INVESTIGATION', 'COMPARE', 'REVIEW')
  AND cv.child_investigation_id IS NULL AND rc.child_investigation_id IS NULL`;

function mapItem(row: ItemRow): LibraryItem {
  const module = row.job_kind as LibraryModule;
  return {
    id: row.id,
    module,
    state: row.state,
    title: row.display_title ?? null,
    preview: row.preview ?? '',
    resultStatus:
      module === 'COMPARE'
        ? row.compare_status
        : module === 'REVIEW'
          ? row.review_status
          : row.report_status,
    createdAt: iso(row.created_at)!,
    updatedAt: iso(row.updated_at)!,
    finishedAt: iso(row.finished_at),
    savedAt: iso(row.saved_at),
    versionOf: row.version_of ?? null,
  };
}

export class PgLibraryRepository {
  constructor(private readonly client: IDatabaseClient) {}

  /** One page of the owner's work, newest first, with `hasMore` for the next page. */
  async list(
    ownerId: string,
    query: LibraryQuery,
  ): Promise<{ items: LibraryItem[]; hasMore: boolean }> {
    const params: unknown[] = [ownerId];
    const where = [ITEM_SCOPE];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (query.q && query.q.trim()) {
      add(
        `LOWER(COALESCE(i.display_title, '') || ' ' || j.input_text) LIKE ?`,
        likePattern(query.q),
      );
    }
    if (query.module) add('j.job_kind = ?', query.module);
    if (query.state) add('j.state = ?', query.state);
    if (query.saved === true) where.push('i.saved_at IS NOT NULL');
    if (query.saved === false) where.push('i.saved_at IS NULL');
    if (query.createdFrom) add('j.created_at >= ?', query.createdFrom.toISOString());
    if (query.createdTo) add('j.created_at <= ?', query.createdTo.toISOString());
    const limit = Math.min(Math.max(query.limit, 1), 50);
    const offset = Math.min(Math.max(query.offset, 0), 10_000);
    params.push(limit + 1, offset);
    const res = await this.client.query<ItemRow>(
      `${ITEM_SELECT} WHERE ${where.join(' AND ')}
       ORDER BY j.created_at DESC, j.investigation_id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length};`,
      params,
    );
    return { items: res.rows.slice(0, limit).map(mapItem), hasMore: res.rows.length > limit };
  }

  async findItem(ownerId: string, id: string): Promise<LibraryItem | null> {
    const res = await this.client.query<ItemRow>(
      `${ITEM_SELECT} WHERE ${ITEM_SCOPE} AND j.investigation_id = $2;`,
      [ownerId, id],
    );
    return res.rows[0] ? mapItem(res.rows[0]) : null;
  }

  /** Sets or clears the display title. Returns false when not owned. */
  async rename(ownerId: string, id: string, title: string | null, now: Date): Promise<boolean> {
    const res = await this.client.query(
      `UPDATE investigations SET display_title = $3, updated_at = $4
       WHERE id = $1 AND owner_id = $2 AND access_mode = 'OWNER';`,
      [id, ownerId, title, now.toISOString()],
    );
    return (res.rowCount ?? 0) > 0;
  }

  // -- Dossiers -------------------------------------------------------------

  async createDossier(ownerId: string, name: string, now: Date): Promise<Dossier> {
    const id = crypto.randomUUID();
    await this.client.query(
      `INSERT INTO dossiers (id, owner_id, name, created_at, updated_at) VALUES ($1, $2, $3, $4, $4);`,
      [id, ownerId, name, now.toISOString()],
    );
    return { id, name, createdAt: now.toISOString(), updatedAt: now.toISOString(), itemCount: 0 };
  }

  async listDossiers(ownerId: string): Promise<Dossier[]> {
    const res = await this.client.query<{
      id: string;
      name: string;
      created_at: string | Date;
      updated_at: string | Date;
    }>(
      `SELECT id, name, created_at, updated_at FROM dossiers WHERE owner_id = $1
       ORDER BY updated_at DESC, id DESC LIMIT 200;`,
      [ownerId],
    );
    const counts = await this.client.query<{ dossier_id: string; n: number | string }>(
      `SELECT dossier_id, COUNT(*) AS n FROM dossier_items WHERE owner_id = $1 GROUP BY dossier_id;`,
      [ownerId],
    );
    const byId = new Map(counts.rows.map((c) => [c.dossier_id, Number(c.n)]));
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: iso(r.created_at)!,
      updatedAt: iso(r.updated_at)!,
      itemCount: byId.get(r.id) ?? 0,
    }));
  }

  async findDossier(ownerId: string, id: string): Promise<Dossier | null> {
    return (await this.listDossiers(ownerId)).find((d) => d.id === id) ?? null;
  }

  async renameDossier(ownerId: string, id: string, name: string, now: Date): Promise<boolean> {
    const res = await this.client.query(
      `UPDATE dossiers SET name = $3, updated_at = $4 WHERE id = $1 AND owner_id = $2;`,
      [id, ownerId, name, now.toISOString()],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** Deletes the dossier and its membership rows only. The reports are untouched. */
  async deleteDossier(ownerId: string, id: string): Promise<boolean> {
    return this.client.transaction(async (s) => {
      await s.query('DELETE FROM dossier_items WHERE dossier_id = $1 AND owner_id = $2;', [
        id,
        ownerId,
      ]);
      const res = await s.query('DELETE FROM dossiers WHERE id = $1 AND owner_id = $2;', [
        id,
        ownerId,
      ]);
      return (res.rowCount ?? 0) > 0;
    });
  }

  /**
   * Adds a saved, top-level report the owner owns. Returns the refusal reason otherwise.
   * Idempotent for an existing member.
   */
  async addItem(
    ownerId: string,
    dossierId: string,
    investigationId: string,
    now: Date,
  ): Promise<'ADDED' | 'DOSSIER_NOT_FOUND' | 'REPORT_NOT_FOUND' | 'NOT_SAVED'> {
    if (!(await this.findDossier(ownerId, dossierId))) return 'DOSSIER_NOT_FOUND';
    const item = await this.findItem(ownerId, investigationId);
    if (!item) return 'REPORT_NOT_FOUND';
    if (!item.savedAt) return 'NOT_SAVED';
    const existing = await this.client.query(
      'SELECT 1 FROM dossier_items WHERE dossier_id = $1 AND investigation_id = $2 AND owner_id = $3;',
      [dossierId, investigationId, ownerId],
    );
    if (!existing.rows[0]) {
      await this.client.query(
        `INSERT INTO dossier_items (dossier_id, investigation_id, owner_id, added_at) VALUES ($1, $2, $3, $4);`,
        [dossierId, investigationId, ownerId, now.toISOString()],
      );
    }
    await this.client.query(
      'UPDATE dossiers SET updated_at = $3 WHERE id = $1 AND owner_id = $2;',
      [dossierId, ownerId, now.toISOString()],
    );
    return 'ADDED';
  }

  async removeItem(ownerId: string, dossierId: string, investigationId: string): Promise<boolean> {
    const res = await this.client.query(
      'DELETE FROM dossier_items WHERE dossier_id = $1 AND investigation_id = $2 AND owner_id = $3;',
      [dossierId, investigationId, ownerId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listDossierItems(ownerId: string, dossierId: string): Promise<LibraryItem[]> {
    const res = await this.client.query<ItemRow>(
      `${ITEM_SELECT}
       JOIN dossier_items d ON d.investigation_id = j.investigation_id AND d.owner_id = j.owner_id
       WHERE ${ITEM_SCOPE} AND d.dossier_id = $2
       ORDER BY d.added_at DESC LIMIT 200;`,
      [ownerId, dossierId],
    );
    return res.rows.map(mapItem);
  }

  // -- Versions -------------------------------------------------------------

  /** The confirmed input of an owned investigation job, for a manual rerun. */
  async findInputText(ownerId: string, id: string): Promise<string | null> {
    const res = await this.client.query<{ input_text: string }>(
      'SELECT input_text FROM investigation_jobs WHERE investigation_id = $1 AND owner_id = $2;',
      [id, ownerId],
    );
    return res.rows[0]?.input_text ?? null;
  }

  /** The original an investigation is a rerun of, when it is one. */
  async findOriginal(ownerId: string, childId: string): Promise<string | null> {
    const res = await this.client.query<{ original_investigation_id: string }>(
      'SELECT original_investigation_id FROM investigation_versions WHERE child_investigation_id = $1 AND owner_id = $2;',
      [childId, ownerId],
    );
    return res.rows[0]?.original_investigation_id ?? null;
  }

  /** Reruns of an owned investigation, oldest first. */
  async listVersions(
    ownerId: string,
    originalId: string,
  ): Promise<Array<{ id: string; createdAt: string; state: string | null }>> {
    const res = await this.client.query<{
      child_investigation_id: string;
      created_at: string | Date;
      state: string | null;
    }>(
      `SELECT v.child_investigation_id, v.created_at, j.state FROM investigation_versions v
       LEFT JOIN investigation_jobs j ON j.investigation_id = v.child_investigation_id
       WHERE v.owner_id = $1 AND v.original_investigation_id = $2
       ORDER BY v.created_at ASC LIMIT 50;`,
      [ownerId, originalId],
    );
    return res.rows.map((r) => ({
      id: r.child_investigation_id,
      createdAt: iso(r.created_at)!,
      state: r.state ?? null,
    }));
  }
}
