import { describe, expect, it } from 'vitest';
import {
  PREFLIGHT_MAX_TOTAL,
  PreflightBudget,
  presenceReport,
  providerOfUrl,
  runPreflight,
} from '../scripts/lib/preflight';

const ENV = {
  GEMINI_API_KEY: 'SENTINEL-GEMINI-KEY',
  CLOUDFLARE_ACCOUNT_ID: 'acct123',
  CLOUDFLARE_API_TOKEN: 'SENTINEL-CF-TOKEN',
  GROQ_API_KEY: 'SENTINEL-GROQ-KEY',
  OPENROUTER_API_KEY: 'SENTINEL-OR-KEY',
  TAVILY_API_KEY: 'SENTINEL-TAVILY-KEY',
  SERPER_API_KEY: 'SENTINEL-SERPER-KEY',
};

const REPLY = '{"ok":true,"echo":"deypth-preflight"}';

interface Seen {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** Fake network: records every request and answers by provider. Nothing leaves the process. */
function fakeFetch(
  overrides: Partial<
    Record<string, { status: number; body?: unknown; headers?: Record<string, string> }>
  > = {},
) {
  const seen: Seen[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : '',
    });
    const provider = providerOfUrl(url);
    const o = overrides[provider];
    if (o) {
      return new Response(JSON.stringify(o.body ?? { error: 'BODY-ECHO-SHOULD-NOT-LEAK' }), {
        status: o.status,
        headers: o.headers,
      });
    }
    let body: unknown;
    if (provider === 'gemini') {
      body = {
        candidates: [{ content: { parts: [{ text: REPLY }] } }],
        usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 10, totalTokenCount: 40 },
      };
    } else if (provider === 'tavily') {
      body = {
        results: [
          { title: 'Paris', url: 'https://example.org/paris', content: 'Paris is the capital.' },
        ],
      };
    } else if (provider === 'serper') {
      body = {
        organic: [
          { title: 'Paris', link: 'https://example.org/paris', snippet: 'Paris is the capital.' },
        ],
      };
    } else {
      body = {
        model: 'm',
        choices: [{ message: { content: REPLY } }],
        usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 },
      };
    }
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return { fn, seen };
}

describe('Phase 5B.1 preflight harness', () => {
  it('uses at most ten requests, in the planned split, and reports success', async () => {
    const { fn, seen } = fakeFetch();
    const { results, budget } = await runPreflight({ env: ENV, fetchFn: fn });
    expect(seen).toHaveLength(10);
    expect(budget.total).toBe(PREFLIGHT_MAX_TOTAL);
    expect(Object.fromEntries(budget.perProvider)).toEqual({
      gemini: 2,
      cloudflare: 2,
      groq: 2,
      openrouter: 2,
      tavily: 1,
      serper: 1,
    });
    expect(results.every((r) => r.status === 'OK')).toBe(true);
    expect(results.filter((r) => r.kind === 'llm').every((r) => r.structuredOk)).toBe(true);
    expect(results.find((r) => r.provider === 'groq')?.usage?.totalTokens).toBe(40);
    expect(results.find((r) => r.provider === 'gemini')?.usage?.totalTokens).toBe(40);
  });

  it('never exceeds the cap even if asked to, and retries count', async () => {
    const { fn, seen } = fakeFetch();
    const budget = new PreflightBudget(3);
    const { results } = await runPreflight({ env: ENV, fetchFn: fn, budget });
    expect(seen).toHaveLength(3);
    expect(results.some((r) => r.category === 'CAP_REACHED')).toBe(true);
  });

  it('stops a provider after an authentication failure and does not retry', async () => {
    const { fn, seen } = fakeFetch({ groq: { status: 401 } });
    const { results } = await runPreflight({ env: ENV, fetchFn: fn });
    expect(seen.filter((s) => providerOfUrl(s.url) === 'groq')).toHaveLength(1);
    const groq = results.filter((r) => r.provider === 'groq');
    expect(groq[0]).toMatchObject({
      status: 'FAILED',
      category: 'AUTHENTICATION',
      httpStatus: 401,
    });
    expect(groq[1]).toMatchObject({ status: 'SKIPPED' });
  });

  it('stops on billing and quota signals and on rate limits', async () => {
    for (const [provider, status] of [
      ['openrouter', 402],
      ['cloudflare', 429],
      ['gemini', 403],
    ] as const) {
      const { fn, seen } = fakeFetch({ [provider]: { status } });
      const { results } = await runPreflight({ env: ENV, fetchFn: fn });
      expect(
        seen.filter((s) => providerOfUrl(s.url) === provider),
        provider,
      ).toHaveLength(1);
      expect(results.filter((r) => r.provider === provider)[1]?.status).toBe('SKIPPED');
    }
  });

  it('continues to the second model after a model-level error that is not a stop signal', async () => {
    let n = 0;
    const base = fakeFetch();
    const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (providerOfUrl(String(input)) === 'openrouter' && n++ === 0) {
        return new Response('{}', { status: 404 });
      }
      return base.fn(input, init);
    }) as typeof fetch;
    const { results } = await runPreflight({ env: ENV, fetchFn: fn });
    const or = results.filter((r) => r.provider === 'openrouter');
    expect(or[0]?.status).toBe('FAILED');
    expect(or[1]?.status).toBe('OK');
  });

  it('sends Tavily credentials as a Bearer header and never in the body', async () => {
    const { fn, seen } = fakeFetch();
    const { results } = await runPreflight({ env: ENV, fetchFn: fn });
    const tavily = seen.find((s) => providerOfUrl(s.url) === 'tavily')!;
    expect(tavily.headers['Authorization']).toBe('Bearer SENTINEL-TAVILY-KEY');
    expect(tavily.body).not.toContain('SENTINEL');
    expect(tavily.body).not.toMatch(/api_key/i);
    const row = results.find((r) => r.provider === 'tavily')!;
    expect(row).toMatchObject({ status: 'OK', authScheme: 'Bearer', keyInBody: false });
    expect(row.normalizedResults).toBe(1);
    expect(results.find((r) => r.provider === 'serper')).toMatchObject({
      status: 'OK',
      normalizedResults: 1,
    });
  });

  it('makes no request for providers without credentials, and Brave plays no part', async () => {
    const { fn, seen } = fakeFetch();
    const { results } = await runPreflight({
      env: { GROQ_API_KEY: ENV.GROQ_API_KEY },
      fetchFn: fn,
    });
    expect(seen.every((s) => providerOfUrl(s.url) === 'groq')).toBe(true);
    expect(results.filter((r) => r.status === 'NOT_CONFIGURED').length).toBeGreaterThan(5);
    expect(JSON.stringify(results)).not.toMatch(/brave/i);
  });

  it('results contain no credentials, prompts or response bodies', async () => {
    const { fn } = fakeFetch({ openrouter: { status: 500 } });
    const { results } = await runPreflight({ env: ENV, fetchFn: fn });
    const dump = JSON.stringify(results);
    expect(dump).not.toContain('SENTINEL');
    expect(dump).not.toContain('BODY-ECHO-SHOULD-NOT-LEAK');
    expect(dump).not.toContain('connectivity check');
  });

  it("a call that never receives a response does not inherit the previous call's status, latency or usage", async () => {
    const base = fakeFetch();
    let geminiCalls = 0;
    const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (providerOfUrl(String(input)) === 'gemini' && ++geminiCalls === 2) {
        const err = new Error('timed out');
        err.name = 'TimeoutError';
        throw err;
      }
      return base.fn(input, init);
    }) as typeof fetch;
    const { results } = await runPreflight({ env: ENV, fetchFn: fn });
    const [first, second] = results.filter((r) => r.provider === 'gemini');
    expect(first?.httpStatus).toBe(200);
    expect(second?.status).toBe('FAILED');
    expect(second?.category).toBe('REQUEST_TIMEOUT');
    expect(second?.httpStatus).toBeUndefined();
    expect(second?.latencyMs).toBeUndefined();
    expect(second?.usage).toBeUndefined();
  });
  it('reports credential presence by name only', () => {
    const report = presenceReport({ GEMINI_API_KEY: 'x', GROQ_API_KEY: '' });
    expect(report['GEMINI_API_KEY']).toBe('set');
    expect(report['GROQ_API_KEY']).toBe('missing');
    expect(report['BRAVE_SEARCH_API_KEY']).toBe('missing');
    expect(JSON.stringify(report)).not.toContain('"x"');
  });
});
