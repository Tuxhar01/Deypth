import { describe, expect, it } from 'vitest';
import { getWebEnv } from '../src/lib/env';

describe('Web App Sanity', () => {
  it('validates web environment configuration', () => {
    const env = getWebEnv();
    expect(env.NODE_ENV).toBeDefined();
    expect(env.NEXT_PUBLIC_APP_URL).toBe('http://localhost:3000');
  });
});
