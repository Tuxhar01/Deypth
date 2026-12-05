import type { ISearchProvider, ISearchProviderResult, SearchRequestOptions } from './interfaces';
import { combineRequestSignal, createAbortError } from './abort-utils';
import { SearchAuthError, SearchProviderError } from './errors';

interface BraveSearchResponse {
  web?: {
    results?: Array<{
      title?: string;
      url?: string;
      description?: string;
      page_age?: string;
    }>;
  };
}

interface TavilySearchResponse {
  results?: Array<{
    title?: string;
    url?: string;
    content?: string;
    published_date?: string;
  }>;
}

interface SerperSearchResponse {
  organic?: Array<{
    title?: string;
    link?: string;
    snippet?: string;
    date?: string;
  }>;
}

export interface BaseSearchOptions {
  apiKey?: string;
  defaultTimeoutMs?: number;
  fetchFn?: typeof fetch;
}

export class BraveSearchProvider implements ISearchProvider {
  readonly name = 'brave';
  private apiKey?: string;
  private defaultTimeoutMs: number;
  private fetchFn: typeof fetch;

  constructor(options: BaseSearchOptions = {}) {
    this.apiKey = options.apiKey;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15000;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  private resolveApiKey(): string {
    const key = this.apiKey ?? process.env['BRAVE_SEARCH_API_KEY'];
    if (!key) {
      throw new SearchAuthError(
        this.name,
        'BRAVE_SEARCH_API_KEY is not configured in options or environment variables.',
      );
    }
    return key;
  }

  async search(
    query: string,
    maxResults: number = 5,
    options?: SearchRequestOptions,
  ): Promise<ISearchProviderResult[]> {
    if (options?.signal?.aborted) throw createAbortError(options.signal);
    const key = this.resolveApiKey();
    const count = Math.max(1, Math.min(maxResults, 20));
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': key,
        },
        signal: combineRequestSignal(options?.timeoutMs ?? this.defaultTimeoutMs, options?.signal),
      });
    } catch (err: unknown) {
      if (options?.signal?.aborted) throw createAbortError(options.signal);
      throw new SearchProviderError(
        this.name,
        `Network error during Brave search: ${err instanceof Error ? err.message : String(err)}`,
        undefined,
        true,
      );
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new SearchAuthError(
          this.name,
          `Brave search authentication failed (HTTP ${response.status})`,
        );
      }
      throw new SearchProviderError(
        this.name,
        `Brave search API returned HTTP ${response.status}: ${response.statusText}`,
        response.status,
        response.status >= 500,
      );
    }

    const data = (await response.json()) as BraveSearchResponse;
    const results = data?.web?.results;
    if (!Array.isArray(results)) {
      return [];
    }

    return results.map((item) => ({
      title: String(item.title ?? ''),
      url: String(item.url ?? ''),
      snippet: String(item.description ?? ''),
      publishedDate: item.page_age ? String(item.page_age) : undefined,
    }));
  }
}

export class TavilySearchProvider implements ISearchProvider {
  readonly name = 'tavily';
  private apiKey?: string;
  private defaultTimeoutMs: number;
  private fetchFn: typeof fetch;

  constructor(options: BaseSearchOptions = {}) {
    this.apiKey = options.apiKey;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15000;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  private resolveApiKey(): string {
    const key = this.apiKey ?? process.env['TAVILY_API_KEY'];
    if (!key) {
      throw new SearchAuthError(
        this.name,
        'TAVILY_API_KEY is not configured in options or environment variables.',
      );
    }
    return key;
  }

  async search(
    query: string,
    maxResults: number = 5,
    options?: SearchRequestOptions,
  ): Promise<ISearchProviderResult[]> {
    if (options?.signal?.aborted) throw createAbortError(options.signal);
    const key = this.resolveApiKey();
    const count = Math.max(1, Math.min(maxResults, 20));
    const url = 'https://api.tavily.com/search';

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // Tavily documents Bearer authentication. The key is never placed in the body.
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          query,
          max_results: count,
        }),
        signal: combineRequestSignal(options?.timeoutMs ?? this.defaultTimeoutMs, options?.signal),
      });
    } catch (err: unknown) {
      if (options?.signal?.aborted) throw createAbortError(options.signal);
      throw new SearchProviderError(
        this.name,
        `Network error during Tavily search: ${err instanceof Error ? err.message : String(err)}`,
        undefined,
        true,
      );
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new SearchAuthError(
          this.name,
          `Tavily search authentication failed (HTTP ${response.status})`,
        );
      }
      throw new SearchProviderError(
        this.name,
        `Tavily search API returned HTTP ${response.status}: ${response.statusText}`,
        response.status,
        response.status >= 500,
      );
    }

    const data = (await response.json()) as TavilySearchResponse;
    const results = data?.results;
    if (!Array.isArray(results)) {
      return [];
    }

    return results.map((item) => ({
      title: String(item.title ?? ''),
      url: String(item.url ?? ''),
      snippet: String(item.content ?? ''),
      publishedDate: item.published_date ? String(item.published_date) : undefined,
    }));
  }
}

export class SerperSearchProvider implements ISearchProvider {
  readonly name = 'serper';
  private apiKey?: string;
  private defaultTimeoutMs: number;
  private fetchFn: typeof fetch;

  constructor(options: BaseSearchOptions = {}) {
    this.apiKey = options.apiKey;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15000;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  private resolveApiKey(): string {
    const key = this.apiKey ?? process.env['SERPER_API_KEY'];
    if (!key) {
      throw new SearchAuthError(
        this.name,
        'SERPER_API_KEY is not configured in options or environment variables.',
      );
    }
    return key;
  }

  async search(
    query: string,
    maxResults: number = 5,
    options?: SearchRequestOptions,
  ): Promise<ISearchProviderResult[]> {
    if (options?.signal?.aborted) throw createAbortError(options.signal);
    const key = this.resolveApiKey();
    const count = Math.max(1, Math.min(maxResults, 20));
    const url = 'https://google.serper.dev/search';

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-KEY': key,
        },
        body: JSON.stringify({
          q: query,
          num: count,
        }),
        signal: combineRequestSignal(options?.timeoutMs ?? this.defaultTimeoutMs, options?.signal),
      });
    } catch (err: unknown) {
      if (options?.signal?.aborted) throw createAbortError(options.signal);
      throw new SearchProviderError(
        this.name,
        `Network error during Serper search: ${err instanceof Error ? err.message : String(err)}`,
        undefined,
        true,
      );
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new SearchAuthError(
          this.name,
          `Serper search authentication failed (HTTP ${response.status})`,
        );
      }
      throw new SearchProviderError(
        this.name,
        `Serper search API returned HTTP ${response.status}: ${response.statusText}`,
        response.status,
        response.status >= 500,
      );
    }

    const data = (await response.json()) as SerperSearchResponse;
    const results = data?.organic;
    if (!Array.isArray(results)) {
      return [];
    }

    return results.map((item) => ({
      title: String(item.title ?? ''),
      url: String(item.link ?? ''),
      snippet: String(item.snippet ?? ''),
      publishedDate: item.date ? String(item.date) : undefined,
    }));
  }
}

export interface CreateSearchProviderOptions extends BaseSearchOptions {
  provider?: 'brave' | 'tavily' | 'serper';
}

export function createSearchProvider(options: CreateSearchProviderOptions = {}): ISearchProvider {
  if (options.provider === 'brave') {
    return new BraveSearchProvider(options);
  }
  if (options.provider === 'tavily') {
    return new TavilySearchProvider(options);
  }
  if (options.provider === 'serper') {
    return new SerperSearchProvider(options);
  }

  // Auto-detect based on available environment variables
  if (process.env['BRAVE_SEARCH_API_KEY']) {
    return new BraveSearchProvider(options);
  }
  if (process.env['TAVILY_API_KEY']) {
    return new TavilySearchProvider(options);
  }
  if (process.env['SERPER_API_KEY']) {
    return new SerperSearchProvider(options);
  }

  // Default to Brave
  return new BraveSearchProvider(options);
}
