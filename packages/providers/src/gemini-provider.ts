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

  constructor(options: GeminiLLMProviderOptions = {}) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? process.env['GEMINI_MODEL'] ?? 'gemini-2.0-flash';
    this.baseUrl = (options.baseUrl ?? 'https://generativelanguage.googleapis.com').replace(
      /\/+$/,
      '',
    );
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 20000;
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

  async generateText(prompt: string, config?: ProviderModelConfig): Promise<string> {
    const key = this.resolveApiKey();
    const modelToUse = config?.model ?? this.model;
    const timeoutMs = config?.timeoutMs ?? this.defaultTimeoutMs;
    const url = `${this.baseUrl}/v1beta/models/${modelToUse}:generateContent?key=${encodeURIComponent(key)}`;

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
        throw new GeminiProviderError(
          `Gemini request timed out after ${timeoutMs}ms`,
          undefined,
          true,
        );
      }
      throw new GeminiProviderError(
        `Network error communicating with Gemini API: ${err instanceof Error ? err.message : String(err)}`,
        undefined,
        true,
      );
    }

    if (!response.ok) {
      if (response.status === 429) {
        throw new GeminiRateLimitError();
      }
      if (response.status === 401 || response.status === 403) {
        throw new GeminiAuthError(`Gemini authentication error (HTTP ${response.status})`);
      }
      let errorBody = '';
      try {
        errorBody = await response.text();
      } catch {
        // ignore
      }
      const isRetryable = response.status >= 500;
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
    const url = `${this.baseUrl}/v1beta/models/${modelToUse}:generateContent?key=${encodeURIComponent(key)}`;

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
        throw new GeminiProviderError(
          `Gemini request timed out after ${timeoutMs}ms`,
          undefined,
          true,
        );
      }
      throw new GeminiProviderError(
        `Network error communicating with Gemini API: ${err instanceof Error ? err.message : String(err)}`,
        undefined,
        true,
      );
    }

    if (!response.ok) {
      if (response.status === 429) {
        throw new GeminiRateLimitError();
      }
      if (response.status === 401 || response.status === 403) {
        throw new GeminiAuthError(`Gemini authentication error (HTTP ${response.status})`);
      }
      let errorBody = '';
      try {
        errorBody = await response.text();
      } catch {
        // ignore
      }
      const isRetryable = response.status >= 500;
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
