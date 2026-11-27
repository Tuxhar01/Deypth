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
