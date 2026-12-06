import {
  ModelOutputSchemaError,
  ProviderAuthError,
  ProviderError,
  ProviderPaymentRequiredError,
  ProviderRateLimitError,
} from '../errors';
import { combineSignals, parseRetryAfter } from '../gemini-provider';
import type { ILLMProvider, ProviderModelConfig } from '../interfaces';

export interface OpenAICompatibleOptions {
  /** Stable id used in provenance and errors, for example "groq". */
  providerId: string;
  /** Base URL up to and including the version segment. No trailing slash needed. */
  baseUrl: string;
  /** Read per request so a missing key disables the provider instead of failing at construction. */
  apiKey?: string;
  /** Model used when the call does not name one. */
  model: string;
  defaultTimeoutMs?: number;
  fetchFn?: typeof fetch;
  /** Extra top-level body fields, for example OpenRouter `provider` preferences. */
  bodyExtras?: Record<string, unknown>;
  extraHeaders?: Record<string, string>;
  /** json_object asks for JSON output. none relies on the prompt alone. */
  structuredMode?: 'json_object' | 'none';
  /**
   * Completion budget used when a call sets none. Some providers default to a few hundred tokens,
   * which a reasoning model can spend before it writes any answer.
   */
  defaultMaxTokens?: number;
  /** Fields the provider rejects, removed from the request body (for example logprobs). */
  omitFields?: string[];
}

/**
 * Minimal Chat Completions client for OpenAI-compatible providers (Cloudflare Workers AI, Groq,
 * OpenRouter). It makes exactly one HTTP request per call: retries, failover and accounting belong
 * to the router. Errors carry the status and category only, never the response body, because bodies
 * can echo prompts.
 */
export class OpenAICompatibleProvider implements ILLMProvider {
  readonly name: string;
  private readonly opts: OpenAICompatibleOptions;
  private readonly fetchFn: typeof fetch;
  private lastModel?: string;
  /** finish_reason of the last reply, for diagnostics. A code, never content. */
  lastFinishReason?: string;

  constructor(options: OpenAICompatibleOptions) {
    this.opts = options;
    this.name = options.providerId;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.opts.apiKey && this.opts.apiKey.trim().length > 0);
  }

  getModelProvenance(): { requestedModel: string; actualModel: string } {
    return {
      requestedModel: this.opts.model,
      actualModel: this.lastModel ?? this.opts.model,
    };
  }

  private async complete(
    messages: Array<{ role: 'system' | 'user'; content: string }>,
    config: ProviderModelConfig | undefined,
    json: boolean,
  ): Promise<string> {
    const key = this.opts.apiKey?.trim();
    if (!key) throw new ProviderAuthError(this.opts.providerId, 'API key is not configured');

    const model = config?.model ?? this.opts.model;
    const timeoutMs = config?.timeoutMs ?? this.opts.defaultTimeoutMs ?? 25000;
    const body: Record<string, unknown> = {
      model,
      messages,
      temperature: config?.temperature ?? 0,
      stream: false,
      ...((config?.maxTokens ?? this.opts.defaultMaxTokens)
        ? { max_tokens: config?.maxTokens ?? this.opts.defaultMaxTokens }
        : {}),
      ...(json && (this.opts.structuredMode ?? 'json_object') === 'json_object'
        ? { response_format: { type: 'json_object' } }
        : {}),
      ...(this.opts.bodyExtras ?? {}),
    };
    for (const field of this.opts.omitFields ?? []) delete body[field];

    const { signal, cleanup } = combineSignals(timeoutMs, config?.signal);
    let response: Response;
    try {
      response = await this.fetchFn(`${this.opts.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${key}`,
          ...(this.opts.extraHeaders ?? {}),
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (config?.signal?.aborted) throw err;
      if (signal.aborted) {
        const timeout = new Error(
          `[${this.opts.providerId}] request timed out after ${timeoutMs}ms`,
        );
        timeout.name = 'TimeoutError';
        throw timeout;
      }
      throw new ProviderError(`[${this.opts.providerId}] network error`, true);
    } finally {
      cleanup();
    }

    if (!response.ok) {
      const status = response.status;
      if (status === 401 || status === 403) throw new ProviderAuthError(this.opts.providerId);
      if (status === 402) throw new ProviderPaymentRequiredError(this.opts.providerId);
      if (status === 429) {
        throw new ProviderRateLimitError(
          this.opts.providerId,
          parseRetryAfter(response.headers.get('retry-after')) ?? undefined,
        );
      }
      throw new ProviderError(
        `[${this.opts.providerId}] HTTP ${status}`,
        status >= 500 || status === 408,
      );
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new ModelOutputSchemaError(['$response']);
    }
    const parsed = data as {
      model?: unknown;
      choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }>;
    };
    if (typeof parsed.model === 'string') this.lastModel = parsed.model;
    const finish = parsed.choices?.[0]?.finish_reason;
    this.lastFinishReason =
      typeof finish === 'string' ? finish.replace(/[^a-z_]/gi, '').slice(0, 32) : undefined;
    const content = parsed.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.length === 0) {
      throw new ModelOutputSchemaError([
        `$choices[0].message.content(empty,finish=${this.lastFinishReason ?? 'none'})`,
      ]);
    }
    return content;
  }

  async generateText(prompt: string, config?: ProviderModelConfig): Promise<string> {
    return this.complete(this.buildMessages(prompt, config), config, false);
  }

  async generateStructured<T>(
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    const augmented = `${prompt}\n\nYou MUST return a valid JSON object matching this schema description:\n${schemaDescription}\nOutput only raw JSON, without any commentary or markdown formatting outside the JSON.`;
    const text = await this.complete(this.buildMessages(augmented, config), config, true);
    let clean = text.trim();
    if (clean.startsWith('```json')) clean = clean.slice(7);
    else if (clean.startsWith('```')) clean = clean.slice(3);
    if (clean.endsWith('```')) clean = clean.slice(0, -3);
    try {
      return JSON.parse(clean.trim()) as T;
    } catch {
      // Not MalformedModelOutputError: its message embeds raw model output.
      throw new ModelOutputSchemaError([`$json(finish=${this.lastFinishReason ?? 'none'})`]);
    }
  }

  private buildMessages(prompt: string, config?: ProviderModelConfig) {
    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (config?.systemInstruction)
      messages.push({ role: 'system', content: config.systemInstruction });
    messages.push({ role: 'user', content: prompt });
    return messages;
  }
}
