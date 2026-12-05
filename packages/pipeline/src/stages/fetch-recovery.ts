import type {
  AtomicClaim,
  DiscoveredSourceCandidate,
  EvidenceCollectionMetrics,
  EvidenceSource,
  PipelineError,
} from '@ghostwriter/core';
import { priorityOfUrl } from '../retrieval-scheduling';
import { normalizeUrl, type EvidenceCollectionStage } from './evidence-collection';

/** Global cap on recovery fetches per investigation. */
export const MAX_RECOVERY_FETCHES = 3;
/** Cap per claim. */
export const MAX_RECOVERY_FETCHES_PER_CLAIM = 2;
/** Recovery needs at least this much time left in the fetch window. */
export const RECOVERY_MIN_FETCH_WINDOW_MS = 4000;

export interface FetchRecoveryParams {
  collectionStage: EvidenceCollectionStage;
  claims: AtomicClaim[];
  /** Candidates scheduled in the first fetch round. */
  candidates: DiscoveredSourceCandidate[];
  /** Candidates held back by discovery. */
  reserveCandidates: DiscoveredSourceCandidate[];
  /** Sources retrieved in the first round. */
  sources: EvidenceSource[];
  /** Fetch errors from the first round. */
  errors: PipelineError[];
  timeoutMs: number;
  signal?: AbortSignal;
  deadlineEpochMs?: number;
}

export interface FetchRecoveryResult {
  sources: EvidenceSource[];
  errors: PipelineError[];
  metrics?: EvidenceCollectionMetrics;
  attempted: number;
  succeeded: number;
}

const EMPTY: FetchRecoveryResult = { sources: [], errors: [], attempted: 0, succeeded: 0 };

/**
 * When a promising authoritative candidate failed to fetch and its claim still has no established
 * source, fetch a bounded number of reserve candidates instead. Established hosts are tried first,
 * then verified-secondary hosts (which can still corroborate each other). Nothing here grants
 * authority: sources are classified and compared like any other.
 */
export async function recoverFailedAuthoritativeFetches(
  params: FetchRecoveryParams,
): Promise<FetchRecoveryResult> {
  if (params.signal?.aborted) return EMPTY;
  if (
    params.deadlineEpochMs !== undefined &&
    params.deadlineEpochMs - Date.now() < RECOVERY_MIN_FETCH_WINDOW_MS
  ) {
    return EMPTY;
  }

  const failed = new Set<string>();
  for (const err of params.errors) {
    const url = (err.contextDetails as { url?: unknown } | undefined)?.url;
    if (typeof url === 'string') failed.add(normalizeUrl(url));
  }
  if (failed.size === 0) return EMPTY;

  const alreadyTried = new Set<string>([
    ...params.candidates.map((c) => normalizeUrl(c.candidateUrl)),
    ...params.sources.map((s) => normalizeUrl(s.url)),
  ]);

  const picked: DiscoveredSourceCandidate[] = [];
  for (const claim of params.claims) {
    if (picked.length >= MAX_RECOVERY_FETCHES) break;
    const hadPromisingFailure = params.candidates.some(
      (c) =>
        c.claimId === claim.id &&
        failed.has(normalizeUrl(c.candidateUrl)) &&
        priorityOfUrl(c.candidateUrl) === 0,
    );
    if (!hadPromisingFailure) continue;
    const hasEstablished = params.sources.some(
      (s) => s.discoveredForClaimIds?.includes(claim.id) && priorityOfUrl(s.url) === 0,
    );
    if (hasEstablished) continue;

    const options = params.reserveCandidates
      .filter(
        (c) =>
          c.claimId === claim.id &&
          !alreadyTried.has(normalizeUrl(c.candidateUrl)) &&
          priorityOfUrl(c.candidateUrl) <= 1,
      )
      .map((c, order) => ({ c, order, priority: priorityOfUrl(c.candidateUrl) }))
      .sort((a, b) => a.priority - b.priority || a.order - b.order)
      .slice(0, MAX_RECOVERY_FETCHES_PER_CLAIM);
    for (const { c } of options) {
      if (picked.length >= MAX_RECOVERY_FETCHES) break;
      picked.push(c);
      alreadyTried.add(normalizeUrl(c.candidateUrl));
    }
  }
  if (picked.length === 0) return EMPTY;

  const out = await params.collectionStage.executeStage(
    {
      candidateUrls: picked.map((c) => c.candidateUrl),
      timeoutMs: params.timeoutMs,
      candidates: picked,
    },
    { signal: params.signal, deadlineEpochMs: params.deadlineEpochMs },
  );
  return {
    sources: out.sources,
    errors: out.errors,
    metrics: out.metrics,
    attempted: out.metrics?.fetchesAttempted ?? picked.length,
    succeeded: out.metrics?.fetchesSucceeded ?? out.sources.length,
  };
}
