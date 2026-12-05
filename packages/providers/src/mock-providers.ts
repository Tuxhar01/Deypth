import { createHash } from 'node:crypto';
import type {
  IContentFetchProvider,
  IFetchedContent,
  ILLMProvider,
  ISearchProvider,
  ISearchProviderResult,
  FetchRequestOptions,
  ProviderModelConfig,
  SearchRequestOptions,
} from './interfaces';

export interface RecordedLLMCall {
  type: 'text' | 'structured';
  prompt: string;
  schemaDescription?: string;
  config?: ProviderModelConfig;
  timestamp: string;
}

export class MockLLMProvider implements ILLMProvider {
  readonly name = 'mock-llm';
  public textResponses: string[] = [];
  public structuredResponses: unknown[] = [];
  public textHandler?: (prompt: string, config?: ProviderModelConfig) => Promise<string> | string;
  public structuredHandler?: (
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ) => Promise<unknown> | unknown;
  public recordedCalls: RecordedLLMCall[] = [];

  constructor(
    options: {
      textResponses?: string[];
      structuredResponses?: unknown[];
      textHandler?: (prompt: string, config?: ProviderModelConfig) => Promise<string> | string;
      structuredHandler?: (
        prompt: string,
        schemaDescription: string,
        config?: ProviderModelConfig,
      ) => Promise<unknown> | unknown;
    } = {},
  ) {
    if (options.textResponses) this.textResponses = [...options.textResponses];
    if (options.structuredResponses) this.structuredResponses = [...options.structuredResponses];
    this.textHandler = options.textHandler;
    this.structuredHandler = options.structuredHandler;
  }

  async generateText(prompt: string, config?: ProviderModelConfig): Promise<string> {
    this.recordedCalls.push({
      type: 'text',
      prompt,
      config,
      timestamp: new Date().toISOString(),
    });

    if (this.textHandler) {
      return await this.textHandler(prompt, config);
    }

    if (this.textResponses.length > 0) {
      return this.textResponses.shift()!;
    }

    return 'Default mock text response';
  }

  async generateStructured<T>(
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    this.recordedCalls.push({
      type: 'structured',
      prompt,
      schemaDescription,
      config,
      timestamp: new Date().toISOString(),
    });

    if (this.structuredHandler) {
      return (await this.structuredHandler(prompt, schemaDescription, config)) as T;
    }

    if (this.structuredResponses.length > 0) {
      return this.structuredResponses.shift() as T;
    }

    return {} as T;
  }
}

export interface RecordedSearchQuery {
  query: string;
  maxResults?: number;
  options?: SearchRequestOptions;
  timestamp: string;
}

export class MockSearchProvider implements ISearchProvider {
  readonly name = 'mock-search';
  public queryMap = new Map<string, ISearchProviderResult[]>();
  public defaultResults: ISearchProviderResult[] = [];
  public searchHandler?: (
    query: string,
    maxResults?: number,
  ) => Promise<ISearchProviderResult[]> | ISearchProviderResult[];
  public recordedQueries: RecordedSearchQuery[] = [];

  constructor(
    options: {
      queryMap?: Record<string, ISearchProviderResult[]>;
      defaultResults?: ISearchProviderResult[];
      searchHandler?: (
        query: string,
        maxResults?: number,
      ) => Promise<ISearchProviderResult[]> | ISearchProviderResult[];
    } = {},
  ) {
    if (options.queryMap) {
      for (const [k, v] of Object.entries(options.queryMap)) {
        this.queryMap.set(k.toLowerCase(), v);
      }
    }
    if (options.defaultResults) this.defaultResults = [...options.defaultResults];
    this.searchHandler = options.searchHandler;
  }

  async search(
    query: string,
    maxResults?: number,
    options?: SearchRequestOptions,
  ): Promise<ISearchProviderResult[]> {
    this.recordedQueries.push({
      options,
      query,
      maxResults,
      timestamp: new Date().toISOString(),
    });

    if (this.searchHandler) {
      return await this.searchHandler(query, maxResults);
    }

    const lower = query.toLowerCase();
    for (const [key, results] of this.queryMap.entries()) {
      if (lower.includes(key) || key.includes(lower)) {
        return maxResults ? results.slice(0, maxResults) : results;
      }
    }

    return maxResults ? this.defaultResults.slice(0, maxResults) : this.defaultResults;
  }
}

export interface RecordedFetch {
  options?: FetchRequestOptions;
  url: string;
  timeoutMs?: number;
  timestamp: string;
}

export class MockContentFetchProvider implements IContentFetchProvider {
  readonly name = 'mock-fetch';
  public urlMap = new Map<string, Partial<IFetchedContent> | Error>();
  public recordedFetches: RecordedFetch[] = [];
  public fetchHandler?: (
    url: string,
    timeoutMs?: number,
  ) => Promise<IFetchedContent> | IFetchedContent;

  constructor(
    options: {
      urlMap?: Record<string, Partial<IFetchedContent> | Error>;
      fetchHandler?: (
        url: string,
        timeoutMs?: number,
      ) => Promise<IFetchedContent> | IFetchedContent;
    } = {},
  ) {
    if (options.urlMap) {
      for (const [k, v] of Object.entries(options.urlMap)) {
        this.urlMap.set(k, v);
      }
    }
    this.fetchHandler = options.fetchHandler;
  }

  async fetchUrl(
    url: string,
    timeoutMs?: number,
    options?: FetchRequestOptions,
  ): Promise<IFetchedContent> {
    this.recordedFetches.push({
      options,
      url,
      timeoutMs,
      timestamp: new Date().toISOString(),
    });

    if (this.fetchHandler) {
      return await this.fetchHandler(url, timeoutMs);
    }

    const entry = this.urlMap.get(url);
    if (entry instanceof Error) {
      throw entry;
    }

    const body = entry?.body ?? 'Mock content body for ' + url;
    const sha256 = entry?.sha256 ?? createHash('sha256').update(body, 'utf8').digest('hex');
    const status = entry?.status ?? 200;
    const contentType = entry?.contentType ?? 'text/plain';
    const retrievedAt = entry?.retrievedAt ?? new Date().toISOString();

    return {
      url,
      status,
      contentType,
      body,
      sha256,
      retrievedAt,
    };
  }
}
