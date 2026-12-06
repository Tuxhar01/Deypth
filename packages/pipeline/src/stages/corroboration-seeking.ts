import type { PassageMode } from '../passage-selector';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  ClaimSourceComparisonMetrics,
  DiscoveredSourceCandidate,
  EvidenceSource,
} from '@ghostwriter/core';
import type {
  ILLMProvider,
  ISearchProvider,
  ProviderBudgetCoordinator,
} from '@ghostwriter/providers';
import { classifyProviderFailure, validateUrlForSsrf } from '@ghostwriter/providers';
import { assessFactualEvidence, type EvidenceItem } from '../policy/evidence-policy';
import { getRegisteredDomain } from '../policy/registered-domain';
import {
  buildCorroborationQuery,
  corroborationQueryBase,
  priorityOfUrl,
} from '../retrieval-scheduling';
import { ClaimSourceComparisonStage } from './claim-source-comparison';
import { normalizeUrl, type EvidenceCollectionStage } from './evidence-collection';
import { SourceQualityAnalysisStage } from './source-quality-analysis';

/** Corroboration search budget: one query per claim, two per investigation. */
export const MAX_CORROBORATION_CLAIMS = 2;
export const MAX_CORROBORATION_FETCHES_PER_CLAIM = 2;
/** Minimum wall-clock time (non-framing share) needed to attempt search, fetch and comparison. */
export const CORROBORATION_MIN_REMAINING_MS = 15000;
const SEARCH_TIMEOUT_CAP_MS = 15000;

export interface CorroborationTarget {
  claim: AtomicClaim;
  /** Registered domains of the single source that would otherwise decide the claim. */
  existingDomains: string[];
  /** Stance and verified quotation of that source. Shapes the query, never the conclusion. */
  deciding?: { stance: 'SUPPORTS' | 'CONTRADICTS'; quote: string };
}

/**
 * Finds claims that a single verified secondary source would decide. This is a pre-verification
 * trigger built from model-proposed stances, so it can only cause one extra search. The
 * conclusion is still reached by the evidence policy from verified quotations.
 */
export function findCorroborationTargets(params: {
  claims: AtomicClaim[];
  comparisons: ClaimSourceComparison[];
  sources: EvidenceSource[];
  snapshots: Map<string, string>;
}): CorroborationTarget[] {
  const sourceMap = new Map(params.sources.map((s) => [s.id, s]));
  const targets: CorroborationTarget[] = [];
  for (const claim of params.claims) {
    const items: EvidenceItem[] = [];
    for (const comp of params.comparisons) {
      if (comp.claimId !== claim.id) continue;
      if (comp.comparisonStatus !== undefined && comp.comparisonStatus !== 'VERIFIED') continue;
      if (comp.semanticStance !== 'SUPPORTS' && comp.semanticStance !== 'CONTRADICTS') continue;
      if (comp.matchedSpans.length === 0) continue;
      const source = sourceMap.get(comp.sourceId);
      if (!source) continue;
      items.push({
        stance: comp.semanticStance,
        context: {
          source,
          snapshot: params.snapshots.get(source.id),
          quote: comp.matchedSpans[0]?.exactText,
        },
      });
    }
    const assessment = assessFactualEvidence(items);
    const eligibleCount =
      assessment.eligibleSupportingSourceIds.length +
      assessment.eligibleContradictingSourceIds.length;
    if (
      assessment.outcome === 'INSUFFICIENT' &&
      assessment.reason === 'UNCORROBORATED_SECONDARY_SOURCE' &&
      eligibleCount === 1
    ) {
      const ids = [
        ...assessment.eligibleSupportingSourceIds,
        ...assessment.eligibleContradictingSourceIds,
      ];
      const domains = ids
        .map((id) => sourceMap.get(id))
        .filter((s): s is EvidenceSource => s !== undefined)
        .map((s) => getRegisteredDomain(s.url));
      const decidingId = ids[0];
      const deciding = items.find((i) => i.context.source.id === decidingId);
      targets.push({
        claim,
        existingDomains: domains,
        ...(deciding?.context.quote
          ? { deciding: { stance: deciding.stance, quote: deciding.context.quote } }
          : {}),
      });
    }
  }
  return targets;
}

export interface CorroborationMetrics {
  claimsTriggered: number;
  searchesRun: number;
  sourcesFetched: number;
  notFoundClaimIds: string[];
  notRunClaimIds: string[];
}

export interface CorroborationOutcome {
  sources: EvidenceSource[];
  comparisons: ClaimSourceComparison[];
  candidates: DiscoveredSourceCandidate[];
  comparisonMetrics?: ClaimSourceComparisonMetrics;
  metrics: CorroborationMetrics;
}

export interface CorroborationDeps {
  searchProvider: ISearchProvider;
  llmProvider: ILLMProvider;
  collectionStage: EvidenceCollectionStage;
  coordinator?: ProviderBudgetCoordinator;
  fetchTimeoutMs: number;
  passageMode?: PassageMode;
  passageMaxChars?: number;
  signal?: AbortSignal;
  /** Soft end of the window in which non-framing work may run (epoch ms). */
  deadlineEpochMs?: number;
}

/**
 * One bounded search for a second qualifying source, per claim that a single verified secondary
 * source would otherwise decide. Counts against the same request budget as every other model call,
 * never runs inside the framing reserve, and never calls a model to write the query.
 */
export class CorroborationSeekingStage {
  constructor(private deps: CorroborationDeps) {}

  private remainingMs(): number {
    const caps: number[] = [];
    const coordCap = this.deps.coordinator?.getDispatchTimeCapMs('COMPARISON');
    if (coordCap !== undefined) caps.push(coordCap);
    if (this.deps.deadlineEpochMs !== undefined) {
      caps.push(this.deps.deadlineEpochMs - Date.now());
    }
    return caps.length > 0 ? Math.min(...caps) : Infinity;
  }

  async execute(params: {
    targets: CorroborationTarget[];
    existingSources: EvidenceSource[];
  }): Promise<CorroborationOutcome> {
    const outcome: CorroborationOutcome = {
      sources: [],
      comparisons: [],
      candidates: [],
      metrics: {
        claimsTriggered: params.targets.length,
        searchesRun: 0,
        sourcesFetched: 0,
        notFoundClaimIds: [],
        notRunClaimIds: [],
      },
    };
    const known = new Set(params.existingSources.map((s) => normalizeUrl(s.url)));
    const existingDomains = new Set(params.existingSources.map((s) => getRegisteredDomain(s.url)));

    let comparisonStage: ClaimSourceComparisonStage | undefined;

    for (const [index, target] of params.targets.entries()) {
      const { claim } = target;
      if (index >= MAX_CORROBORATION_CLAIMS) {
        outcome.metrics.notRunClaimIds.push(claim.id);
        continue;
      }
      if (
        this.deps.signal?.aborted ||
        this.remainingMs() < CORROBORATION_MIN_REMAINING_MS ||
        (this.deps.coordinator && !this.deps.coordinator.canAffordNonCritical())
      ) {
        outcome.metrics.notRunClaimIds.push(claim.id);
        continue;
      }

      // 1. One search, clamped to the time left.
      const query = buildCorroborationQuery(
        corroborationQueryBase(claim.claimText, target.deciding),
        target.existingDomains,
      );
      let results;
      try {
        outcome.metrics.searchesRun++;
        results = await this.deps.searchProvider.search(query, 10, {
          signal: this.deps.signal,
          timeoutMs: Math.max(1000, Math.min(SEARCH_TIMEOUT_CAP_MS, this.remainingMs())),
          // Discovery already used the first index; a second publisher is sought in another one.
          preferAlternateIndex: true,
        });
      } catch (err) {
        if (classifyProviderFailure(err) === 'CANCELLED') throw err;
        // Category only: messages can contain query text.
        console.warn(
          JSON.stringify({
            level: 'WARN',
            event: 'SEARCH_FAILED',
            category: classifyProviderFailure(err),
            stage: 'CORROBORATION',
          }),
        );
        outcome.metrics.notRunClaimIds.push(claim.id);
        continue;
      }

      // 2. Keep only established or verified-secondary hosts on a different registered domain.
      const claimDomains = new Set(target.existingDomains);
      const picked: DiscoveredSourceCandidate[] = [];
      const pickedDomains = new Set<string>();
      for (const [rank, res] of results.entries()) {
        if (picked.length >= MAX_CORROBORATION_FETCHES_PER_CLAIM) break;
        const norm = normalizeUrl(res.url);
        if (known.has(norm) || !validateUrlForSsrf(res.url).isSafe) continue;
        const domain = getRegisteredDomain(res.url);
        if (claimDomains.has(domain) || pickedDomains.has(domain)) continue;
        if (priorityOfUrl(res.url) > 1) continue;
        picked.push({
          id: crypto.randomUUID(),
          claimId: claim.id,
          queryUsed: query,
          candidateUrl: res.url,
          searchEngineRank: rank + 1,
          snippet: res.snippet || '',
          discoveredAt: new Date().toISOString(),
          origin: 'EXTERNAL_UNTRUSTED',
        });
        pickedDomains.add(domain);
      }
      // Established hosts first.
      picked.sort((a, b) => priorityOfUrl(a.candidateUrl) - priorityOfUrl(b.candidateUrl));
      if (picked.length === 0) {
        outcome.metrics.notFoundClaimIds.push(claim.id);
        continue;
      }

      // 3. Fetch, classify, compare. Comparisons use the normal budgeted model path.
      const fetched = await this.deps.collectionStage.executeStage(
        {
          candidateUrls: picked.map((c) => c.candidateUrl),
          timeoutMs: this.deps.fetchTimeoutMs,
          candidates: picked,
        },
        {
          signal: this.deps.signal,
          deadlineEpochMs: Date.now() + Math.min(this.deps.fetchTimeoutMs, this.remainingMs()),
        },
      );
      if (fetched.sources.length === 0) {
        outcome.metrics.notFoundClaimIds.push(claim.id);
        continue;
      }
      await new SourceQualityAnalysisStage().executeStage({ sources: fetched.sources });
      for (const s of fetched.sources) {
        known.add(normalizeUrl(s.url));
        existingDomains.add(getRegisteredDomain(s.url));
      }
      outcome.sources.push(...fetched.sources);
      outcome.candidates.push(...picked);
      outcome.metrics.sourcesFetched += fetched.sources.length;

      comparisonStage = new ClaimSourceComparisonStage(
        this.deps.llmProvider,
        this.deps.collectionStage.snapshotsBySourceId,
        {
          concurrency: 1,
          maxComparisonsPerClaim: MAX_CORROBORATION_FETCHES_PER_CLAIM,
          budgetCoordinator: this.deps.coordinator,
          passageMode: this.deps.passageMode,
          passageMaxChars: this.deps.passageMaxChars,
        },
      );
      const compared = await comparisonStage.executeStage({
        claims: [claim],
        sources: fetched.sources,
        candidates: picked,
      });
      outcome.comparisons.push(...compared.comparisons);
      outcome.comparisonMetrics = mergeComparisonMetrics(
        outcome.comparisonMetrics,
        comparisonStage.metrics,
      );
      const evaluated = compared.comparisons.some(
        (c) => c.semanticStance === 'SUPPORTS' || c.semanticStance === 'CONTRADICTS',
      );
      if (!evaluated) outcome.metrics.notFoundClaimIds.push(claim.id);
    }
    return outcome;
  }
}

/** Adds the counters of two comparison metric sets. Per-claim detail is merged by claim id. */
export function mergeComparisonMetrics(
  base: ClaimSourceComparisonMetrics | undefined,
  extra: ClaimSourceComparisonMetrics,
): ClaimSourceComparisonMetrics {
  if (!base) return { ...extra, failureReasons: [...extra.failureReasons] };
  const sum = (a?: number, b?: number) => (a ?? 0) + (b ?? 0);
  return {
    totalSources: base.totalSources + extra.totalSources,
    attemptedComparisons: base.attemptedComparisons + extra.attemptedComparisons,
    successfulComparisons: base.successfulComparisons + extra.successfulComparisons,
    failedComparisons: base.failedComparisons + extra.failedComparisons,
    skippedComparisons: sum(base.skippedComparisons, extra.skippedComparisons),
    unevaluatedCandidateCount: sum(base.unevaluatedCandidateCount, extra.unevaluatedCandidateCount),
    earlyStoppingCount: sum(base.earlyStoppingCount, extra.earlyStoppingCount),
    budgetReservedCount: sum(base.budgetReservedCount, extra.budgetReservedCount),
    isBudgetExhausted: base.isBudgetExhausted || extra.isBudgetExhausted,
    deadlineSkippedCount: sum(base.deadlineSkippedCount, extra.deadlineSkippedCount),
    timeReservedSkippedCount: sum(base.timeReservedSkippedCount, extra.timeReservedSkippedCount),
    rateWindowSkippedCount: sum(base.rateWindowSkippedCount, extra.rateWindowSkippedCount),
    budgetSkippedCount: sum(base.budgetSkippedCount, extra.budgetSkippedCount),
    cancelledCount: sum(base.cancelledCount, extra.cancelledCount),
    failureReasons: [...base.failureReasons, ...extra.failureReasons],
    perClaimMetrics: mergePerClaim(base.perClaimMetrics, extra.perClaimMetrics),
  };
}

function mergePerClaim(
  a: ClaimSourceComparisonMetrics['perClaimMetrics'],
  b: ClaimSourceComparisonMetrics['perClaimMetrics'],
): ClaimSourceComparisonMetrics['perClaimMetrics'] {
  if (!a && !b) return undefined;
  const merged: NonNullable<ClaimSourceComparisonMetrics['perClaimMetrics']> = { ...(a ?? {}) };
  for (const [id, extra] of Object.entries(b ?? {})) {
    const existing = merged[id];
    if (!existing) {
      merged[id] = extra;
      continue;
    }
    const next: Record<string, unknown> = { ...existing };
    for (const [key, value] of Object.entries(extra)) {
      const prior = (existing as Record<string, unknown>)[key];
      if (typeof value === 'number') next[key] = (typeof prior === 'number' ? prior : 0) + value;
      else if (typeof value === 'boolean') next[key] = Boolean(prior) || value;
    }
    merged[id] = next as typeof existing;
  }
  return merged;
}
