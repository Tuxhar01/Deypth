import { ConfidentialityBlockedError, SearchAuthError, SearchProviderError } from '../errors';
import { classifyProviderFailure } from '../failure-classification';
import type { ISearchProvider, ISearchProviderResult, SearchRequestOptions } from '../interfaces';
import type { CircuitBreaker } from './circuit-breaker';
import { isConfidentialRouteEligible, type ConfidentialityMetadata } from './confidentiality';

export interface SearchEndpoint {
  id: string;
  provider: ISearchProvider;
  breaker: CircuitBreaker;
  isConfigured: () => boolean;
  /** Search vendors see queries. Unknown policy is not confidential-eligible. */
  confidentiality?: ConfidentialityMetadata;
  /** Optional monthly request cap. The router stops using the endpoint at the cap, it never goes over. */
  monthlyLimit?: number;
}

export interface SearchRoutingTelemetry {
  searches: number;
  failovers: number;
  exhausted: number;
  attemptsByProvider: Record<string, number>;
  failuresByProvider: Record<string, number>;
  /** Follow-up searches that started from the alternate index. */
  alternateIndexSearches: number;
}

export interface SearchRouterOptions {
  endpoints: SearchEndpoint[];
  confidentialRoutingEnabled?: boolean;
  /** Maximum providers tried for one search. Default 3. */
  maxProvidersPerSearch?: number;
  /** Floor below which a failover attempt is not started, in ms. Default 1000. */
  minAttemptWindowMs?: number;
  now?: () => number;
}

const AUTH_COOLDOWN_MS = 10 * 60_000;
const FAILURE_COOLDOWN_MS = 60_000;

/**
 * Bounded failover across search providers. One search is one logical request: it tries each
 * configured provider at most once, in order, within the time the caller allowed. Cancellation
 * stops it at once. Nothing but counts and provider ids is recorded.
 */
export class SearchRouter implements ISearchProvider {
  readonly name = 'search-router';
  private readonly endpoints: SearchEndpoint[];
  private readonly confidentialEnabled: boolean;
  private readonly maxProviders: number;
  private readonly minWindow: number;
  private readonly now: () => number;
  private monthKey = '';
  private monthlyCounts = new Map<string, number>();
  private stats = {
    searches: 0,
    failovers: 0,
    exhausted: 0,
    attemptsByProvider: {} as Record<string, number>,
    failuresByProvider: {} as Record<string, number>,
    alternateIndexSearches: 0,
  };

  constructor(options: SearchRouterOptions) {
    this.endpoints = options.endpoints;
    this.confidentialEnabled = options.confidentialRoutingEnabled ?? false;
    this.maxProviders = Math.max(1, options.maxProvidersPerSearch ?? 3);
    this.minWindow = Math.max(0, options.minAttemptWindowMs ?? 1000);
    this.now = options.now ?? Date.now;
  }

  getTelemetry(): SearchRoutingTelemetry {
    return {
      ...this.stats,
      attemptsByProvider: { ...this.stats.attemptsByProvider },
      failuresByProvider: { ...this.stats.failuresByProvider },
    };
  }

  private underMonthlyLimit(endpoint: SearchEndpoint): boolean {
    if (endpoint.monthlyLimit === undefined) return true;
    const key = new Date(this.now()).toISOString().slice(0, 7);
    if (key !== this.monthKey) {
      this.monthKey = key;
      this.monthlyCounts.clear();
    }
    return (this.monthlyCounts.get(endpoint.id) ?? 0) < endpoint.monthlyLimit;
  }

  async search(
    query: string,
    maxResults?: number,
    options?: SearchRequestOptions,
  ): Promise<ISearchProviderResult[]> {
    let chain = this.endpoints.filter((e) => e.isConfigured());
    // Index diversity for follow-up searches: start from the next provider, keep the rest as failover.
    if (options?.preferAlternateIndex && chain.length > 1) {
      chain = [...chain.slice(1), chain[0]!];
      this.stats.alternateIndexSearches++;
    }
    if (options?.confidentiality === 'CONFIDENTIAL') {
      chain = chain.filter((e) =>
        isConfidentialRouteEligible(e.confidentiality, this.confidentialEnabled),
      );
      if (chain.length === 0) throw new ConfidentialityBlockedError();
    }
    if (chain.length === 0) {
      throw new SearchProviderError(
        'search-router',
        'No search provider is configured',
        undefined,
        false,
      );
    }

    this.stats.searches++;
    const started = this.now();
    const budgetMs = options?.timeoutMs;
    let tried = 0;
    let authFailures = 0;

    for (const endpoint of chain) {
      if (tried >= this.maxProviders) break;
      if (options?.signal?.aborted) {
        const err = new Error('Search cancelled');
        err.name = 'AbortError';
        throw err;
      }
      if (!this.underMonthlyLimit(endpoint) || !endpoint.breaker.tryAcquire()) continue;

      let remaining: number | undefined;
      if (budgetMs !== undefined) {
        remaining = budgetMs - (this.now() - started);
        if (tried > 0 && remaining < this.minWindow) {
          endpoint.breaker.releaseProbe();
          break;
        }
      }

      if (tried > 0) this.stats.failovers++;
      tried++;
      this.stats.attemptsByProvider[endpoint.id] =
        (this.stats.attemptsByProvider[endpoint.id] ?? 0) + 1;
      if (endpoint.monthlyLimit !== undefined) {
        this.monthlyCounts.set(endpoint.id, (this.monthlyCounts.get(endpoint.id) ?? 0) + 1);
      }

      try {
        const results = await endpoint.provider.search(query, maxResults, {
          ...options,
          ...(remaining !== undefined ? { timeoutMs: Math.max(1, Math.floor(remaining)) } : {}),
        });
        endpoint.breaker.recordSuccess();
        return results;
      } catch (err) {
        const category = classifyProviderFailure(err);
        if (category === 'CANCELLED' || options?.signal?.aborted) {
          endpoint.breaker.releaseProbe();
          throw err;
        }
        this.stats.failuresByProvider[endpoint.id] =
          (this.stats.failuresByProvider[endpoint.id] ?? 0) + 1;
        if (err instanceof SearchAuthError || category === 'AUTHENTICATION') {
          authFailures++;
          endpoint.breaker.trip(AUTH_COOLDOWN_MS);
        } else {
          endpoint.breaker.recordFailure(FAILURE_COOLDOWN_MS);
        }
      }
    }

    this.stats.exhausted++;
    if (tried > 0 && authFailures === tried) {
      throw new SearchAuthError('search-router');
    }
    throw new SearchProviderError(
      'search-router',
      tried === 0 ? 'No search provider is currently available' : 'All search providers failed',
      undefined,
      true,
    );
  }
}
