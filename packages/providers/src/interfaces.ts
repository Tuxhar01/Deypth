import { z } from 'zod';

export const ProviderModelConfigSchema = z.object({
  model: z.string().optional(),
  temperature: z.number().min(0).max(1).optional(),
  timeoutMs: z.number().int().positive().optional(),
  maxTokens: z.number().int().positive().optional(),
  systemInstruction: z.string().optional(),
  signal: z
    .custom<AbortSignal>((val) => typeof val === 'object' && val !== null && 'aborted' in val)
    .optional(),
});
export type ProviderModelConfig = z.input<typeof ProviderModelConfigSchema>;

export interface ILLMProvider {
  name: string;
  generateText(prompt: string, config?: ProviderModelConfig): Promise<string>;
  generateStructured<T>(
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ): Promise<T>;
  getModelProvenance?(): { requestedModel: string; actualModel: string };
}

export interface ISearchProviderResult {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
}

export interface SearchRequestOptions {
  /** Cancels the in-flight request. */
  signal?: AbortSignal;
  /** Overrides the provider default request timeout. */
  timeoutMs?: number;
}

export interface ISearchProvider {
  name: string;
  search(
    query: string,
    maxResults?: number,
    options?: SearchRequestOptions,
  ): Promise<ISearchProviderResult[]>;
}

export interface FetchedPageMetadata {
  /** Canonical URL declared by the page. A declaration, not proof of editorial dependence. */
  canonicalUrl?: string;
  /** Absolute http(s) URLs linked from the page, bounded. A link is not proof of dependence. */
  outboundLinkUrls?: string[];
}

export interface IFetchedContent {
  url: string;
  status: number;
  contentType: string;
  body: string;
  sha256: string;
  retrievedAt: string;
  pageMetadata?: FetchedPageMetadata;
}

export interface FetchRequestOptions {
  /** Cancels the fetch, including DNS resolution and any redirect hop. */
  signal?: AbortSignal;
  /** Absolute epoch deadline covering the whole redirect chain. */
  deadlineEpochMs?: number;
}

export interface IContentFetchProvider {
  name: string;
  fetchUrl(
    url: string,
    timeoutMs?: number,
    options?: FetchRequestOptions,
  ): Promise<IFetchedContent>;
}
