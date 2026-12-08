import { LLM_TASKS } from '../llm-task-config';
import type {
  AtomicClaim,
  DiscoveredSourceCandidate,
  ISourceDiscoverer,
  SourceDiscoveryInput,
  SourceDiscoveryMetrics,
  SourceDiscoveryOutput,
} from '@ghostwriter/core';
import type { ILLMProvider, ISearchProvider, ISearchProviderResult } from '@ghostwriter/providers';
import {
  classifyProviderFailure,
  SearchAuthError,
  validateUrlForSsrf,
} from '@ghostwriter/providers';
import { normalizeUrl } from './evidence-collection';
import { classifyUrlTrustTier, isAuthoritativeTrustTier } from './source-quality-analysis';
import { fenceUntrusted, UNTRUSTED_CONTENT_NOTICE } from '../prompt-safety';
import { resolveSearchWidth, scheduleCandidates } from '../retrieval-scheduling';

export interface SourceDiscoveryRuntimeOptions {
  /** Cancels in-flight searches and stops further work. */
  signal?: AbortSignal;
  /**
   * End of the discovery window (epoch ms). No new search or query-generation call starts after it.
   * Work already collected is kept. Bounded recovery also requires time remaining before it.
   */
  deadlineEpochMs?: number;
  maxRecoveryQueriesTotal?: number;
}

/** Upper bound for one search request. The effective timeout is also clamped to the stage window. */
export const SEARCH_REQUEST_TIMEOUT_CAP_MS = 15000;

/** Minimum time that must remain in the discovery window for a recovery search to start. */
export const RECOVERY_MIN_REMAINING_MS = 10000;

interface QueryGenResponse {
  queries: string[];
}

interface BatchQueryGenResponse {
  claims?: Array<{
    claimId?: string;
    queries?: string[];
  }>;
}

export function createEmptyDiscoveryMetrics(): SourceDiscoveryMetrics {
  return {
    searchesAttempted: 0,
    searchesSucceeded: 0,
    searchesFailed: 0,
    searchesSkippedForDeadline: 0,
    searchesCancelled: 0,
    queryGenerationFailures: 0,
    recoveryQueriesAttempted: 0,
    recoveryQueriesSucceeded: 0,
    recoveryCandidatesAdded: 0,
    recoverySuppressedForDeadline: 0,
    candidatesDiscovered: 0,
    reserveCandidatesHeld: 0,
  };
}

export class SourceDiscoveryStage implements ISourceDiscoverer {
  constructor(
    private llmProvider: ILLMProvider,
    private searchProvider: ISearchProvider,
  ) {}

  private assertNotAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
      const abortErr = new Error('Source discovery execution aborted due to cancellation.');
      abortErr.name = 'InvestigationDeadlineExceededError';
      throw abortErr;
    }
  }

  private isPastDeadline(runtimeOptions?: SourceDiscoveryRuntimeOptions): boolean {
    return (
      runtimeOptions?.deadlineEpochMs !== undefined && Date.now() >= runtimeOptions.deadlineEpochMs
    );
  }

  /**
   * Runs one search with cancellation, deadline gating and outcome accounting.
   * Returns null when the search was skipped or failed so the caller keeps the work it has.
   * Authentication errors are fatal. Cancellation propagates through `assertNotAborted`.
   */
  private async guardedSearch(
    query: string,
    maxResults: number,
    runtimeOptions: SourceDiscoveryRuntimeOptions | undefined,
    metrics: SourceDiscoveryMetrics,
    extra: { preferAlternateIndex?: boolean } = {},
  ): Promise<ISearchProviderResult[] | null> {
    this.assertNotAborted(runtimeOptions?.signal);
    if (this.isPastDeadline(runtimeOptions)) {
      metrics.searchesSkippedForDeadline++;
      return null;
    }

    metrics.searchesAttempted++;
    try {
      // A search may not outlive the discovery window it belongs to.
      const windowMs =
        runtimeOptions?.deadlineEpochMs !== undefined
          ? runtimeOptions.deadlineEpochMs - Date.now()
          : undefined;
      const results = await this.searchProvider.search(query, maxResults, {
        signal: runtimeOptions?.signal,
        timeoutMs: Math.max(
          1000,
          Math.min(SEARCH_REQUEST_TIMEOUT_CAP_MS, windowMs ?? SEARCH_REQUEST_TIMEOUT_CAP_MS),
        ),
        ...(extra.preferAlternateIndex ? { preferAlternateIndex: true } : {}),
      });
      metrics.searchesSucceeded++;
      return results;
    } catch (err: unknown) {
      if (err instanceof SearchAuthError) {
        throw err;
      }
      this.assertNotAborted(runtimeOptions?.signal);
      const category = classifyProviderFailure(err);
      if (category === 'CANCELLED' || category === 'DEADLINE_EXHAUSTED') {
        metrics.searchesCancelled++;
      } else {
        metrics.searchesFailed++;
      }
      // Category only: provider messages and queries can contain user text.
      console.warn(
        JSON.stringify({ level: 'WARN', event: 'SEARCH_FAILED', category, stage: 'DISCOVERY' }),
      );
      return null;
    }
  }

  async executeStage(
    input: SourceDiscoveryInput,
    runtimeOptions?: SourceDiscoveryRuntimeOptions,
  ): Promise<SourceDiscoveryOutput> {
    const candidates: DiscoveredSourceCandidate[] = [];
    const metrics = createEmptyDiscoveryMetrics();
    const maxPerClaim = input.maxCandidatesPerClaim ?? 5;
    const searchWidth = resolveSearchWidth(maxPerClaim);
    const reserveCandidates: DiscoveredSourceCandidate[] = [];
    const maxRecoveryTotal = runtimeOptions?.maxRecoveryQueriesTotal ?? 2;
    let recoveryQueriesExecuted = 0;

    // 1. Batch query generation across all input claims in a single LLM request
    const claimQueriesMap = new Map<string, string[]>();

    if (input.claims.length > 0) {
      this.assertNotAborted(runtimeOptions?.signal);
      const prompt = `You are an investigative search strategist.
${UNTRUSTED_CONTENT_NOTICE}

Given the following factual claims extracted from a statement:
${input.claims.map((c, i) => `[Claim ${i + 1} - ID: ${c.id}]\n"${c.claimText}"`).join('\n\n')}

For each claim, generate up to 2 targeted, neutral web search queries to find official records, primary sources, or factual reporting:
1. Direct Verification Query: A targeted search query verifying the asserted claim.
2. Neutral / Contradiction-Oriented Entity-Property Query: A neutral inquiry on the subject entity's core property (e.g., location, date, quantity, membership, or official status) without embedding unverified or potentially false claim premises, enabling discovery of authoritative ground truth regardless of whether the claim is true or false (e.g., for "Landmark X is located in City Y", generate "Landmark X official location" or "where is Landmark X located").
Respond with the exact claimId for each claim.`;

      const schemaDescription = `{
  "claims": [
    {
      "claimId": "string (the exact claimId provided in the prompt)",
      "queries": ["string (concise search query)"]
    }
  ]
}`;

      if (this.isPastDeadline(runtimeOptions)) {
        // The window for discovery is over. Fall back to deterministic claim-text queries.
        metrics.queryGenerationFailures++;
      } else {
        try {
          const res = await this.llmProvider.generateStructured<BatchQueryGenResponse>(
            prompt,
            schemaDescription,
            { temperature: 0, ...LLM_TASKS.queryGeneration },
          );

          if (res.claims && Array.isArray(res.claims)) {
            for (const item of res.claims) {
              if (item && typeof item.claimId === 'string' && Array.isArray(item.queries)) {
                const cleanQueries = item.queries
                  .filter((q) => typeof q === 'string' && q.trim().length > 0)
                  .map((q) => q.trim());
                if (cleanQueries.length > 0) {
                  claimQueriesMap.set(item.claimId, cleanQueries);
                }
              }
            }
          }
        } catch (err) {
          this.assertNotAborted(runtimeOptions?.signal);
          metrics.queryGenerationFailures++;
          console.warn(
            JSON.stringify({
              level: 'WARN',
              event: 'QUERY_GENERATION_FALLBACK',
              category: classifyProviderFailure(err),
            }),
          );
        }
      }

      // Assign queries to each claim, executing fair-share search across queries and bounded authoritative recovery
      for (const claim of input.claims) {
        this.assertNotAborted(runtimeOptions?.signal);
        const hasStructuredQueries = claimQueriesMap.has(claim.id);
        let queries = claimQueriesMap.get(claim.id);
        if (!queries || queries.length === 0) {
          queries = [claim.claimText.slice(0, 100)];
          claimQueriesMap.set(claim.id, queries);
        }

        const targetQueries = queries.filter((q) => q && q.trim().length > 0);
        const initialQueries = targetQueries.slice(0, 2);

        // Execute initial queries for this claim
        const perQueryResults: Array<{ query: string; results: ISearchProviderResult[] }> = [];
        for (const query of initialQueries) {
          const searchResults = await this.guardedSearch(
            query,
            searchWidth,
            runtimeOptions,
            metrics,
          );
          if (searchResults) {
            perQueryResults.push({ query, results: searchResults });
          }
        }

        // Interleave results fairly across queries, deduplicating URLs. URL paths are
        // case-sensitive, so only the scheme and host are normalized. The whole pool is then
        // scheduled by authority and domain diversity; what does not fit is kept as reserve.
        const pool: DiscoveredSourceCandidate[] = [];
        const seenUrls = new Set<string>();

        const maxRank = Math.max(0, ...perQueryResults.map((p) => p.results.length));
        for (let rank = 0; rank < maxRank; rank++) {
          for (const { query, results } of perQueryResults) {
            if (rank < results.length) {
              const res = results[rank]!;
              const normUrl = normalizeUrl(res.url);
              if (seenUrls.has(normUrl)) {
                continue;
              }
              const ssrfCheck = validateUrlForSsrf(res.url);
              if (!ssrfCheck.isSafe) {
                continue;
              }
              seenUrls.add(normUrl);
              pool.push({
                id: crypto.randomUUID(),
                claimId: claim.id,
                queryUsed: query,
                candidateUrl: res.url,
                searchEngineRank: rank + 1,
                snippet: res.snippet || '',
                discoveredAt: new Date().toISOString(),
                origin: 'EXTERNAL_UNTRUSTED',
              });
            }
          }
        }
        const scheduled = scheduleCandidates(pool, maxPerClaim, { claimText: claim.claimText });
        const claimCandidates: DiscoveredSourceCandidate[] = scheduled.selected;
        const claimReserve: DiscoveredSourceCandidate[] = scheduled.reserve;
        // Bounded authoritative recovery:
        // If initial retrieval yielded zero authoritative sources for this claim, execute at most
        // 1 bounded de-anchored query for official registry/institutional records when the
        // discovery window and the global cap allow. Recovery never calls the model.
        const hasAuthoritative = claimCandidates.some((c) =>
          isAuthoritativeTrustTier(classifyUrlTrustTier(c.candidateUrl).trustTier),
        );
        const remainingMs = runtimeOptions?.deadlineEpochMs
          ? runtimeOptions.deadlineEpochMs - Date.now()
          : Infinity;
        const wantsRecovery =
          !hasAuthoritative &&
          hasStructuredQueries &&
          !runtimeOptions?.signal?.aborted &&
          recoveryQueriesExecuted < maxRecoveryTotal;
        const canRunRecovery = wantsRecovery && remainingMs > RECOVERY_MIN_REMAINING_MS;
        if (wantsRecovery && !canRunRecovery) {
          metrics.recoverySuppressedForDeadline++;
        }

        if (canRunRecovery) {
          recoveryQueriesExecuted++;
          metrics.recoveryQueriesAttempted++;
          const recoveryBase = (targetQueries[1] || targetQueries[0] || claim.claimText)
            .replace(/["']/g, '')
            .trim();
          const recoveryQuery =
            targetQueries.length > 2
              ? targetQueries[2]!
              : `${recoveryBase.slice(0, 70)} official records`;

          // The first index returned no authoritative candidate; ask another index first.
          const recoveryResults = await this.guardedSearch(
            recoveryQuery,
            searchWidth,
            runtimeOptions,
            metrics,
            { preferAlternateIndex: true },
          );
          if (recoveryResults) {
            metrics.recoveryQueriesSucceeded++;
            let authoritativeAdded = 0;
            for (let i = 0; i < recoveryResults.length; i++) {
              const res = recoveryResults[i]!;
              const normUrl = normalizeUrl(res.url);
              if (seenUrls.has(normUrl)) {
                continue;
              }
              const ssrfCheck = validateUrlForSsrf(res.url);
              if (!ssrfCheck.isSafe) {
                continue;
              }
              const tier = classifyUrlTrustTier(res.url).trustTier;
              const isAuth = isAuthoritativeTrustTier(tier);

              if (isAuth || claimCandidates.length < maxPerClaim) {
                seenUrls.add(normUrl);
                const recoveryCandidate: DiscoveredSourceCandidate = {
                  id: crypto.randomUUID(),
                  claimId: claim.id,
                  queryUsed: recoveryQuery,
                  candidateUrl: res.url,
                  searchEngineRank: i + 1,
                  snippet: res.snippet || '',
                  discoveredAt: new Date().toISOString(),
                  origin: 'EXTERNAL_UNTRUSTED',
                };

                if (claimCandidates.length < maxPerClaim) {
                  claimCandidates.push(recoveryCandidate);
                  metrics.recoveryCandidatesAdded++;
                  if (isAuth) authoritativeAdded++;
                } else if (isAuth) {
                  // Replace lowest-credibility non-authoritative candidate with authoritative source
                  let replaceIdx = -1;
                  for (let j = claimCandidates.length - 1; j >= 0; j--) {
                    if (
                      !isAuthoritativeTrustTier(
                        classifyUrlTrustTier(claimCandidates[j]!.candidateUrl).trustTier,
                      )
                    ) {
                      replaceIdx = j;
                      break;
                    }
                  }
                  if (replaceIdx !== -1) {
                    claimCandidates[replaceIdx] = recoveryCandidate;
                    metrics.recoveryCandidatesAdded++;
                    authoritativeAdded++;
                  }
                }
                if (authoritativeAdded >= 2) {
                  break; // Bounded recovery secured up to 2 authoritative candidates
                }
              }
            }
          }
        }

        candidates.push(...claimCandidates);
        reserveCandidates.push(...claimReserve);
      }
    }

    // Contextual query generation for document/statement framing (missing denominators, qualifiers, baselines)
    if (input.statement && input.statement.trim().length > 0) {
      this.assertNotAborted(runtimeOptions?.signal);
      const maxContextual = input.maxContextualQueries ?? 3;
      const contextPrompt = `You are an investigative search strategist evaluating the completeness and framing of a statement.
${UNTRUSTED_CONTENT_NOTICE}

Given the overall statement being investigated:
${fenceUntrusted('SUBMITTED_STATEMENT', input.statement)}

Identify vital missing contextual dimensions needed to assess if the statement conveys a materially misleading impression:
1. Denominators & Totals: If the statement cites a specific count, rate, percentage, or capacity (e.g. equipment, casualties, budget, votes), search for the total population, total capacity, or base denominator.
2. Regulatory & Standard Baselines: If the statement asserts compliance, excess, or comparison against a rule, search for the underlying regulation, rule definitions, or established standard.
3. Practical & Operational Demand: Search for the real-world scale, operational requirement, total people affected, or practical evacuation/service capacity.

Generate up to ${maxContextual} targeted, neutral web search queries specifically seeking these missing baselines, comparative quantities, and qualifiers.`;

      const schemaDescription = `{
  "queries": ["string (concise search query)"]
}`;

      let contextualQueries: string[] = [];
      if (this.isPastDeadline(runtimeOptions)) {
        metrics.searchesSkippedForDeadline += Math.min(maxContextual, 1);
      } else {
        try {
          const res = await this.llmProvider.generateStructured<QueryGenResponse>(
            contextPrompt,
            schemaDescription,
            { temperature: 0, ...LLM_TASKS.contextualQueryGeneration },
          );
          contextualQueries =
            res.queries?.filter((q: string) => typeof q === 'string' && q.trim().length > 0) ?? [];
        } catch {
          this.assertNotAborted(runtimeOptions?.signal);
          metrics.queryGenerationFailures++;
          contextualQueries = [];
        }
      }

      contextualQueries = contextualQueries.slice(0, maxContextual);
      const maxCandidatesPerContextQuery = 2;

      for (const query of contextualQueries) {
        const searchResults = await this.guardedSearch(
          query,
          maxCandidatesPerContextQuery,
          runtimeOptions,
          metrics,
        );
        if (!searchResults) continue;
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
      }
    }

    metrics.candidatesDiscovered = candidates.length;
    metrics.reserveCandidatesHeld = reserveCandidates.length;
    return { candidates, reserveCandidates, metrics };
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
