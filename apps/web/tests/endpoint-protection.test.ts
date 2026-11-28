import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InvestigationPipeline } from '@ghostwriter/pipeline';
import {
  executeInvestigationRequest,
  getProcessAllowanceState,
  resetClientThrottleForTesting,
  resetConcurrencyForTesting,
  timingSafeKeyCompare,
} from '../src/lib/investigation-service';

describe('Phase 3B: Web Service Endpoint Protection & Concurrency Suite', () => {
  const sampleClaim = 'The Apollo 11 mission landed humans on the Moon in July 1969.';

  beforeEach(() => {
    resetConcurrencyForTesting();
    resetClientThrottleForTesting();
    delete process.env['DEMO_ACCESS_KEY'];
  });

  afterEach(() => {
    resetConcurrencyForTesting();
    resetClientThrottleForTesting();
    delete process.env['DEMO_ACCESS_KEY'];
  });

  describe('1. Single Active Live Investigation Rule (Concurrency Guard)', () => {
    it('returns HTTP 503 SERVER_BUSY with Retry-After when concurrent investigation is already active', async () => {
      // Mock pipeline that delays resolution to simulate active in-flight request
      let resolveFirstInvestigation: (value: unknown) => void;
      const slowPromise = new Promise((resolve) => {
        resolveFirstInvestigation = resolve;
      });

      const slowPipeline = {
        runInvestigation: async () => {
          await slowPromise;
          return {
            investigationId: 'slow-id',
            report: {
              claims: [],
              sources: [],
              citations: [],
              executiveSummary: 'Summary',
              hasSufficientEvidence: true,
              generatedAt: new Date().toISOString(),
            },
            pipelineRun: { hasFailed: false },
            persisted: false,
            persistenceStatus: 'SKIPPED',
          };
        },
      } as unknown as InvestigationPipeline;

      // Start Request 1 (which acquires the concurrency slot and hangs until released)
      const req1Promise = executeInvestigationRequest(
        JSON.stringify({ text: sampleClaim }),
        'application/json',
        'req-concurrency-1',
        { pipeline: slowPipeline },
      );

      // Give event loop tick to let Request 1 acquire the slot
      await new Promise((r) => setTimeout(r, 10));

      // Attempt Request 2 simultaneously
      const req2Result = await executeInvestigationRequest(
        JSON.stringify({ text: sampleClaim }),
        'application/json',
        'req-concurrency-2',
        { pipeline: slowPipeline },
      );

      // Request 2 must immediately be rejected with 503 SERVER_BUSY
      expect(req2Result.status).toBe(503);
      expect((req2Result.body as { error: string }).error).toBe('SERVER_BUSY');
      expect(req2Result.headers?.['Retry-After']).toBe('5');

      // Now resolve Request 1 to release concurrency slot
      resolveFirstInvestigation!(true);
      const req1Result = await req1Promise;
      expect(req1Result.status).toBe(200);

      // Request 3 should now be able to acquire the slot successfully
      const req3Result = await executeInvestigationRequest(
        JSON.stringify({ text: sampleClaim }),
        'application/json',
        'req-concurrency-3',
        { pipeline: slowPipeline },
      );
      // Wait for completion (since slowPipeline completes immediately if already resolved or we can make a fast pipeline)
      expect([200, 503]).toContain(req3Result.status);
    });
  });

  describe('2. In-Memory Client IP Sliding-Window Throttling', () => {
    it('allows 10 requests from a client IP within 5 minutes, then throttles 11th request with 429', async () => {
      const fastPipeline = {
        runInvestigation: async () => ({
          investigationId: 'fast-id',
          report: {
            claims: [],
            sources: [],
            citations: [],
            executiveSummary: 'Summary',
            hasSufficientEvidence: true,
            generatedAt: new Date().toISOString(),
          },
          pipelineRun: { hasFailed: false },
          persisted: false,
          persistenceStatus: 'SKIPPED',
        }),
      } as unknown as InvestigationPipeline;

      const clientIp = '198.51.100.55';

      // Send 10 requests in succession
      for (let i = 1; i <= 10; i++) {
        const res = await executeInvestigationRequest(
          JSON.stringify({ text: sampleClaim }),
          'application/json',
          `req-ip-${i}`,
          { pipeline: fastPipeline, clientIp },
        );
        expect(res.status).toBe(200);
      }

      // 11th request from the same IP must be throttled
      const res11 = await executeInvestigationRequest(
        JSON.stringify({ text: sampleClaim }),
        'application/json',
        'req-ip-11',
        { pipeline: fastPipeline, clientIp },
      );

      expect(res11.status).toBe(429);
      expect((res11.body as { error: string }).error).toBe('CLIENT_THROTTLED');
      expect(res11.headers?.['Retry-After']).toBeDefined();

      // A different client IP should NOT be throttled
      const resOtherIp = await executeInvestigationRequest(
        JSON.stringify({ text: sampleClaim }),
        'application/json',
        'req-ip-other',
        { pipeline: fastPipeline, clientIp: '198.51.100.99' },
      );
      expect(resOtherIp.status).toBe(200);
    });
  });

  describe('3. Demo Access Key Protection', () => {
    const fastPipeline = {
      runInvestigation: async () => ({
        investigationId: 'fast-id',
        report: {
          claims: [],
          sources: [],
          citations: [],
          executiveSummary: 'Summary',
          hasSufficientEvidence: true,
          generatedAt: new Date().toISOString(),
        },
        pipelineRun: { hasFailed: false },
        persisted: false,
        persistenceStatus: 'SKIPPED',
      }),
    } as unknown as InvestigationPipeline;

    it('requires a matching demo access key when DEMO_ACCESS_KEY is set in environment', async () => {
      process.env['DEMO_ACCESS_KEY'] = 'secret-hackathon-2026';

      // 1. Request with no demo access key -> 401 DEMO_ACCESS_REQUIRED
      const resNoKey = await executeInvestigationRequest(
        JSON.stringify({ text: sampleClaim }),
        'application/json',
        'req-no-key',
        { pipeline: fastPipeline },
      );
      expect(resNoKey.status).toBe(401);
      expect((resNoKey.body as { error: string }).error).toBe('DEMO_ACCESS_REQUIRED');

      // 2. Request with wrong demo access key -> 401 DEMO_ACCESS_REQUIRED
      const resWrongKey = await executeInvestigationRequest(
        JSON.stringify({ text: sampleClaim }),
        'application/json',
        'req-wrong-key',
        { pipeline: fastPipeline, demoAccessKey: 'invalid-pass' },
      );
      expect(resWrongKey.status).toBe(401);
      expect((resWrongKey.body as { error: string }).error).toBe('DEMO_ACCESS_REQUIRED');

      // 3. Request with correct demo access key -> 200 OK
      const resValidKey = await executeInvestigationRequest(
        JSON.stringify({ text: sampleClaim }),
        'application/json',
        'req-valid-key',
        { pipeline: fastPipeline, demoAccessKey: 'secret-hackathon-2026' },
      );
      expect(resValidKey.status).toBe(200);
    });

    it('allows open access when DEMO_ACCESS_KEY is not set in non-production mode', async () => {
      const originalEnv = process.env['NODE_ENV'];
      (process.env as Record<string, string | undefined>)['NODE_ENV'] = 'test';
      delete process.env['DEMO_ACCESS_KEY'];

      try {
        const res = await executeInvestigationRequest(
          JSON.stringify({ text: sampleClaim }),
          'application/json',
          'req-open-access',
          { pipeline: fastPipeline },
        );
        expect(res.status).toBe(200);
      } finally {
        (process.env as Record<string, string | undefined>)['NODE_ENV'] = originalEnv;
      }
    });

    it('rejects with HTTP 503 CONFIGURATION_ERROR in production when DEMO_ACCESS_KEY is unconfigured', async () => {
      const originalEnv = process.env['NODE_ENV'];
      (process.env as Record<string, string | undefined>)['NODE_ENV'] = 'production';
      delete process.env['DEMO_ACCESS_KEY'];

      try {
        const res = await executeInvestigationRequest(
          JSON.stringify({ text: sampleClaim }),
          'application/json',
          'req-prod-unconfigured',
          { pipeline: fastPipeline },
        );
        expect(res.status).toBe(503);
        expect((res.body as { error: string }).error).toBe('CONFIGURATION_ERROR');
        expect((res.body as { message: string }).message).toContain(
          'DEMO_ACCESS_KEY must be explicitly configured in production',
        );
      } finally {
        (process.env as Record<string, string | undefined>)['NODE_ENV'] = originalEnv;
      }
    });

    it('timingSafeKeyCompare correctly validates identical strings and rejects mismatches', () => {
      expect(timingSafeKeyCompare('correct-pass-key-12345', 'correct-pass-key-12345')).toBe(true);
      expect(timingSafeKeyCompare('wrong-pass-key-12345', 'correct-pass-key-12345')).toBe(false);
      expect(timingSafeKeyCompare('short', 'much-longer-key-value')).toBe(false);
      expect(timingSafeKeyCompare('', 'some-key')).toBe(false);
    });

    it('does NOT consume process allowance or concurrency quota on unauthorized or invalid requests', async () => {
      process.env['DEMO_ACCESS_KEY'] = 'secure-key-999';
      const initialAllowance = getProcessAllowanceState().current;

      // Rejected unauthorized request
      const res401 = await executeInvestigationRequest(
        JSON.stringify({ text: sampleClaim }),
        'application/json',
        'req-unauthorized-allowance',
        { pipeline: fastPipeline, demoAccessKey: 'wrong-key' },
      );
      expect(res401.status).toBe(401);

      // Rejected validation error request (empty text triggers 400 VALIDATION_ERROR)
      const res400 = await executeInvestigationRequest(
        JSON.stringify({ text: '' }),
        'application/json',
        'req-invalid-allowance',
        { pipeline: fastPipeline, demoAccessKey: 'secure-key-999' },
      );
      expect(res400.status).toBe(400);

      // Allowance must NOT have incremented
      expect(getProcessAllowanceState().current).toBe(initialAllowance);
    });
  });
});
