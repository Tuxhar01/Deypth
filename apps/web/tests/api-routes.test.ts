import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { IDatabaseClient } from '@ghostwriter/db';
import { setDatabaseClientForTesting } from '../src/lib/db-client';
import { GET as getHealth } from '../src/app/api/health/route';
import { GET as getInvestigationById } from '../src/app/api/investigations/[id]/route';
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

describe('API Route Handlers: Health & By-ID Retrieval', () => {
  afterEach(() => {
    setDatabaseClientForTesting(null);
  });

  it('GET /api/health returns HTTP 200 with minimal public telemetry without leaking internal metrics', async () => {
    const res = await getHealth();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store, no-cache, must-revalidate');

    const data = await res.json();
    expect(data.status).toBe('healthy');
    expect(data.service).toBe('deypth-web');
    expect(data.version).toBe('0.1.0');
    expect(data.database).toMatch(/connected|transient|configured|error/);
    expect(typeof data.uptimeSeconds).toBe('number');

    // Ensure internal capacity, concurrency, and deadlines are NOT leaked
    expect(data).not.toHaveProperty('concurrency');
    expect(data).not.toHaveProperty('processAllowance');
    expect(data).not.toHaveProperty('deadlines');
  });

  it('GET /api/investigations/[id] returns 400 for invalid UUID format', async () => {
    const req = new NextRequest('http://localhost:3000/api/investigations/not-a-uuid');
    const res = await getInvestigationById(req, {
      params: Promise.resolve({ id: 'not-a-uuid' }),
    });

    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe('INVALID_ID');
  });

  it('GET /api/investigations/[id] returns 200 with public cache headers for public demonstration gallery report', async () => {
    const demoId = 'd0000001-0000-4000-8000-000000000001';
    const req = new NextRequest(`http://localhost:3000/api/investigations/${demoId}`);
    const res = await getInvestigationById(req, {
      params: Promise.resolve({ id: demoId }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe(
      'public, max-age=3600, stale-while-revalidate=86400',
    );
    const data = await res.json();
    expect(data.investigationId).toBe(demoId);
    expect(data.isDemoExample).toBe(true);
    expect(data.demoProvenanceType).toBe('MANUAL_OFFLINE_FIXTURE');
    expect(data.claims).toHaveLength(1);
    expect(data.citations).toHaveLength(1);
  });

  it('GET /api/investigations/[id] returns 404 for un-persisted UUID', async () => {
    const missingId = '00000000-0000-4000-8000-000000000000';
    const req = new NextRequest(`http://localhost:3000/api/investigations/${missingId}`);
    const res = await getInvestigationById(req, {
      params: Promise.resolve({ id: missingId }),
    });

    expect(res.status).toBe(404);
    const data = await res.json();
    expect(data.error).toBe('INVESTIGATION_NOT_FOUND');
  });

  it('GET /api/investigations/[id] enforces private report token authentication and cache directives', async () => {
    const privateId = '88888888-8888-4888-8888-888888888888';
    const secretToken = 'alpha-bravo-charlie-delta';
    const secretHash = crypto.createHash('sha256').update(secretToken).digest('hex');

    const mockClient = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM investigations WHERE id =')) {
          if (params?.[0] === privateId) {
            return {
              rows: [
                {
                  id: privateId,
                  targetClaimOrEvent: 'Internal Classified Audit',
                  status: 'COMPLETED',
                  metadata: { accessTokenHash: secretHash },
                  statementFraming: null,
                  createdAt: new Date('2026-11-27T10:00:00Z').toISOString(),
                  updatedAt: new Date('2026-11-27T10:01:00Z').toISOString(),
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

    // 1. Missing token -> 401 UNAUTHORIZED with no-store cache header
    const reqUnauth = new NextRequest(`http://localhost:3000/api/investigations/${privateId}`);
    const resUnauth = await getInvestigationById(reqUnauth, {
      params: Promise.resolve({ id: privateId }),
    });
    expect(resUnauth.status).toBe(401);
    expect(resUnauth.headers.get('Cache-Control')).toBe('no-store, no-cache, must-revalidate');
    const dataUnauth = await resUnauth.json();
    expect(dataUnauth.error).toBe('UNAUTHORIZED');

    // 2. Incorrect token in x-report-access-token -> 403 FORBIDDEN
    const reqForbidden = new NextRequest(`http://localhost:3000/api/investigations/${privateId}`, {
      headers: { 'x-report-access-token': 'wrong-token' },
    });
    const resForbidden = await getInvestigationById(reqForbidden, {
      params: Promise.resolve({ id: privateId }),
    });
    expect(resForbidden.status).toBe(403);
    expect(resForbidden.headers.get('Cache-Control')).toBe('no-store, no-cache, must-revalidate');
    const dataForbidden = await resForbidden.json();
    expect(dataForbidden.error).toBe('FORBIDDEN');

    // 3. Valid token on a record stored before full reports were persisted -> 409, never a
    // reconstruction with defaulted fields (Phase 6 fidelity rule).
    const reqValidHeader = new NextRequest(
      `http://localhost:3000/api/investigations/${privateId}`,
      {
        headers: { 'x-report-access-token': secretToken },
      },
    );
    const resValidHeader = await getInvestigationById(reqValidHeader, {
      params: Promise.resolve({ id: privateId }),
    });
    expect(resValidHeader.status).toBe(409);
    expect(resValidHeader.headers.get('Cache-Control')).toBe('no-store, no-cache, must-revalidate');
    const dataValidHeader = await resValidHeader.json();
    expect(dataValidHeader.error).toBe('REPORT_NOT_RECONSTRUCTABLE');

    // 4. Valid token in Authorization: Bearer is accepted the same way
    const reqValidBearer = new NextRequest(
      `http://localhost:3000/api/investigations/${privateId}`,
      {
        headers: { authorization: `Bearer ${secretToken}` },
      },
    );
    const resValidBearer = await getInvestigationById(reqValidBearer, {
      params: Promise.resolve({ id: privateId }),
    });
    expect(resValidBearer.status).toBe(409);
  });

  it('GET /api/investigations/[id] serves a persisted demo-mode report exactly, with its token only', async () => {
    const db = await createWorkspaceDb();
    try {
      resetConcurrencyForTesting();
      const live = await executeInvestigationRequest(
        JSON.stringify({ text: WEBB_STATEMENT }),
        'application/json',
        'route-persist-1',
        { pipeline: createFixturePipeline('complete'), dbClient: db.client },
      );
      expect(live.status).toBe(200);
      const liveBody = live.body as InvestigationResponse;
      expect(liveBody.persisted).toBe(true);
      expect(liveBody.persistenceStatus).toBe('PERSISTED');
      const token = liveBody.accessToken!;
      setDatabaseClientForTesting(db.client);

      const url = `http://localhost:3000/api/investigations/${liveBody.investigationId}`;
      const params = { params: Promise.resolve({ id: liveBody.investigationId }) };
      const ok = await getInvestigationById(
        new NextRequest(url, { headers: { authorization: `Bearer ${token}` } }),
        params,
      );
      expect(ok.status).toBe(200);
      expect(ok.headers.get('Cache-Control')).toBe('private, no-store, no-cache, must-revalidate');
      const { accessToken: _a, ...expected } = liveBody;
      void _a;
      expect(await ok.json()).toEqual(expected);

      const wrong = await getInvestigationById(
        new NextRequest(url, { headers: { 'x-report-access-token': 'f'.repeat(64) } }),
        { params: Promise.resolve({ id: liveBody.investigationId }) },
      );
      expect(wrong.status).toBe(403);

      // Owned workspace investigations are never reachable through this public endpoint.
      await db.client.query(
        `INSERT INTO investigations (id, target_claim_or_event, status, metadata, owner_id, access_mode)
         VALUES ($1, 'owned', 'COMPLETED', $2, 'alice', 'OWNER');`,
        [
          '12121212-1212-4212-8212-121212121212',
          JSON.stringify({ accessTokenHash: 'a'.repeat(64) }),
        ],
      );
      const owned = await getInvestigationById(
        new NextRequest(
          'http://localhost:3000/api/investigations/12121212-1212-4212-8212-121212121212',
          {
            headers: { authorization: `Bearer ${token}` },
          },
        ),
        { params: Promise.resolve({ id: '12121212-1212-4212-8212-121212121212' }) },
      );
      expect(owned.status).toBe(404);
    } finally {
      await db.cleanup();
    }
  });

  it('GET /api/investigations/[id] returns 403 FORBIDDEN for database records lacking valid token hash', async () => {
    const untokenizedId = '55555555-5555-4555-8555-555555555555';

    const mockClient = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM investigations WHERE id =')) {
          if (params?.[0] === untokenizedId) {
            return {
              rows: [
                {
                  id: untokenizedId,
                  targetClaimOrEvent: 'Untokenized Investigation',
                  status: 'COMPLETED',
                  metadata: {}, // Missing accessTokenHash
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

    const req = new NextRequest(`http://localhost:3000/api/investigations/${untokenizedId}`, {
      headers: { 'x-access-token': 'any-token' },
    });
    const res = await getInvestigationById(req, {
      params: Promise.resolve({ id: untokenizedId }),
    });

    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toBe('FORBIDDEN');
    expect(data.message).toContain('lacks a valid authorization hash');
  });

  it('GET /api/health accurately distinguishes connected, transient, and error states', async () => {
    // 1. Without DATABASE_URL -> transient
    delete process.env['DATABASE_URL'];
    const resTransient = await getHealth();
    const dataTransient = await resTransient.json();
    expect(dataTransient.database).toBe('transient');

    // 2. With DATABASE_URL and connected client -> connected
    process.env['DATABASE_URL'] = 'postgresql://localhost:5432/test';
    const mockClientConnected = {
      query: vi.fn(),
      transaction: vi.fn(),
      isConnected: vi.fn().mockResolvedValue(true),
      close: vi.fn(),
    } as unknown as IDatabaseClient;
    setDatabaseClientForTesting(mockClientConnected);

    const resConnected = await getHealth();
    const dataConnected = await resConnected.json();
    expect(dataConnected.database).toBe('connected');

    // 3. With DATABASE_URL and failing client -> error
    const mockClientError = {
      query: vi.fn(),
      transaction: vi.fn(),
      isConnected: vi.fn().mockResolvedValue(false),
      close: vi.fn(),
    } as unknown as IDatabaseClient;
    setDatabaseClientForTesting(mockClientError);

    const resError = await getHealth();
    const dataError = await resError.json();
    expect(dataError.database).toBe('error');

    delete process.env['DATABASE_URL'];
  });
});
