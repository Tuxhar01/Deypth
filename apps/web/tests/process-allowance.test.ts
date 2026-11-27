import { beforeEach, describe, expect, it } from 'vitest';
import type { InvestigationErrorResponse } from '../src/lib/api-types';
import {
  executeInvestigationRequest,
  getProcessAllowanceState,
  resetConcurrencyForTesting,
  resetProcessAllowanceForTesting,
} from '../src/lib/investigation-service';

describe('Global Process Investigation Allowance', () => {
  beforeEach(() => {
    resetConcurrencyForTesting();
    resetProcessAllowanceForTesting();
    delete process.env['MAX_PROCESS_INVESTIGATIONS'];
  });

  it('reports initial process allowance state correctly', () => {
    const state = getProcessAllowanceState();
    expect(state.current).toBe(0);
    expect(state.max).toBe(25);
    expect(state.exhausted).toBe(false);
  });

  it('rejects investigation requests with 429 GLOBAL_ALLOWANCE_EXHAUSTED when quota is exhausted', async () => {
    process.env['MAX_PROCESS_INVESTIGATIONS'] = '2';

    // Simulate investigations consuming the process quota
    const state1 = getProcessAllowanceState();
    expect(state1.exhausted).toBe(false);

    // Now set limit to 0 (exhausted immediately)
    process.env['MAX_PROCESS_INVESTIGATIONS'] = '0';
    const stateExhausted = getProcessAllowanceState();
    expect(stateExhausted.exhausted).toBe(true);

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: 'Valid test statement' }),
      'application/json',
      'test-req-quota',
    );

    expect(res.status).toBe(429);
    expect((res.body as InvestigationErrorResponse).error).toBe('GLOBAL_ALLOWANCE_EXHAUSTED');
    expect(res.headers?.['Retry-After']).toBeUndefined();
  });
});
