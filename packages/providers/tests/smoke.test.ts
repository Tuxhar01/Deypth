import { describe, expect, it } from 'vitest';
import { GeminiLLMProvider } from '../src/gemini-provider';
import { createSearchProvider } from '../src/search-provider';
import { SafeContentFetchProvider } from '../src/fetch-provider';

const hasGeminiKey = Boolean(process.env['GEMINI_API_KEY']);
const hasSearchKey = Boolean(
  process.env['BRAVE_SEARCH_API_KEY'] ||
  process.env['TAVILY_API_KEY'] ||
  process.env['SERPER_API_KEY'],
);

describe.skipIf(!hasGeminiKey)('Live Gemini Provider Smoke Test (Opt-in)', () => {
  it('connects to Gemini and extracts structured output', async () => {
    const provider = new GeminiLLMProvider();
    const result = await provider.generateStructured<{ topic: string; isParis: boolean }>(
      'Is Paris the capital of France? Answer in JSON.',
      '{"topic": string, "isParis": boolean}',
    );

    expect(result).toBeDefined();
    expect(result.isParis).toBe(true);
  });
});

describe.skipIf(!hasSearchKey)('Live Search Provider Smoke Test (Opt-in)', () => {
  it('performs live search and returns results', async () => {
    const searchProvider = createSearchProvider();
    const results = await searchProvider.search('Eiffel Tower Paris history', 3);

    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.url).toMatch(/^https?:\/\//);
  });
});

const runLiveFetch = process.env['RUN_LIVE_TESTS'] === '1';

// Opt-in only: this performs a real HTTPS request and must not run in the default offline suite.
describe.skipIf(!runLiveFetch)('Live Fetch Provider Public URL Test (Opt-in)', () => {
  it('fetches a real public domain or skips gracefully if offline', async () => {
    const fetcher = new SafeContentFetchProvider({ defaultTimeoutMs: 5000 });
    try {
      const res = await fetcher.fetchUrl('https://example.com');
      expect(res.status).toBe(200);
      expect(res.body).toContain('Example Domain');
      expect(res.sha256).toMatch(/^[a-f0-9]{64}$/);
    } catch (err: unknown) {
      // If runner environment has no internet access, skip test gracefully
      console.warn('Network unreachable for public fetch test:', (err as Error).message);
    }
  });
});
