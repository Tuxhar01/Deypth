import { z } from 'zod';

export const ProviderModelConfigSchema = z.object({
  model: z.string().optional(),
  temperature: z.number().min(0).max(1).optional(),
  timeoutMs: z.number().int().positive().optional(),
  maxTokens: z.number().int().positive().optional(),
  systemInstruction: z.string().optional(),
  /** Task class. A provider router requires it and fails closed without it. */
  task: z
    .enum(['CLAIM_EXTRACTION', 'QUERY_GENERATION', 'COMPARISON', 'FRAMING', 'ALIGNMENT'])
    .optional(),
  /** Exact prompt version. A qualification applies to one model and one prompt version. */
  promptVersion: z.string().optional(),
  /** Confidential content may only use routes with a verified data policy. */
  confidentiality: z.enum(['PUBLIC_CONTENT', 'CONFIDENTIAL']).optional(),
  /** Zod schema validated by a router. A failing output gets one counted repair attempt. */
  outputSchema: z
    .custom<{ safeParse: (v: unknown) => { success: boolean; data?: unknown; error?: unknown } }>(
      (v) => typeof v === 'object' && v !== null && 'safeParse' in v,
    )
    .optional(),
  /** Rough prompt size in characters, used for capability-aware routing and token estimates. */
  promptChars: z.number().int().nonnegative().optional(),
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
  /**
   * Confidential queries may only go to search vendors with a verified data policy. A query derived
   * from a draft is a disclosure to the vendor. Absent means public content.
   */
  confidentiality?: 'PUBLIC_CONTENT' | 'CONFIDENTIAL';
  /**
   * A follow-up search (authoritative recovery, corroboration) that should try a different search
   * index first, because the first index already returned no qualifying source. A router with two
   * or more providers starts from the second; a single provider ignores it. It never adds a search.
   */
  preferAlternateIndex?: boolean;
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
