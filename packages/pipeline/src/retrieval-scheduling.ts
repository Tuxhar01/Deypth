import type { DiscoveredSourceCandidate } from '@ghostwriter/core';
import { candidateSchedulingPriority } from './policy/evidence-policy';
import { getRegisteredDomain } from './policy/registered-domain';
import { classifyUrlTrustTier } from './stages/source-quality-analysis';

/** Highest number of scheduled candidates from one registered domain, per claim. */
export const MAX_SCHEDULED_PER_DOMAIN = 2;
/** Highest number of reserve candidates kept per claim. */
export const MAX_RESERVE_PER_CLAIM = 4;
/** Search width: how many results discovery asks for per query, relative to the schedule size. */
export const SEARCH_WIDTH_MULTIPLIER = 2;
export const MAX_SEARCH_WIDTH = 10;

export function resolveSearchWidth(maxCandidatesPerClaim: number): number {
  return Math.min(MAX_SEARCH_WIDTH, Math.max(1, maxCandidatesPerClaim * SEARCH_WIDTH_MULTIPLIER));
}

export function priorityOfUrl(url: string): 0 | 1 | 2 | 3 {
  return candidateSchedulingPriority(classifyUrlTrustTier(url));
}

export interface ScheduledCandidates {
  selected: DiscoveredSourceCandidate[];
  reserve: DiscoveredSourceCandidate[];
}

/**
 * Chooses which candidates to fetch first. Input order is the interleaved search rank, which is
 * preserved within a priority class. Established and verified-secondary hosts go first, then
 * unknown, then social. At most `maxPerDomain` candidates share a registered domain, so one
 * publisher cannot fill the schedule. Candidates that do not fit become reserves.
 *
 * This is a scheduling heuristic. It grants no authority: eligibility is decided later by the
 * evidence policy, from the retrieved page and a verified quotation.
 */
export function scheduleCandidates(
  pool: DiscoveredSourceCandidate[],
  maxSelected: number,
  options: { maxPerDomain?: number; maxReserve?: number } = {},
): ScheduledCandidates {
  const maxPerDomain = options.maxPerDomain ?? MAX_SCHEDULED_PER_DOMAIN;
  const maxReserve = options.maxReserve ?? MAX_RESERVE_PER_CLAIM;

  const ranked = pool
    .map((candidate, order) => ({
      candidate,
      order,
      priority: priorityOfUrl(candidate.candidateUrl),
      domain: getRegisteredDomain(candidate.candidateUrl),
    }))
    .sort((a, b) => a.priority - b.priority || a.order - b.order);

  const domainCounts = new Map<string, number>();
  const selected: DiscoveredSourceCandidate[] = [];
  const leftover: typeof ranked = [];
  for (const item of ranked) {
    const used = domainCounts.get(item.domain) ?? 0;
    if (selected.length < maxSelected && used < maxPerDomain) {
      selected.push(item.candidate);
      domainCounts.set(item.domain, used + 1);
    } else {
      leftover.push(item);
    }
  }
  // The domain cap shapes the order, it does not leave slots empty: if fewer candidates than the
  // schedule size were chosen, fill the remaining slots from what is left, in priority order.
  while (selected.length < maxSelected && leftover.length > 0) {
    selected.push(leftover.shift()!.candidate);
  }
  // Reserves exclude social and self-published hosts: they can never be evidence.
  const reserve = leftover
    .filter((item) => item.priority <= 2)
    .slice(0, maxReserve)
    .map((item) => item.candidate);
  return { selected, reserve };
}

/** Quotes a registered domain for a `-site:` search exclusion. Domains only contain safe characters. */
function siteExclusion(domain: string): string | undefined {
  return /^[a-z0-9.-]+$/.test(domain) ? `-site:${domain}` : undefined;
}

/**
 * The text a corroboration query is built from: the fact the deciding source asserts. When that
 * source supports the claim, the claim states the fact. When it contradicts the claim, the claim
 * describes what the source denies (for example a wrong city), so searching the claim wording finds
 * pages about the wrong subject. The source's own verified quotation is used instead, with
 * bracketed asides removed. Falls back to the claim when the quotation is too short to search.
 */
export function corroborationQueryBase(
  claimText: string,
  deciding?: { stance: 'SUPPORTS' | 'CONTRADICTS'; quote: string },
): string {
  if (!deciding || deciding.stance !== 'CONTRADICTS') return claimText;
  const cleaned = deciding.quote
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^\p{L}\p{N}\s,.%-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 18)
    .join(' ');
  return cleaned.split(' ').length >= 4 ? cleaned : claimText;
}

/**
 * Builds the single query used to look for a second source. It reuses the claim wording (the same
 * disclosure to the search vendor as the first-round queries) and excludes the registered domains
 * of the sources already found, so the result is a different publisher.
 */
export function buildCorroborationQuery(claimText: string, existingDomains: string[]): string {
  const base = claimText
    .replace(/["'\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const exclusions = Array.from(new Set(existingDomains))
    .slice(0, 3)
    .map(siteExclusion)
    .filter((e): e is string => e !== undefined);
  return [base, ...exclusions].join(' ');
}
