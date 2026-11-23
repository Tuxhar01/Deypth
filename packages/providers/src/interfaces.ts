import { z } from 'zod';

export const ProviderModelConfigSchema = z.object({
  model: z.string(),
  temperature: z.number().min(0).max(1).default(0),
  timeoutMs: z.number().int().positive().default(15000),
  maxTokens: z.number().int().positive().optional(),
});
export type ProviderModelConfig = z.infer<typeof ProviderModelConfigSchema>;

export interface ILLMProvider {
  name: string;
  generateText(prompt: string, config?: ProviderModelConfig): Promise<string>;
  generateStructured<T>(
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ): Promise<T>;
}

export interface ISearchProviderResult {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
}

export interface ISearchProvider {
  name: string;
  search(query: string, maxResults?: number): Promise<ISearchProviderResult[]>;
}

export interface IFetchedContent {
  url: string;
  status: number;
  contentType: string;
  body: string;
  sha256: string;
  retrievedAt: string;
}

export interface IContentFetchProvider {
  name: string;
  fetchUrl(url: string, timeoutMs?: number): Promise<IFetchedContent>;
}
