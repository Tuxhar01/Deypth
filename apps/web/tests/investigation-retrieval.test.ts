import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IDatabaseClient } from '@ghostwriter/db';
import { setDatabaseClientForTesting } from '../src/lib/db-client';
import {
  DEMO_INVESTIGATIONS,
  getDemoInvestigationById,
  listDemoGallerySummaries,
} from '../src/lib/demo-gallery';
import { getStoredInvestigation } from '../src/lib/investigation-retrieval';

describe('Investigation Retrieval & Demo Gallery', () => {
  afterEach(() => {
    setDatabaseClientForTesting(null);
  });

  it('retrieves all 4 curated demonstration reports by UUID', async () => {
    const summaries = listDemoGallerySummaries();
    expect(summaries).toHaveLength(4);

    for (const summary of summaries) {
      const demo = getDemoInvestigationById(summary.id);
      expect(demo).not.toBeNull();
      expect(demo?.investigationId).toBe(summary.id);
      expect(demo?.isDemoExample).toBe(true);
      expect(demo?.schemaVersion).toBe('2.0.0');

      // Test retrieval abstraction
      const outcome = await getStoredInvestigation(summary.id);
      expect(outcome.status).toBe('SUCCESS');
      if (outcome.status === 'SUCCESS') {
        expect(outcome.isPublicDemo).toBe(true);
        expect(outcome.investigation.investigationId).toBe(summary.id);
        expect(outcome.investigation.status).toBeDefined();
      }
    }
  });

  it('contains valid Titanic lifeboat regulatory omission fixture with verified spans', async () => {
    const titanic = DEMO_INVESTIGATIONS['d0000002-0000-4000-8000-000000000002'];
    expect(titanic).toBeDefined();
    expect(titanic?.statementFraming).toBeDefined();
    expect(titanic?.statementFraming?.framingClassification).toBe('MISLEADING_OMISSION');
    expect(titanic?.statementFraming?.isVerified).toBe(true);
    expect(titanic?.statementFraming?.verifiedSpans).toHaveLength(1);
    expect(titanic?.statementFraming?.verifiedSpans[0]?.exactText).toContain('1,178');
  });

  it('contains valid Ptolemaic contradicted claim fixture', async () => {
    const ptolemy = DEMO_INVESTIGATIONS['d0000003-0000-4000-8000-000000000003'];
    expect(ptolemy).toBeDefined();
    expect(ptolemy?.claims[0]?.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(ptolemy?.citations).toHaveLength(1);
    expect(ptolemy?.citations[0]?.quotation).toContain('1,210 Earth radii');
  });

  it('contains valid Voyager 1 insufficient evidence claim fixture', async () => {
    const voyager = DEMO_INVESTIGATIONS['d0000004-0000-4000-8000-000000000004'];
    expect(voyager).toBeDefined();
    expect(voyager?.status).toBe('INSUFFICIENT_EVIDENCE');
    expect(voyager?.claims[0]?.factualStatus).toBe('UNVERIFIABLE');
    expect(voyager?.hasSufficientEvidence).toBe(false);
    expect(voyager?.citations).toHaveLength(0);
  });

  it('returns NOT_FOUND for non-existent UUID in transient mode', async () => {
    const nonExistent = '00000000-0000-4000-8000-000000000099';
    const outcome = await getStoredInvestigation(nonExistent);
    expect(outcome.status).toBe('NOT_FOUND');
    if (outcome.status === 'NOT_FOUND') {
      expect(outcome.message).toContain(nonExistent);
    }
  });

  it('enforces private report authorization: rejects unauthenticated or incorrect tokens and accepts valid tokens', async () => {
    const privateId = '99999999-9999-4999-8999-999999999999';
    const validToken = 'secret-report-token-alpha-beta';
    const expectedHash = crypto.createHash('sha256').update(validToken).digest('hex');

    const mockClient = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM investigations WHERE id =')) {
          if (params?.[0] === privateId) {
            return {
              rows: [
                {
                  id: privateId,
                  targetClaimOrEvent: 'Private Proprietary Claim',
                  status: 'COMPLETED',
                  metadata: { accessTokenHash: expectedHash, model: 'gemini-3.1-flash-lite' },
                  statementFraming: null,
                  createdAt: new Date('2026-11-27T10:00:00Z').toISOString(),
                  updatedAt: new Date('2026-11-27T10:00:30Z').toISOString(),
                },
              ],
              rowCount: 1,
            };
          }
        }
        // Return empty rows for related entities
        return { rows: [], rowCount: 0 };
      }),
      transaction: vi.fn(),
      isConnected: vi.fn().mockResolvedValue(true),
      close: vi.fn(),
    } as unknown as IDatabaseClient;

    setDatabaseClientForTesting(mockClient);

    // 1. Unauthenticated request (no token provided) -> UNAUTHORIZED
    const unauthOutcome = await getStoredInvestigation(privateId);
    expect(unauthOutcome.status).toBe('UNAUTHORIZED');

    // 2. Incorrect token provided -> FORBIDDEN
    const forbiddenOutcome = await getStoredInvestigation(privateId, {
      accessToken: 'incorrect-token-xyz',
    });
    expect(forbiddenOutcome.status).toBe('FORBIDDEN');

    // 3. Valid token provided -> SUCCESS
    const successOutcome = await getStoredInvestigation(privateId, {
      accessToken: validToken,
    });
    expect(successOutcome.status).toBe('SUCCESS');
    if (successOutcome.status === 'SUCCESS') {
      expect(successOutcome.isPublicDemo).toBe(false);
      expect(successOutcome.investigation.investigationId).toBe(privateId);
      expect(successOutcome.investigation.submittedText).toBe('Private Proprietary Claim');
    }
  });
});
