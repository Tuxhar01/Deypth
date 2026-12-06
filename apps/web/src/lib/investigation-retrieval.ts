import crypto from 'node:crypto';
import { createRepositories } from '@ghostwriter/db';
import type { InvestigationResponse } from './api-types';
import { getDatabaseClient } from './db-client';
import { getDemoInvestigationById } from './demo-gallery';
import { loadVerifiedReport } from './report-store';

export type InvestigationRetrievalOutcome =
  | { status: 'SUCCESS'; investigation: InvestigationResponse; isPublicDemo: boolean }
  | { status: 'UNAUTHORIZED'; message: string }
  | { status: 'FORBIDDEN'; message: string }
  | { status: 'NOT_FOUND'; message: string }
  /** The record predates stored reports; its report cannot be reconstructed faithfully. */
  | { status: 'NOT_RECONSTRUCTABLE'; message: string }
  /** The stored report failed its integrity checks and is not served. */
  | { status: 'INTEGRITY_FAILED'; message: string };

const notFound = (id: string): InvestigationRetrievalOutcome => ({
  status: 'NOT_FOUND',
  message: `Investigation with ID "${id}" was not found.`,
});

/**
 * Retrieves an investigation by its unique ID with explicit private report authorization.
 * Safe public boundary:
 * - Serves pre-computed demonstration records publicly when ID matches a demo fixture.
 * - Serves anonymous demo-mode (LEGACY_TOKEN) records only with their one-time access token,
 *   compared as SHA-256 hashes in constant time.
 * - Never serves owned (workspace) investigations: those are reachable only through the
 *   owner's session or a share token, and look exactly like missing records here.
 * - Serves the stored report document after its integrity checks, never a reconstruction with
 *   defaulted fields.
 */
export async function getStoredInvestigation(
  id: string,
  authOptions?: { accessToken?: string },
): Promise<InvestigationRetrievalOutcome> {
  // 1. Check demonstration gallery first (public access)
  const demo = getDemoInvestigationById(id);
  if (demo) {
    return { status: 'SUCCESS', investigation: demo, isPublicDemo: true };
  }

  // 2. Check PostgreSQL database client
  const dbClient = getDatabaseClient();
  if (!dbClient) {
    return notFound(id);
  }

  try {
    const repos = createRepositories(dbClient);
    const investigation = await repos.investigations.findInvestigationById(id);
    if (!investigation || investigation.accessMode === 'OWNER' || investigation.ownerId) {
      return notFound(id);
    }

    // 3. Authorization check for anonymous demo-mode investigation.
    // Records without a valid accessTokenHash must never be treated as public.
    const storedTokenHash = investigation.metadata?.['accessTokenHash'];
    if (typeof storedTokenHash !== 'string' || !/^[0-9a-fA-F]{64}$/.test(storedTokenHash.trim())) {
      return {
        status: 'FORBIDDEN',
        message:
          'This investigation record lacks a valid authorization hash and cannot be retrieved.',
      };
    }

    const providedToken = authOptions?.accessToken?.trim();
    if (!providedToken) {
      return {
        status: 'UNAUTHORIZED',
        message: 'An access token is required to view this private investigation.',
      };
    }

    const candidateHash = crypto.createHash('sha256').update(providedToken).digest('hex');
    const expectedBuffer = Buffer.from(storedTokenHash.trim(), 'hex');
    const candidateBuffer = Buffer.from(candidateHash, 'hex');

    const isMatch =
      expectedBuffer.length === candidateBuffer.length &&
      crypto.timingSafeEqual(expectedBuffer, candidateBuffer);

    if (!isMatch) {
      return {
        status: 'FORBIDDEN',
        message: 'Invalid access token for this private investigation.',
      };
    }

    const loaded = await loadVerifiedReport(dbClient, id);
    if (loaded.kind === 'MISSING') {
      return {
        status: 'NOT_RECONSTRUCTABLE',
        message:
          'This investigation was stored before reports were persisted in full and cannot be reconstructed faithfully.',
      };
    }
    if (loaded.kind === 'INTEGRITY_FAILED') {
      console.error(
        JSON.stringify({
          level: 'ERROR',
          event: 'REPORT_INTEGRITY_FAILED',
          investigationId: id,
          reason: loaded.reason,
        }),
      );
      return {
        status: 'INTEGRITY_FAILED',
        message: 'The stored report failed its integrity checks and was not served.',
      };
    }
    return { status: 'SUCCESS', investigation: loaded.response, isPublicDemo: false };
  } catch (err: unknown) {
    // Error class only. Database errors can echo stored values.
    console.error(
      JSON.stringify({
        level: 'ERROR',
        event: 'INVESTIGATION_RETRIEVAL_FAILED',
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      }),
    );
    return notFound(id);
  }
}
