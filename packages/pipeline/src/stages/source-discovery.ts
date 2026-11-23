import type {
  AtomicClaim,
  DiscoveredSourceCandidate,
  ISourceDiscoverer,
  SourceDiscoveryInput,
  SourceDiscoveryOutput,
} from '@ghostwriter/core';
import type { ILLMProvider, ISearchProvider } from '@ghostwriter/providers';
import { SearchAuthError, validateUrlForSsrf } from '@ghostwriter/providers';

interface QueryGenResponse {
  queries: string[];
}

export class SourceDiscoveryStage implements ISourceDiscoverer {
  constructor(
    private llmProvider: ILLMProvider,
    private searchProvider: ISearchProvider,
  ) {}

  async executeStage(input: SourceDiscoveryInput): Promise<SourceDiscoveryOutput> {
    const candidates: DiscoveredSourceCandidate[] = [];
    const maxPerClaim = input.maxCandidatesPerClaim ?? 5;

    for (const claim of input.claims) {
      const prompt = `You are an investigative search strategist.
Given the following factual claim:
"${claim.claimText}"

Generate 1 to 2 targeted, neutral web search queries to find official records, primary sources, or factual reporting.`;

      const schemaDescription = `{
  "queries": ["string (concise search query)"]
}`;

      let queries: string[] = [];
      try {
        const res = await this.llmProvider.generateStructured<QueryGenResponse>(
          prompt,
          schemaDescription,
          { temperature: 0 },
        );
        queries =
          res.queries?.filter((q: string) => typeof q === 'string' && q.trim().length > 0) ?? [];
      } catch {
        // Fallback: use claim text directly as search query
        queries = [claim.claimText.slice(0, 100)];
      }

      if (queries.length === 0) {
        queries = [claim.claimText.slice(0, 100)];
      }

      let claimCandidateCount = 0;
      for (const query of queries) {
        if (claimCandidateCount >= maxPerClaim) break;

        try {
          const searchResults = await this.searchProvider.search(query, maxPerClaim);
          for (let i = 0; i < searchResults.length; i++) {
            if (claimCandidateCount >= maxPerClaim) break;
            const res = searchResults[i]!;

            // Strict SSRF guard check on discovered candidate URL
            const ssrfCheck = validateUrlForSsrf(res.url);
            if (!ssrfCheck.isSafe) {
              continue;
            }

            candidates.push({
              id: crypto.randomUUID(),
              claimId: claim.id,
              queryUsed: query,
              candidateUrl: res.url,
              searchEngineRank: i + 1,
              snippet: res.snippet || '',
              discoveredAt: new Date().toISOString(),
              origin: 'EXTERNAL_UNTRUSTED',
            });
            claimCandidateCount++;
          }
        } catch (err: unknown) {
          if (err instanceof SearchAuthError) {
            throw err;
          }
          // If search fails for this query, log and continue
          console.warn(`Search failed for query "${query}":`, (err as Error).message);
        }
      }
    }

    return { candidates };
  }

  async discoverSources(claims: AtomicClaim[]): Promise<string[]> {
    const res = await this.executeStage({
      claimIds: claims.map((c) => c.id),
      claims,
      maxCandidatesPerClaim: 5,
    });
    return res.candidates.map((c) => c.candidateUrl);
  }
}
