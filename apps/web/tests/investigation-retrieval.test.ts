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
import type { InvestigationResponse } from '../src/lib/api-types';
import {
  executeInvestigationRequest,
  resetConcurrencyForTesting,
} from '../src/lib/investigation-service';
import {
  createFixturePipeline,
  createWorkspaceDb,
  WEBB_STATEMENT,
} from './helpers/phase6-fixtures';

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

    // 3. Valid token on a record without a stored report -> NOT_RECONSTRUCTABLE. The report is
    // never rebuilt from partial rows with defaulted status, notices or coverage.
    const legacyOutcome = await getStoredInvestigation(privateId, {
      accessToken: validToken,
    });
    expect(legacyOutcome.status).toBe('NOT_RECONSTRUCTABLE');
  });

  it('serves a persisted report with the exact live status, notices and coverage', async () => {
    const db = await createWorkspaceDb();
    try {
      resetConcurrencyForTesting();
      const live = await executeInvestigationRequest(
        JSON.stringify({ text: WEBB_STATEMENT }),
        'application/json',
        'retrieval-persist-1',
        { pipeline: createFixturePipeline('partial'), dbClient: db.client },
      );
      const liveBody = live.body as InvestigationResponse;
      expect(liveBody.status).toBe('PARTIAL_FAILURE');
      setDatabaseClientForTesting(db.client);

      const outcome = await getStoredInvestigation(liveBody.investigationId, {
        accessToken: liveBody.accessToken,
      });
      expect(outcome.status).toBe('SUCCESS');
      if (outcome.status !== 'SUCCESS') return;
      expect(outcome.isPublicDemo).toBe(false);
      expect(outcome.investigation.status).toBe('PARTIAL_FAILURE');
      expect(outcome.investigation.technicalNotices).toEqual(liveBody.technicalNotices);
      expect(outcome.investigation.evidenceCoverage).toEqual(liveBody.evidenceCoverage);
      expect(outcome.investigation.sources.map((s) => s.evaluationStatus)).toEqual(
        liveBody.sources.map((s) => s.evaluationStatus),
      );
      expect(outcome.investigation.accessToken).toBeUndefined();
    } finally {
      await db.cleanup();
    }
  });

  it('denies retrieval for legacy or untokenized database records without valid accessTokenHash', async () => {
    const legacyId = '77777777-7777-4777-8777-777777777777';
    const malformedId = '66666666-6666-4666-8666-666666666666';

    const mockClient = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM investigations WHERE id =')) {
          if (params?.[0] === legacyId) {
            return {
              rows: [
                {
                  id: legacyId,
                  targetClaimOrEvent: 'Legacy Database Investigation',
                  status: 'COMPLETED',
                  metadata: {}, // Missing accessTokenHash entirely
                  statementFraming: null,
                  createdAt: new Date('2026-11-20T10:00:00Z').toISOString(),
                  updatedAt: new Date('2026-11-20T10:01:00Z').toISOString(),
                },
              ],
              rowCount: 1,
            };
          }
          if (params?.[0] === malformedId) {
            return {
              rows: [
                {
                  id: malformedId,
                  targetClaimOrEvent: 'Corrupted Token Hash Investigation',
                  status: 'COMPLETED',
                  metadata: { accessTokenHash: 'not-a-valid-sha256-hex-hash' }, // Malformed
                  statementFraming: null,
                  createdAt: new Date('2026-11-20T10:00:00Z').toISOString(),
                  updatedAt: new Date('2026-11-20T10:01:00Z').toISOString(),
                },
              ],
              rowCount: 1,
            };
          }
        }
        return { rows: [], rowCount: 0 };
      }),
      transaction: vi.fn(),
      isConnected: vi.fn().mockResolvedValue(true),
      close: vi.fn(),
    } as unknown as IDatabaseClient;

    setDatabaseClientForTesting(mockClient);

    // 1. Missing hash -> FORBIDDEN even with token
    const legacyOutcome = await getStoredInvestigation(legacyId, { accessToken: 'some-token' });
    expect(legacyOutcome.status).toBe('FORBIDDEN');
    if (legacyOutcome.status === 'FORBIDDEN') {
      expect(legacyOutcome.message).toContain('lacks a valid authorization hash');
    }

    // 2. Malformed hash -> FORBIDDEN even with token
    const malformedOutcome = await getStoredInvestigation(malformedId, {
      accessToken: 'some-token',
    });
    expect(malformedOutcome.status).toBe('FORBIDDEN');
    if (malformedOutcome.status === 'FORBIDDEN') {
      expect(malformedOutcome.message).toContain('lacks a valid authorization hash');
    }
  });
});
