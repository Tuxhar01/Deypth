import {
  GeminiLLMProvider,
  OpenAICompatibleProvider,
  SerperSearchProvider,
  TavilySearchProvider,
  classifyProviderFailure,
  type ILLMProvider,
  type ISearchProvider,
} from '../../packages/providers/src';

/**
 * Isolated preflight harness. It checks that credentials, model availability and response
 * handling work, with a hard cap on live requests. It constructs adapters directly and never
 * touches the router or the qualification registry, so it cannot activate anything.
 *
 * Nothing sensitive is kept: the guarded fetch reads token counts from a cloned response and
 * discards the body. Results hold provider ids, model ids, status codes, categories, latency and
 * token counts only. Credentials are read from the environment and never written anywhere.
 */

export const PREFLIGHT_MAX_TOTAL = 10;
export const PREFLIGHT_MAX_PER_PROVIDER: Record<string, number> = {
  gemini: 2,
  cloudflare: 2,
  groq: 2,
  openrouter: 2,
  tavily: 1,
  serper: 1,
};

export interface CandidateModels {
  gemini: [string, string];
  cloudflare: [string, string];
  groq: [string, string];
  openrouter: [string, string];
}

/** Candidates chosen in Phase 5B.1 from documentation (see docs/phase-5b1-provider-audit.md). */
export const CANDIDATE_MODELS: CandidateModels = {
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
  cloudflare: ['@cf/openai/gpt-oss-120b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
  groq: ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b'],
  openrouter: ['google/gemma-4-31b-it:free', 'nvidia/nemotron-3.5-super-vl:free'],
};

export type PreflightStatus = 'OK' | 'FAILED' | 'SKIPPED' | 'NOT_CONFIGURED';

export interface PreflightResult {
  provider: string;
  model?: string;
  kind: 'llm' | 'search';
  status: PreflightStatus;
  /** Failure category or skip reason. Never a provider message. */
  category?: string;
  httpStatus?: number;
  latencyMs?: number;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  /** The structured reply parsed and carried the expected fields. */
  structuredOk?: boolean;
  /** Search: number of normalized results with title, url and snippet fields. */
  normalizedResults?: number;
  /** Search: how the credential was sent (scheme only). */
  authScheme?: string;
  /** Search: the key was found in the request body (must be false). */
  keyInBody?: boolean;
}

interface WireRecord {
  provider: string;
  status: number;
  latencyMs: number;
  usage?: PreflightResult['usage'];
  authScheme?: string;
  keyInBody?: boolean;
}

export function providerOfUrl(url: string): string {
  const host = new URL(url).hostname;
  if (host.endsWith('googleapis.com')) return 'gemini';
  if (host.endsWith('cloudflare.com')) return 'cloudflare';
  if (host.endsWith('groq.com')) return 'groq';
  if (host.endsWith('openrouter.ai')) return 'openrouter';
  if (host.endsWith('tavily.com')) return 'tavily';
  if (host.endsWith('serper.dev')) return 'serper';
  return 'unknown';
}

function readUsage(data: unknown): PreflightResult['usage'] | undefined {
  const d = data as {
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  };
  if (d?.usage) {
    return {
      promptTokens: d.usage.prompt_tokens,
      completionTokens: d.usage.completion_tokens,
      totalTokens: d.usage.total_tokens,
    };
  }
  if (d?.usageMetadata) {
    return {
      promptTokens: d.usageMetadata.promptTokenCount,
      completionTokens: d.usageMetadata.candidatesTokenCount,
      totalTokens: d.usageMetadata.totalTokenCount,
    };
  }
  return undefined;
}

export class PreflightBudget {
  total = 0;
  /** Requests refused because a cap was reached. */
  capHits = 0;
  readonly perProvider = new Map<string, number>();
  readonly wire: WireRecord[] = [];
  constructor(
    readonly maxTotal: number = PREFLIGHT_MAX_TOTAL,
    readonly maxPer: Record<string, number> = PREFLIGHT_MAX_PER_PROVIDER,
  ) {}

  /** Wraps a fetch so that no request can exceed the caps, retries included. */
  guard(base: typeof fetch): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const provider = providerOfUrl(url);
      const used = this.perProvider.get(provider) ?? 0;
      if (this.total >= this.maxTotal || used >= (this.maxPer[provider] ?? 0)) {
        this.capHits++;
        throw new Error('PREFLIGHT_CAP_REACHED');
      }
      this.total++;
      this.perProvider.set(provider, used + 1);

      const headers = (init?.headers ?? {}) as Record<string, string>;
      const authHeader = headers['Authorization'] ?? headers['authorization'];
      const apiKeyHeader =
        headers['X-API-KEY'] ?? headers['x-api-key'] ?? headers['x-goog-api-key'];
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      const started = Date.now();
      const response = await base(input as RequestInfo, init);
      const record: WireRecord = {
        provider,
        status: response.status,
        latencyMs: Date.now() - started,
        authScheme: authHeader
          ? authHeader.split(' ')[0]
          : apiKeyHeader
            ? 'API-KEY-HEADER'
            : 'NONE',
        keyInBody: /api_key|apikey/i.test(bodyText),
      };
      try {
        record.usage = readUsage(await response.clone().json());
      } catch {
        /* body is not JSON, or already consumed. Nothing is kept either way. */
      }
      this.wire.push(record);
      return response;
    }) as typeof fetch;
  }

  /** Latest record for a provider among those made at or after index since. */
  lastFor(provider: string, since = 0): WireRecord | undefined {
    for (let i = this.wire.length - 1; i >= since; i--) {
      if (this.wire[i]!.provider === provider) return this.wire[i];
    }
    return undefined;
  }
}

const PROMPT =
  'This is a connectivity check with synthetic input. Reply with a JSON object that has "ok" set to true and "echo" set to the text deypth-preflight.';
const SCHEMA = '{ "ok": boolean, "echo": "string" }';

/** Failures after which no further request is made to the same provider. */
const STOP_CATEGORIES = new Set(['AUTHENTICATION', 'QUOTA_EXHAUSTED', 'RATE_LIMITED']);

export interface PreflightEnv {
  [key: string]: string | undefined;
}

export function llmAdapters(env: PreflightEnv, fetchFn: typeof fetch) {
  const key = (name: string) => env[name]?.trim() || undefined;
  const cfAccount = key('CLOUDFLARE_ACCOUNT_ID');
  return {
    gemini: key('GEMINI_API_KEY')
      ? (model: string): ILLMProvider =>
          new GeminiLLMProvider({
            apiKey: key('GEMINI_API_KEY'),
            model,
            fetchFn,
            disableRetries: true,
          })
      : undefined,
    cloudflare:
      cfAccount && key('CLOUDFLARE_API_TOKEN')
        ? (model: string): ILLMProvider =>
            new OpenAICompatibleProvider({
              providerId: 'cloudflare',
              baseUrl: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccount)}/ai/v1`,
              apiKey: key('CLOUDFLARE_API_TOKEN'),
              model,
              fetchFn,
              defaultMaxTokens: 4096,
            })
        : undefined,
    groq: key('GROQ_API_KEY')
      ? (model: string): ILLMProvider =>
          new OpenAICompatibleProvider({
            providerId: 'groq',
            baseUrl: 'https://api.groq.com/openai/v1',
            apiKey: key('GROQ_API_KEY'),
            model,
            fetchFn,
            omitFields: ['logprobs', 'logit_bias', 'top_logprobs'],
          })
      : undefined,
    openrouter: key('OPENROUTER_API_KEY')
      ? (model: string): ILLMProvider =>
          new OpenAICompatibleProvider({
            providerId: 'openrouter',
            baseUrl: 'https://openrouter.ai/api/v1',
            apiKey: key('OPENROUTER_API_KEY'),
            model,
            fetchFn,
            bodyExtras: { provider: { require_parameters: true } },
          })
      : undefined,
  };
}

export function presenceReport(env: PreflightEnv): Record<string, 'set' | 'missing'> {
  const names = [
    'GEMINI_API_KEY',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_API_TOKEN',
    'GROQ_API_KEY',
    'OPENROUTER_API_KEY',
    'TAVILY_API_KEY',
    'SERPER_API_KEY',
    'BRAVE_SEARCH_API_KEY',
  ];
  return Object.fromEntries(names.map((n) => [n, env[n]?.trim() ? 'set' : 'missing'] as const));
}

export async function runPreflight(params: {
  env: PreflightEnv;
  fetchFn: typeof fetch;
  models?: CandidateModels;
  budget?: PreflightBudget;
}): Promise<{ results: PreflightResult[]; budget: PreflightBudget }> {
  const budget = params.budget ?? new PreflightBudget();
  const guarded = budget.guard(params.fetchFn);
  const models = params.models ?? CANDIDATE_MODELS;
  const adapters = llmAdapters(params.env, guarded);
  const results: PreflightResult[] = [];

  for (const provider of ['gemini', 'cloudflare', 'groq', 'openrouter'] as const) {
    const make = adapters[provider];
    let stopped: string | undefined;
    for (const model of models[provider]) {
      if (!make) {
        results.push({ provider, model, kind: 'llm', status: 'NOT_CONFIGURED' });
        continue;
      }
      if (stopped) {
        results.push({ provider, model, kind: 'llm', status: 'SKIPPED', category: stopped });
        continue;
      }
      const capHitsBefore = budget.capHits;
      const wireBefore = budget.wire.length;
      try {
        const reply = await make(model).generateStructured<{ ok?: unknown; echo?: unknown }>(
          PROMPT,
          SCHEMA,
          { model, temperature: 0, maxTokens: 500, timeoutMs: 30000 },
        );
        const wire = budget.lastFor(provider, wireBefore);
        const structuredOk = reply?.ok === true && reply?.echo === 'deypth-preflight';
        results.push({
          provider,
          model,
          kind: 'llm',
          status: structuredOk ? 'OK' : 'FAILED',
          ...(structuredOk ? {} : { category: 'STRUCTURED_OUTPUT_MISMATCH' }),
          httpStatus: wire?.status,
          latencyMs: wire?.latencyMs,
          usage: wire?.usage,
          structuredOk,
        });
      } catch (err) {
        const category =
          budget.capHits > capHitsBefore ? 'CAP_REACHED' : classifyProviderFailure(err);
        const wire = budget.lastFor(provider, wireBefore);
        results.push({
          provider,
          model,
          kind: 'llm',
          status: 'FAILED',
          category,
          httpStatus: wire?.status,
          latencyMs: wire?.latencyMs,
          usage: wire?.usage,
          structuredOk: false,
        });
        if (STOP_CATEGORIES.has(category) || wire?.status === 402 || wire?.status === 403) {
          stopped = `STOPPED_AFTER_${category}`;
        }
      }
    }
  }

  const searchProviders: Array<[string, ISearchProvider | undefined]> = [
    [
      'tavily',
      params.env['TAVILY_API_KEY']?.trim()
        ? new TavilySearchProvider({ apiKey: params.env['TAVILY_API_KEY'], fetchFn: guarded })
        : undefined,
    ],
    [
      'serper',
      params.env['SERPER_API_KEY']?.trim()
        ? new SerperSearchProvider({ apiKey: params.env['SERPER_API_KEY'], fetchFn: guarded })
        : undefined,
    ],
  ];
  for (const [provider, adapter] of searchProviders) {
    if (!adapter) {
      results.push({ provider, kind: 'search', status: 'NOT_CONFIGURED' });
      continue;
    }
    const wireBefore = budget.wire.length;
    try {
      const hits = await adapter.search('capital city of France', 3, { timeoutMs: 20000 });
      const wire = budget.lastFor(provider, wireBefore);
      const normalized = hits.filter(
        (h) =>
          typeof h.title === 'string' &&
          typeof h.url === 'string' &&
          /^https?:\/\//.test(h.url) &&
          typeof h.snippet === 'string',
      ).length;
      results.push({
        provider,
        kind: 'search',
        status: normalized > 0 && wire?.keyInBody !== true ? 'OK' : 'FAILED',
        ...(normalized > 0 ? {} : { category: 'NO_NORMALIZED_RESULTS' }),
        httpStatus: wire?.status,
        latencyMs: wire?.latencyMs,
        normalizedResults: normalized,
        authScheme: wire?.authScheme,
        keyInBody: wire?.keyInBody,
      });
    } catch (err) {
      const wire = budget.lastFor(provider, wireBefore);
      results.push({
        provider,
        kind: 'search',
        status: 'FAILED',
        category: classifyProviderFailure(err),
        httpStatus: wire?.status,
        latencyMs: wire?.latencyMs,
        authScheme: wire?.authScheme,
        keyInBody: wire?.keyInBody,
      });
    }
  }
  return { results, budget };
}
