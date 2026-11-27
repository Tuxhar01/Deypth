import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as getHealth } from '../src/app/api/health/route';
import { GET as getInvestigationById } from '../src/app/api/investigations/[id]/route';

describe('API Route Handlers: Health & By-ID Retrieval', () => {
  it('GET /api/health returns HTTP 200 with complete system telemetry', async () => {
    const res = await getHealth();
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.status).toBe('healthy');
    expect(data.service).toBe('Deypth Epistemic Verification Engine');
    expect(data.version).toBe('0.1.0');
    expect(data.database).toMatch(/connected|transient/);
    expect(data.concurrency).toHaveProperty('active');
    expect(data.concurrency).toHaveProperty('max');
    expect(data.processAllowance).toHaveProperty('used');
    expect(data.deadlines).toEqual({
      pipelineDeadlineMs: 110000,
      serviceDeadlineMs: 115000,
      routeMaxDurationSeconds: 120,
      clientTimeoutMs: 125000,
    });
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

  it('GET /api/investigations/[id] returns 200 for demonstration gallery report', async () => {
    const demoId = 'd0000001-0000-4000-8000-000000000001';
    const req = new NextRequest(`http://localhost:3000/api/investigations/${demoId}`);
    const res = await getInvestigationById(req, {
      params: Promise.resolve({ id: demoId }),
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.investigationId).toBe(demoId);
    expect(data.isDemoExample).toBe(true);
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
});
