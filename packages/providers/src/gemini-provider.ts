import type { ILLMProvider, ProviderModelConfig } from './interfaces';
import {
  GeminiAuthError,
  GeminiProviderError,
  GeminiRateLimitError,
  MalformedModelOutputError,
} from './errors';

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  promptFeedback?: {
    blockReason?: string;
  };
}

export interface GeminiLLMProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  defaultTimeoutMs?: number;
  fetchFn?: typeof fetch;
}

export class GeminiLLMProvider implements ILLMProvider {
  readonly name = 'gemini';
  private apiKey?: string;
  private model: string;
  private baseUrl: string;
  private defaultTimeoutMs: number;
  private fetchFn: typeof fetch;
  private lastActualModel?: string;

  constructor(options: GeminiLLMProviderOptions = {}) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? process.env['GEMINI_MODEL'] ?? 'gemini-3.1-flash-lite';
    this.baseUrl = (options.baseUrl ?? 'https://generativelanguage.googleapis.com').replace(
      /\/+$/,
      '',
    );
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 25000;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  private resolveApiKey(): string {
    const key = this.apiKey ?? process.env['GEMINI_API_KEY'];
    if (!key) {
      throw new GeminiAuthError(
        'GEMINI_API_KEY is not configured in options or environment variables.',
      );
    }
    return key;
  }

  getModelProvenance(): { requestedModel: string; actualModel: string } {
    const isDeprecated = this.model === 'gemini-2.5-flash' || this.model === 'gemini-2.0-flash';
    return {
      requestedModel: this.model,
      actualModel: this.lastActualModel ?? (isDeprecated ? 'gemini-3.1-flash-lite' : this.model),
    };
  }

  private async executeGenerateContent(
    model: string,
    key: string,
    requestBody: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<GeminiApiResponse> {
    let resolvedModel = model;
    // Map known discontinued/deprecated models to supported flash-lite model
    if (resolvedModel === 'gemini-2.5-flash' || resolvedModel === 'gemini-2.0-flash') {
      resolvedModel = 'gemini-3.1-flash-lite';
    }
    this.lastActualModel = resolvedModel;

    const maxRetries = 1;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const url = `${this.baseUrl}/v1beta/models/${resolvedModel}:generateContent?key=${encodeURIComponent(key)}`;
      let response: Response;

      try {
        response = await this.fetchFn(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'TimeoutError') {
          lastError = new GeminiProviderError(
            `Gemini request timed out after ${timeoutMs}ms`,
            undefined,
            true,
          );
        } else {
          lastError = new GeminiProviderError(
            `Network error communicating with Gemini API: ${err instanceof Error ? err.message : String(err)}`,
            undefined,
            true,
          );
        }

        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        throw lastError;
      }

      if (!response.ok) {
        let errorBody = '';
        try {
          errorBody = await response.text();
        } catch {
          // ignore
        }

        // If a model is deprecated / not found on new accounts, fallback to supported gemini-3.1-flash-lite
        if (
          response.status === 404 &&
          (errorBody.includes('no longer available') || errorBody.includes('NOT_FOUND')) &&
          resolvedModel !== 'gemini-3.1-flash-lite'
        ) {
          resolvedModel = 'gemini-3.1-flash-lite';
          this.lastActualModel = resolvedModel;
          continue;
        }

        // If experiencing a temporary 503 demand spike, try gemini-flash-lite-latest fallback if on gemini-3.1-flash-lite
        if (response.status === 503 && attempt === 0 && resolvedModel === 'gemini-3.1-flash-lite') {
          resolvedModel = 'gemini-flash-lite-latest';
          this.lastActualModel = resolvedModel;
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }

        if (response.status === 429) {
          throw new GeminiRateLimitError();
        }

        if (response.status === 401 || response.status === 403) {
          throw new GeminiAuthError(`Gemini authentication error (HTTP ${response.status})`);
        }

        const isRetryable = response.status >= 500;
        if (isRetryable && attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }

        throw new GeminiProviderError(
          `Gemini API returned error HTTP ${response.status}: ${errorBody || response.statusText}`,
          response.status,
          isRetryable,
        );
      }

      let data: GeminiApiResponse;
      try {
        data = (await response.json()) as GeminiApiResponse;
      } catch (err) {
        throw new MalformedModelOutputError(
          'Gemini API did not return valid JSON response body',
          String(err),
        );
      }

      return data;
    }

    throw lastError ?? new GeminiProviderError('Gemini request failed after retries');
  }

  async generateText(prompt: string, config?: ProviderModelConfig): Promise<string> {
    const key = this.resolveApiKey();
    const modelToUse = config?.model ?? this.model;
    const timeoutMs = config?.timeoutMs ?? this.defaultTimeoutMs;

    const requestBody: Record<string, unknown> = {
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature: config?.temperature ?? 0,
        ...(config?.maxTokens ? { maxOutputTokens: config.maxTokens } : {}),
      },
    };

    if (config?.systemInstruction) {
      requestBody['system_instruction'] = {
        parts: [{ text: config.systemInstruction }],
      };
    }

    const data = await this.executeGenerateContent(modelToUse, key, requestBody, timeoutMs);

    const candidate = data?.candidates?.[0];
    if (!candidate) {
      const promptFeedback = data?.promptFeedback;
      if (promptFeedback?.blockReason) {
        throw new GeminiProviderError(
          `Gemini prompt blocked: ${promptFeedback.blockReason}`,
          400,
          false,
        );
      }
      throw new MalformedModelOutputError(
        'Gemini returned no candidates in response',
        JSON.stringify(data),
      );
    }

    const textPart = candidate?.content?.parts?.[0]?.text;
    if (typeof textPart !== 'string') {
      throw new MalformedModelOutputError(
        'Gemini candidate has no text part',
        JSON.stringify(candidate),
      );
    }

    return textPart.trim();
  }

  async generateStructured<T>(
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    const key = this.resolveApiKey();
    const modelToUse = config?.model ?? this.model;
    const timeoutMs = config?.timeoutMs ?? this.defaultTimeoutMs;

    const augmentedPrompt = `${prompt}\n\nYou MUST return a valid JSON object matching this schema description:\n${schemaDescription}\nOutput only raw JSON, without any commentary or markdown formatting outside the JSON.`;

    const requestBody: Record<string, unknown> = {
      contents: [
        {
          role: 'user',
          parts: [{ text: augmentedPrompt }],
        },
      ],
      generationConfig: {
        temperature: config?.temperature ?? 0,
        responseMimeType: 'application/json',
        ...(config?.maxTokens ? { maxOutputTokens: config.maxTokens } : {}),
      },
    };

    if (config?.systemInstruction) {
      requestBody['system_instruction'] = {
        parts: [{ text: config.systemInstruction }],
      };
    }

    const data = await this.executeGenerateContent(modelToUse, key, requestBody, timeoutMs);

    const candidate = data?.candidates?.[0];
    if (!candidate) {
      throw new MalformedModelOutputError(
        'Gemini returned no candidates in structured response',
        JSON.stringify(data),
      );
    }

    const textPart = candidate?.content?.parts?.[0]?.text;
    if (typeof textPart !== 'string') {
      throw new MalformedModelOutputError(
        'Gemini candidate has no text part',
        JSON.stringify(candidate),
      );
    }

    let clean = textPart.trim();
    if (clean.startsWith('```json')) {
      clean = clean.slice(7);
    } else if (clean.startsWith('```')) {
      clean = clean.slice(3);
    }
    if (clean.endsWith('```')) {
      clean = clean.slice(0, -3);
    }
    clean = clean.trim();

    try {
      return JSON.parse(clean) as T;
    } catch (err) {
      throw new MalformedModelOutputError(
        `Failed to parse model output as JSON: ${err instanceof Error ? err.message : String(err)}`,
        clean,
      );
    }
  }
}
