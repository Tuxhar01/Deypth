import { readFileSync } from 'node:fs';
import { GeminiLLMProvider } from '../gemini-provider';
import { ProviderQuotaLimiter } from '../quota-limiter';
import {
  BraveSearchProvider,
  SerperSearchProvider,
  TavilySearchProvider,
} from '../search-provider';
import type { LlmTaskClass } from '../routing-contracts';
import { CircuitBreaker } from './circuit-breaker';
import {
  GEMINI_UNPAID_CONFIDENTIALITY,
  UNKNOWN_CONFIDENTIALITY,
  isConfidentialRoutingEnabled,
} from './confidentiality';
import { OpenAICompatibleProvider } from './openai-compatible-provider';
import { createEndpoint, endpointId, type RouterEndpoint } from './provider-router';
import { QualificationRegistry } from './qualification-registry';
import type { SearchEndpoint } from './search-router';

type Env = Record<string, string | undefined>;

const ALL_TASKS: LlmTaskClass[] = [
  'CLAIM_EXTRACTION',
  'QUERY_GENERATION',
  'COMPARISON',
  'FRAMING',
  'ALIGNMENT',
];

const CLOUDFLARE_DEFAULT_MODEL = '@cf/openai/gpt-oss-120b';
const GROQ_DEFAULT_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite';

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function positiveInt(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * OpenRouter models must be free variants. A model id that does not end in `:free` is rejected, so
 * configuration can never route to a paid model by mistake.
 */
export function filterFreeOpenRouterModels(models: string[]): {
  accepted: string[];
  rejected: number;
} {
  const accepted = models.filter((m) => m.endsWith(':free'));
  return { accepted, rejected: models.length - accepted.length };
}

export interface RouterRuntimeOptions {
  env?: Env;
  fetchFn?: typeof fetch;
  /**
   * The Gemini limiter shared across investigations in this process (project and model scoped).
   * The primary Gemini model uses it. Fallback models get their own limiter, because Gemini limits
   * are per model.
   */
  geminiLimiter?: ProviderQuotaLimiter;
  /** Window settings for limiters created here. */
  rollingWindowMs?: number;
  minIntervalMs?: number;
}

export interface RouterRuntime {
  llmEndpoints: RouterEndpoint[];
  searchEndpoints: SearchEndpoint[];
  registry: QualificationRegistry;
  confidentialRoutingEnabled: boolean;
  /** True when anything beyond the single incumbent Gemini model is configured. */
  hasAlternativeLlmRoutes: boolean;
  /** Secret-free description of what is configured. Safe to log. */
  describe(): {
    llmEndpoints: Array<{ id: string; tasks: number; configured: boolean }>;
    searchProviders: Array<{ id: string; configured: boolean }>;
    rejectedOpenRouterModels: number;
    confidentialRoutingEnabled: boolean;
  };
}

/**
 * Builds endpoints and limiters from the environment. A provider without credentials is built
 * disabled: it never receives a request. Quota groups: every Cloudflare model shares one account
 * limiter, because the free allocation is account-level. Gemini limits are per model.
 *
 * Limits come from environment variables. Only numbers that were verified against provider
 * documentation are defaulted; everything else is unlimited locally and relies on the provider's
 * own 429 and Retry-After handling through the circuit breaker.
 */
export function buildRouterRuntime(options: RouterRuntimeOptions = {}): RouterRuntime {
  const env = options.env ?? process.env;
  const rollingWindowMs = options.rollingWindowMs ?? 60_000;
  const minIntervalMs = options.minIntervalMs ?? 0;
  const llmEndpoints: RouterEndpoint[] = [];

  // --- Gemini: primary model plus an ordered fallback chain --------------------------------
  const geminiKey = env['GEMINI_API_KEY'];
  const primaryGemini = env['GEMINI_MODEL'] ?? DEFAULT_GEMINI_MODEL;
  const geminiModels = [primaryGemini, ...list(env['GEMINI_FALLBACK_MODELS'])].filter(
    (m, i, all) => all.indexOf(m) === i,
  );
  const geminiAdapter = new GeminiLLMProvider({
    apiKey: geminiKey,
    model: primaryGemini,
    disableRetries: true,
    fetchFn: options.fetchFn,
  });
  geminiModels.forEach((model, index) => {
    llmEndpoints.push(
      createEndpoint({
        providerId: 'gemini',
        modelId: model,
        adapter: geminiAdapter,
        tasks: ALL_TASKS,
        limiter:
          index === 0 && options.geminiLimiter
            ? options.geminiLimiter
            : new ProviderQuotaLimiter({
                maxRequestsPerWindow: positiveInt(env['GEMINI_RPM']),
                rollingWindowMs,
                minIntervalMs,
                maxRequestsPerDay: positiveInt(env['GEMINI_RPD']),
              }),
        confidentiality: GEMINI_UNPAID_CONFIDENTIALITY,
        isConfigured: () => Boolean(geminiKey && geminiKey.trim()),
      }),
    );
  });

  // --- Cloudflare Workers AI: one account-level quota group --------------------------------
  const cfAccount = env['CLOUDFLARE_ACCOUNT_ID'];
  const cfToken = env['CLOUDFLARE_API_TOKEN'];
  const cfConfigured = Boolean(cfAccount?.trim() && cfToken?.trim());
  const cfLimiter = new ProviderQuotaLimiter({
    maxRequestsPerWindow: positiveInt(env['CLOUDFLARE_RPM']),
    rollingWindowMs,
    minIntervalMs,
    maxRequestsPerDay: positiveInt(env['CLOUDFLARE_RPD']),
    maxTokensPerWindow: positiveInt(env['CLOUDFLARE_TPM']),
  });
  const cfModels = list(env['CLOUDFLARE_MODELS']);
  for (const model of cfModels.length > 0 ? cfModels : [CLOUDFLARE_DEFAULT_MODEL]) {
    llmEndpoints.push(
      createEndpoint({
        providerId: 'cloudflare',
        modelId: model,
        adapter: new OpenAICompatibleProvider({
          providerId: 'cloudflare',
          baseUrl: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccount ?? 'unset')}/ai/v1`,
          apiKey: cfToken,
          model,
          fetchFn: options.fetchFn,
          defaultMaxTokens: 4096,
        }),
        tasks: ALL_TASKS,
        limiter: cfLimiter, // shared by every Cloudflare model
        confidentiality: UNKNOWN_CONFIDENTIALITY,
        isConfigured: () => cfConfigured,
      }),
    );
  }

  // --- Groq --------------------------------------------------------------------------------
  const groqKey = env['GROQ_API_KEY'];
  const groqModels = list(env['GROQ_MODELS']);
  const groqLimiters = new Map<string, ProviderQuotaLimiter>();
  for (const model of groqModels.length > 0 ? groqModels : [GROQ_DEFAULT_MODEL]) {
    // Groq limits are per model.
    const limiter = new ProviderQuotaLimiter({
      maxRequestsPerWindow: positiveInt(env['GROQ_RPM']),
      rollingWindowMs,
      minIntervalMs,
      maxRequestsPerDay: positiveInt(env['GROQ_RPD']),
      maxTokensPerWindow: positiveInt(env['GROQ_TPM']),
    });
    groqLimiters.set(model, limiter);
    llmEndpoints.push(
      createEndpoint({
        providerId: 'groq',
        modelId: model,
        adapter: new OpenAICompatibleProvider({
          providerId: 'groq',
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKey: groqKey,
          model,
          fetchFn: options.fetchFn,
          omitFields: ['logprobs', 'logit_bias', 'top_logprobs'],
        }),
        tasks: ALL_TASKS,
        limiter,
        confidentiality: UNKNOWN_CONFIDENTIALITY,
        isConfigured: () => Boolean(groqKey && groqKey.trim()),
      }),
    );
  }

  // --- OpenRouter: free models only --------------------------------------------------------
  const orKey = env['OPENROUTER_API_KEY'];
  const orRequested = list(env['OPENROUTER_MODELS']);
  const { accepted: orModels, rejected: rejectedOpenRouterModels } =
    filterFreeOpenRouterModels(orRequested);
  // Free-model limits documented by OpenRouter: 20 requests per minute, and a daily cap that
  // depends on account credit. The conservative documented figure is the default.
  const orLimiter = new ProviderQuotaLimiter({
    maxRequestsPerWindow: positiveInt(env['OPENROUTER_RPM']) ?? 20,
    rollingWindowMs,
    minIntervalMs,
    maxRequestsPerDay: positiveInt(env['OPENROUTER_RPD']) ?? 50,
  });
  for (const model of orModels) {
    llmEndpoints.push(
      createEndpoint({
        providerId: 'openrouter',
        modelId: model,
        adapter: new OpenAICompatibleProvider({
          providerId: 'openrouter',
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKey: orKey,
          model,
          fetchFn: options.fetchFn,
          bodyExtras: { provider: { require_parameters: true } },
        }),
        tasks: ALL_TASKS,
        limiter: orLimiter, // free-model limits are account-level
        confidentiality: UNKNOWN_CONFIDENTIALITY,
        isConfigured: () => Boolean(orKey && orKey.trim()),
      }),
    );
  }

  // --- Search providers --------------------------------------------------------------------
  const searchEndpoints: SearchEndpoint[] = [
    {
      id: 'brave',
      provider: new BraveSearchProvider({ fetchFn: options.fetchFn }),
      breaker: new CircuitBreaker(),
      isConfigured: () => Boolean(env['BRAVE_SEARCH_API_KEY']?.trim()),
      monthlyLimit: positiveInt(env['BRAVE_MONTHLY_LIMIT']),
    },
    {
      id: 'tavily',
      provider: new TavilySearchProvider({ fetchFn: options.fetchFn }),
      breaker: new CircuitBreaker(),
      isConfigured: () => Boolean(env['TAVILY_API_KEY']?.trim()),
      // Tavily's free allocation is 1,000 credits per month. A search costs at least one credit.
      monthlyLimit: positiveInt(env['TAVILY_MONTHLY_LIMIT']) ?? 1000,
    },
    {
      id: 'serper',
      provider: new SerperSearchProvider({ fetchFn: options.fetchFn }),
      breaker: new CircuitBreaker(),
      isConfigured: () => Boolean(env['SERPER_API_KEY']?.trim()),
      monthlyLimit: positiveInt(env['SERPER_MONTHLY_LIMIT']),
    },
  ];

  // --- Qualification: the incumbent baseline plus any approved records ---------------------
  const registry = QualificationRegistry.withIncumbentBaseline(primaryGemini);
  const file = env['LLM_QUALIFICATION_FILE'];
  if (file && file.trim()) {
    // Invalid files throw. A malformed registry must never silently activate anything.
    QualificationRegistry.fromJSON(JSON.parse(readFileSync(file, 'utf8')), registry);
  }

  const hasAlternativeLlmRoutes =
    geminiModels.length > 1 ||
    cfConfigured ||
    Boolean(groqKey?.trim()) ||
    (Boolean(orKey?.trim()) && orModels.length > 0);

  return {
    llmEndpoints,
    searchEndpoints,
    registry,
    confidentialRoutingEnabled: isConfidentialRoutingEnabled(env),
    hasAlternativeLlmRoutes,
    describe: () => ({
      llmEndpoints: llmEndpoints.map((e) => ({
        id: endpointId(e),
        tasks: e.tasks.length,
        configured: e.isConfigured(),
      })),
      searchProviders: searchEndpoints.map((e) => ({ id: e.id, configured: e.isConfigured() })),
      rejectedOpenRouterModels,
      confidentialRoutingEnabled: isConfidentialRoutingEnabled(env),
    }),
  };
}
