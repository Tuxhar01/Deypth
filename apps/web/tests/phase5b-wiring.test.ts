import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SearchRouter } from '@ghostwriter/providers';
import type { InvestigationExecutionResult } from '@ghostwriter/pipeline';
import {
  getProductionSearchProvider,
  isModelRoutingActive,
  resetSharedProviderLimiterForTesting,
  withProvidersUsed,
} from '../src/lib/investigation-service';

const KEYS = [
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'GEMINI_FALLBACK_MODELS',
  'GROQ_API_KEY',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_API_TOKEN',
  'OPENROUTER_API_KEY',
  'OPENROUTER_MODELS',
  'LLM_ROUTER_ENABLED',
  'SERPER_API_KEY',
  'TAVILY_API_KEY',
  'BRAVE_SEARCH_API_KEY',
  'SEARCH_FAILOVER',
] as const;

describe('Phase 5B service wiring', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    resetSharedProviderLimiterForTesting();
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    resetSharedProviderLimiterForTesting();
  });

  it('keeps the single-provider path when only the incumbent Gemini model is configured', () => {
    process.env['GEMINI_API_KEY'] = 'g';
    expect(isModelRoutingActive()).toBe(false);
  });

  it('turns routing on for an alternative route, which still needs qualification to serve anything', () => {
    process.env['GEMINI_API_KEY'] = 'g';
    process.env['GROQ_API_KEY'] = 'k';
    expect(isModelRoutingActive()).toBe(true);
    resetSharedProviderLimiterForTesting();
    delete process.env['GROQ_API_KEY'];
    process.env['LLM_ROUTER_ENABLED'] = 'true';
    expect(isModelRoutingActive()).toBe(true);
  });

  it('uses search failover only with two or more search providers, and can be switched off', () => {
    process.env['SERPER_API_KEY'] = 's';
    expect(getProductionSearchProvider()).not.toBeInstanceOf(SearchRouter);
    process.env['TAVILY_API_KEY'] = 't';
    resetSharedProviderLimiterForTesting();
    expect(getProductionSearchProvider()).toBeInstanceOf(SearchRouter);
    process.env['SEARCH_FAILOVER'] = 'off';
    expect(getProductionSearchProvider()).not.toBeInstanceOf(SearchRouter);
  });

  it('reports the providers that actually served the investigation', () => {
    const base = { requestedModel: 'gemini:m1', actualModel: 'gemini:m1' };
    const result = {
      telemetry: {
        routing: {
          llm: {
            outcomesByEndpoint: {
              'gemini:m1': { PROVIDER_UNAVAILABLE: 2 },
              'groq:g1': { SUCCESS: 3 },
            },
          },
        },
      },
    } as unknown as InvestigationExecutionResult;
    expect(withProvidersUsed(base, result).providersUsed).toEqual(['groq:g1']);
    expect(withProvidersUsed(base, {} as InvestigationExecutionResult)).toEqual(base);
  });
});
