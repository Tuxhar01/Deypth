import * as crypto from 'node:crypto';
import type { IDatabaseClient, IDatabaseSession } from '../client';

export interface OwnedInvestigationRef {
  id: string;
  ownerId: string;
  createdAt: string;
  /** Set when the owner saved the investigation; saved investigations never expire. */
  savedAt: string | null;
}

export interface ShareRecord {
  id: string;
  investigationId: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface RetentionPolicy {
  /**
   * Unsaved owned investigations older than this are deleted. Saved investigations are kept
   * until the owner deletes them. Investigations with a queued or running job are never purged.
   */
  unsavedRetentionDays: number;
  /** Anonymous demo-mode (LEGACY_TOKEN) investigations older than this are deleted. */
  legacyRetentionDays: number;
  /** Dispatch ledger rows older than this are deleted (they only feed 24-hour allowances). */
  ledgerRetentionDays: number;
  /** Revoked or expired share rows are kept this long for audit, then deleted. */
  shareRetentionDays: number;
}

export interface PurgeResult {
  unsavedInvestigations: number;
  legacyInvestigations: number;
  ledgerEntries: number;
  shareTokens: number;
  expiredSessions: number;
  expiredVerifications: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_SHARE_LIFETIME_DAYS = 30;

export function hashShareToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Deletes one investigation and everything under it, inside the caller's transaction.
 *
 * Some composite foreign keys in 001 use ON DELETE SET NULL across several columns, which would
 * try to null NOT NULL columns if PostgreSQL reached them through the cascade first. Deleting the
 * referencing rows explicitly, in dependency order, keeps the deletion deterministic.
 */
export async function deleteInvestigationTree(
  session: IDatabaseSession,
  investigationId: string,
): Promise<void> {
  // Phase 8: Challenges of this investigation are deleted with it, so no private child record
  // outlives its parent. Challenges cannot themselves be challenged, so one level suffices.
  const children = await session.query<{ child_investigation_id: string }>(
    'SELECT child_investigation_id FROM investigation_challenges WHERE parent_investigation_id = $1;',
    [investigationId],
  );
  for (const child of children.rows) {
    if (child.child_investigation_id !== investigationId) {
      await deleteInvestigationTree(session, child.child_investigation_id);
    }
  }
  // Phase 9: verification investigations of a comparison are deleted with it (and their own
  // Challenges with them). A verification cannot itself be a comparison, so recursion ends.
  const verifications = await session.query<{ child_investigation_id: string }>(
    'SELECT child_investigation_id FROM comparison_verifications WHERE comparison_id = $1;',
    [investigationId],
  );
  for (const child of verifications.rows) {
    if (child.child_investigation_id !== investigationId) {
      await deleteInvestigationTree(session, child.child_investigation_id);
    }
  }
  await session.query(
    'DELETE FROM comparison_verifications WHERE child_investigation_id = $1 OR comparison_id = $1;',
    [investigationId],
  );
  // Phase 10: check investigations of a review are deleted with it (and their own Challenges).
  // A check cannot itself be a review, so recursion ends.
  const checks = await session.query<{ child_investigation_id: string }>(
    'SELECT child_investigation_id FROM review_checks WHERE review_id = $1;',
    [investigationId],
  );
  for (const child of checks.rows) {
    if (child.child_investigation_id !== investigationId) {
      await deleteInvestigationTree(session, child.child_investigation_id);
    }
  }
  await session.query(
    'DELETE FROM review_checks WHERE child_investigation_id = $1 OR review_id = $1;',
    [investigationId],
  );
  for (const table of [
    'review_recommendation_states',
    'review_selections',
    'review_results',
    'review_drafts',
  ]) {
    await session.query(`DELETE FROM ${table} WHERE review_id = $1;`, [investigationId]);
  }
  await session.query('DELETE FROM comparison_results WHERE comparison_id = $1;', [
    investigationId,
  ]);
  await session.query('DELETE FROM comparison_documents WHERE comparison_id = $1;', [
    investigationId,
  ]);
  await session.query('DELETE FROM challenge_results WHERE investigation_id = $1;', [
    investigationId,
  ]);
  await session.query(
    'DELETE FROM investigation_challenges WHERE child_investigation_id = $1 OR parent_investigation_id = $1;',
    [investigationId],
  );
  await session.query('DELETE FROM citations WHERE investigation_id = $1;', [investigationId]);
  await session.query('DELETE FROM missing_context_gaps WHERE investigation_id = $1;', [
    investigationId,
  ]);
  await session.query('DELETE FROM claim_source_comparisons WHERE investigation_id = $1;', [
    investigationId,
  ]);
  await session.query(
    `DELETE FROM deterministic_verification_records
     WHERE source_id IN (SELECT id FROM evidence_sources WHERE investigation_id = $1);`,
    [investigationId],
  );
  await session.query('DELETE FROM claim_relationships WHERE investigation_id = $1;', [
    investigationId,
  ]);
  await session.query('DELETE FROM investigations WHERE id = $1;', [investigationId]);
}

/**
 * Owner-scoped workspace operations. Every method takes the owner id from the authenticated
 * session and includes it in the WHERE clause; a record owned by someone else is
 * indistinguishable from a missing one.
 */
export class PgWorkspaceRepository {
  constructor(private readonly client: IDatabaseClient) {}

  async findOwnedInvestigation(
    ownerId: string,
    investigationId: string,
  ): Promise<OwnedInvestigationRef | null> {
    const res = await this.client.query<{
      id: string;
      owner_id: string;
      created_at: string;
      saved_at: string | null;
    }>(
      `SELECT id, owner_id, created_at, saved_at FROM investigations
       WHERE id = $1 AND owner_id = $2 AND access_mode = 'OWNER';`,
      [investigationId, ownerId],
    );
    const row = res.rows[0];
    return row
      ? {
          id: row.id,
          ownerId: row.owner_id,
          createdAt: new Date(row.created_at).toISOString(),
          savedAt: row.saved_at ? new Date(row.saved_at).toISOString() : null,
        }
      : null;
  }

  /**
   * Saves (keeps until deletion) or unsaves an owned investigation. Unsaving makes it subject to
   * the unsaved retention period counted from its creation. Returns null when not owned.
   */
  async setSaved(input: {
    ownerId: string;
    investigationId: string;
    saved: boolean;
    now: Date;
  }): Promise<{ savedAt: string | null; createdAt: string } | null> {
    const res = await this.client.query<{ saved_at: string | null; created_at: string }>(
      `UPDATE investigations SET saved_at = $3, updated_at = $4
       WHERE id = $1 AND owner_id = $2 AND access_mode = 'OWNER'
       RETURNING saved_at, created_at;`,
      [
        input.investigationId,
        input.ownerId,
        input.saved ? input.now.toISOString() : null,
        input.now.toISOString(),
      ],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      savedAt: row.saved_at ? new Date(row.saved_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  /** Deletes an owned investigation with all evidence, report, job and shares. */
  async deleteOwnedInvestigation(ownerId: string, investigationId: string): Promise<boolean> {
    return this.client.transaction(async (session) => {
      const owned = await session.query<{ id: string }>(
        `SELECT id FROM investigations WHERE id = $1 AND owner_id = $2 AND access_mode = 'OWNER' FOR UPDATE;`,
        [investigationId, ownerId],
      );
      if (!owned.rows[0]) return false;
      await deleteInvestigationTree(session, investigationId);
      return true;
    });
  }

  /**
   * Deletes a user and all of their data: sessions, linked accounts, investigations with all
   * evidence, jobs, shares and ledger rows. Returns false when the user does not exist.
   */
  async deleteAccount(userId: string): Promise<{ deleted: boolean; investigations: number }> {
    return this.client.transaction(async (session) => {
      const user = await session.query<{ id: string }>(
        'SELECT id FROM auth_users WHERE id = $1 FOR UPDATE;',
        [userId],
      );
      if (!user.rows[0]) return { deleted: false, investigations: 0 };
      const owned = await session.query<{ id: string }>(
        'SELECT id FROM investigations WHERE owner_id = $1;',
        [userId],
      );
      for (const row of owned.rows) await deleteInvestigationTree(session, row.id);
      await session.query('DELETE FROM share_tokens WHERE owner_id = $1;', [userId]);
      await session.query('DELETE FROM provider_dispatch_ledger WHERE owner_id = $1;', [userId]);
      await session.query('DELETE FROM auth_sessions WHERE user_id = $1;', [userId]);
      await session.query('DELETE FROM auth_accounts WHERE user_id = $1;', [userId]);
      await session.query('DELETE FROM auth_users WHERE id = $1;', [userId]);
      return { deleted: true, investigations: owned.rows.length };
    });
  }

  /** Revokes every session of a user (sign out everywhere). */
  async revokeAllSessions(userId: string): Promise<number> {
    const res = await this.client.query('DELETE FROM auth_sessions WHERE user_id = $1;', [userId]);
    return res.rowCount ?? 0;
  }

  /**
   * Creates a share for an owned investigation that has a report. Returns the raw token once;
   * only its SHA-256 is stored.
   */
  async createShare(input: {
    ownerId: string;
    investigationId: string;
    lifetimeDays: number;
    now: Date;
  }): Promise<{ share: ShareRecord; token: string } | null> {
    if (
      !Number.isInteger(input.lifetimeDays) ||
      input.lifetimeDays < 1 ||
      input.lifetimeDays > MAX_SHARE_LIFETIME_DAYS
    ) {
      throw new RangeError(`Share lifetime must be 1 to ${MAX_SHARE_LIFETIME_DAYS} days.`);
    }
    const owned = await this.client.query<{ id: string }>(
      `SELECT i.id FROM investigations i
       JOIN investigation_reports r ON r.investigation_id = i.id
       WHERE i.id = $1 AND i.owner_id = $2 AND i.access_mode = 'OWNER';`,
      [input.investigationId, input.ownerId],
    );
    if (!owned.rows[0]) return null;

    const token = crypto.randomBytes(32).toString('base64url');
    const id = crypto.randomUUID();
    const createdAt = input.now.toISOString();
    const expiresAt = new Date(input.now.getTime() + input.lifetimeDays * DAY_MS).toISOString();
    await this.client.query(
      `INSERT INTO share_tokens (id, investigation_id, owner_id, token_hash, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6);`,
      [id, input.investigationId, input.ownerId, hashShareToken(token), createdAt, expiresAt],
    );
    return {
      token,
      share: { id, investigationId: input.investigationId, createdAt, expiresAt, revokedAt: null },
    };
  }

  async listShares(ownerId: string, investigationId: string): Promise<ShareRecord[]> {
    const res = await this.client.query<{
      id: string;
      investigation_id: string;
      created_at: string;
      expires_at: string;
      revoked_at: string | null;
    }>(
      `SELECT id, investigation_id, created_at, expires_at, revoked_at FROM share_tokens
       WHERE owner_id = $1 AND investigation_id = $2 ORDER BY created_at DESC;`,
      [ownerId, investigationId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      investigationId: r.investigation_id,
      createdAt: new Date(r.created_at).toISOString(),
      expiresAt: new Date(r.expires_at).toISOString(),
      revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    }));
  }

  async revokeShare(input: {
    ownerId: string;
    investigationId: string;
    shareId: string;
    now: Date;
  }): Promise<boolean> {
    const res = await this.client.query<{ id: string }>(
      `UPDATE share_tokens SET revoked_at = COALESCE(revoked_at, $4)
       WHERE id = $1 AND owner_id = $2 AND investigation_id = $3
       RETURNING id;`,
      [input.shareId, input.ownerId, input.investigationId, input.now.toISOString()],
    );
    return res.rows.length > 0;
  }

  /** Resolves a raw share token to its investigation when it is unrevoked and unexpired. */
  async resolveShare(token: string, now: Date): Promise<{ investigationId: string } | null> {
    const res = await this.client.query<{ investigation_id: string }>(
      `SELECT investigation_id FROM share_tokens
       WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > $2;`,
      [hashShareToken(token), now.toISOString()],
    );
    return res.rows[0] ? { investigationId: res.rows[0].investigation_id } : null;
  }

  /** Applies the retention policy. Safe to run repeatedly. */
  async purgeExpired(now: Date, policy: RetentionPolicy): Promise<PurgeResult> {
    const before = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();
    const result: PurgeResult = {
      unsavedInvestigations: 0,
      legacyInvestigations: 0,
      ledgerEntries: 0,
      shareTokens: 0,
      expiredSessions: 0,
      expiredVerifications: 0,
    };

    const privateRows = await this.client.query<{ id: string }>(
      `SELECT i.id FROM investigations i
       LEFT JOIN investigation_jobs j ON j.investigation_id = i.id
       LEFT JOIN investigation_challenges ch ON ch.child_investigation_id = i.id
       LEFT JOIN comparison_verifications cv ON cv.child_investigation_id = i.id
       LEFT JOIN review_checks rc ON rc.child_investigation_id = i.id
       WHERE i.access_mode = 'OWNER' AND i.saved_at IS NULL AND i.created_at < $1
         AND ch.child_investigation_id IS NULL AND cv.child_investigation_id IS NULL
         AND rc.child_investigation_id IS NULL
         AND (j.state IS NULL OR j.state NOT IN ('QUEUED', 'RUNNING'));`,
      [before(policy.unsavedRetentionDays)],
    );
    for (const row of privateRows.rows) {
      // Re-check inside the transaction: the owner may have saved it, or a job may have started.
      const deleted = await this.client.transaction(async (s) => {
        const still = await s.query<{ id: string }>(
          `SELECT id FROM investigations WHERE id = $1 AND saved_at IS NULL FOR UPDATE;`,
          [row.id],
        );
        if (!still.rows[0]) return false;
        const active = await s.query<{ state: string }>(
          `SELECT state FROM investigation_jobs
           WHERE investigation_id = $1 AND state IN ('QUEUED', 'RUNNING') FOR UPDATE;`,
          [row.id],
        );
        if (active.rows[0]) return false;
        // A Challenge still queued or running keeps its parent (Challenges follow the parent).
        const activeChild = await s.query<{ state: string }>(
          `SELECT j.state FROM investigation_challenges c
           JOIN investigation_jobs j ON j.investigation_id = c.child_investigation_id
           WHERE c.parent_investigation_id = $1 AND j.state IN ('QUEUED', 'RUNNING');`,
          [row.id],
        );
        if (activeChild.rows[0]) return false;
        // A verification investigation still queued or running keeps its comparison.
        const activeVerification = await s.query<{ state: string }>(
          `SELECT j.state FROM comparison_verifications v
           JOIN investigation_jobs j ON j.investigation_id = v.child_investigation_id
           WHERE v.comparison_id = $1 AND j.state IN ('QUEUED', 'RUNNING');`,
          [row.id],
        );
        if (activeVerification.rows[0]) return false;
        // A check investigation still queued or running keeps its review.
        const activeCheck = await s.query<{ state: string }>(
          `SELECT j.state FROM review_checks c
           JOIN investigation_jobs j ON j.investigation_id = c.child_investigation_id
           WHERE c.review_id = $1 AND j.state IN ('QUEUED', 'RUNNING');`,
          [row.id],
        );
        if (activeCheck.rows[0]) return false;
        await deleteInvestigationTree(s, row.id);
        return true;
      });
      if (deleted) result.unsavedInvestigations++;
    }
    const legacyRows = await this.client.query<{ id: string }>(
      `SELECT id FROM investigations WHERE access_mode = 'LEGACY_TOKEN' AND created_at < $1;`,
      [before(policy.legacyRetentionDays)],
    );
    for (const row of legacyRows.rows) {
      await this.client.transaction((s) => deleteInvestigationTree(s, row.id));
      result.legacyInvestigations++;
    }

    const ledger = await this.client.query(
      'DELETE FROM provider_dispatch_ledger WHERE intent_at < $1;',
      [before(policy.ledgerRetentionDays)],
    );
    result.ledgerEntries = ledger.rowCount ?? 0;
    const shares = await this.client.query(
      `DELETE FROM share_tokens
       WHERE (revoked_at IS NOT NULL AND revoked_at < $1) OR expires_at < $1;`,
      [before(policy.shareRetentionDays)],
    );
    result.shareTokens = shares.rowCount ?? 0;
    const sessions = await this.client.query('DELETE FROM auth_sessions WHERE expires_at < $1;', [
      now.toISOString(),
    ]);
    result.expiredSessions = sessions.rowCount ?? 0;
    const verifications = await this.client.query(
      'DELETE FROM auth_verifications WHERE expires_at < $1;',
      [now.toISOString()],
    );
    result.expiredVerifications = verifications.rowCount ?? 0;
    return result;
  }
}
