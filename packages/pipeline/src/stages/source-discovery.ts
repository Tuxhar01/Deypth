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

    // Contextual query generation for document/statement framing (missing denominators, qualifiers, baselines)
    if (input.statement && input.statement.trim().length > 0) {
      const maxContextual = input.maxContextualQueries ?? 3;
      const contextPrompt = `You are an investigative search strategist evaluating the completeness and framing of a statement.
Given the overall statement being investigated:
"${input.statement}"

Identify vital missing contextual dimensions needed to assess if the statement conveys a materially misleading impression:
1. Denominators & Totals: If the statement cites a specific count, rate, percentage, or capacity (e.g. equipment, casualties, budget, votes), search for the total population, total capacity, or base denominator.
2. Regulatory & Standard Baselines: If the statement asserts compliance, excess, or comparison against a rule, search for the underlying regulation, rule definitions, or established standard.
3. Practical & Operational Demand: Search for the real-world scale, operational requirement, total people affected, or practical evacuation/service capacity.

Generate up to ${maxContextual} targeted, neutral web search queries specifically seeking these missing baselines, comparative quantities, and qualifiers.`;

      const schemaDescription = `{
  "queries": ["string (concise search query)"]
}`;

      let contextualQueries: string[] = [];
      try {
        const res = await this.llmProvider.generateStructured<QueryGenResponse>(
          contextPrompt,
          schemaDescription,
          { temperature: 0 },
        );
        contextualQueries =
          res.queries?.filter((q: string) => typeof q === 'string' && q.trim().length > 0) ?? [];
      } catch {
        contextualQueries = [];
      }

      contextualQueries = contextualQueries.slice(0, maxContextual);
      const maxCandidatesPerContextQuery = 2;

      for (const query of contextualQueries) {
        try {
          const searchResults = await this.searchProvider.search(
            query,
            maxCandidatesPerContextQuery,
          );
          for (let i = 0; i < searchResults.length; i++) {
            if (i >= maxCandidatesPerContextQuery) break;
            const res = searchResults[i]!;

            // Strict SSRF guard check on discovered candidate URL
            const ssrfCheck = validateUrlForSsrf(res.url);
            if (!ssrfCheck.isSafe) {
              continue;
            }

            candidates.push({
              id: crypto.randomUUID(),
              queryUsed: query,
              candidateUrl: res.url,
              searchEngineRank: i + 1,
              snippet: res.snippet || '',
              discoveredAt: new Date().toISOString(),
              origin: 'EXTERNAL_UNTRUSTED',
              isContextual: true,
            });
          }
        } catch (err: unknown) {
          if (err instanceof SearchAuthError) {
            throw err;
          }
          console.warn(`Contextual search failed for query "${query}":`, (err as Error).message);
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
