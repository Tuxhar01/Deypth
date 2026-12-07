import type { EvidenceSource, SourceTrustTier } from '@ghostwriter/core';
import { getRegisteredDomain } from './registered-domain';

/**
 * Centralized evidence policy.
 *
 * Every question of the form "may this source establish, corroborate or substantiate that?"
 * is answered here and nowhere else. Stages must call these predicates instead of testing
 * trust tiers directly. This keeps discovery, factual verdicts and framing consistent, and keeps
 * support and contradiction symmetrical.
 *
 * Source classes:
 *  - ESTABLISHED: primary official, peer-reviewed, established research, reputable news agency.
 *    One verified quotation can establish a conclusion about a claim.
 *  - VERIFIED_SECONDARY: secondary reporting from a verified outlet with an editorial process
 *    (for example encyclopedias). Cannot establish a conclusion alone. It needs meaningful
 *    corroboration from a second verified secondary source (see `assessFactualEvidence`).
 *  - UNVERIFIED: unknown, social and self-published sources. Never establishes or corroborates.
 *
 * Deterministic numerical reasoning on the submitted statement is a SEPARATE evidence pathway
 * (it needs no citation) and does not go through this policy.
 */

export const ESTABLISHED_SOURCE_TIERS: ReadonlySet<SourceTrustTier> = new Set<SourceTrustTier>([
  'PRIMARY_OFFICIAL',
  'PEER_REVIEWED_ACADEMIC',
  'ESTABLISHED_RESEARCH_ORGANIZATION',
  'REPUTABLE_NEWS_AGENCY',
]);

export type EvidenceClass = 'ESTABLISHED' | 'VERIFIED_SECONDARY' | 'UNVERIFIED';

type ClassifiableSource = Pick<EvidenceSource, 'trustTier' | 'quality'>;

export function isEstablishedTier(tier?: SourceTrustTier | string): boolean {
  return tier !== undefined && ESTABLISHED_SOURCE_TIERS.has(tier as SourceTrustTier);
}

export function classifyEvidenceSource(source?: ClassifiableSource): EvidenceClass {
  if (!source) return 'UNVERIFIED';
  if (isEstablishedTier(source.trustTier)) return 'ESTABLISHED';
  if (
    source.trustTier === 'SECONDARY_REPORTING' &&
    source.quality?.hasEditorialProcess === true &&
    source.quality?.domainVerification === 'VERIFIED_OUTLET'
  ) {
    return 'VERIFIED_SECONDARY';
  }
  return 'UNVERIFIED';
}

/** Discovery: an authoritative target for bounded recovery searches. Secondary sources are not. */
export function isRecoveryTargetTier(tier?: SourceTrustTier | string): boolean {
  return isEstablishedTier(tier);
}

/**
 * Framing and material-omission citations. Deliberately stricter than factual verdicts:
 * a verified secondary source, even a corroborated one, cannot substantiate an omission.
 */
export function isFramingEligibleSource(source?: ClassifiableSource): boolean {
  return classifyEvidenceSource(source) === 'ESTABLISHED';
}

/** Whether a source may take part in corroboration or conflict detection at all. */
export function isEligibleEvidenceSource(source?: ClassifiableSource): boolean {
  return classifyEvidenceSource(source) !== 'UNVERIFIED';
}

/**
 * Scheduling priority for fetching and comparing candidates: lower is earlier. This is a
 * heuristic about which candidates to spend limited fetches on. It never grants authority:
 * eligibility is decided only by classifyEvidenceSource and assessFactualEvidence.
 */
export function candidateSchedulingPriority(classification: {
  trustTier?: SourceTrustTier | string;
  domainVerification?: string;
  hasEditorialProcess?: boolean;
}): 0 | 1 | 2 | 3 {
  if (isEstablishedTier(classification.trustTier)) return 0;
  if (
    classification.trustTier === 'SECONDARY_REPORTING' &&
    classification.hasEditorialProcess === true &&
    classification.domainVerification === 'VERIFIED_OUTLET'
  ) {
    return 1;
  }
  if (classification.trustTier === 'SELF_PUBLISHED_OR_SOCIAL') return 3;
  return 2;
}

/** Whether a candidate may serve as a second source in a corroboration search. */
export function isCorroborationCandidateTier(classification: {
  trustTier?: SourceTrustTier | string;
  domainVerification?: string;
  hasEditorialProcess?: boolean;
}): boolean {
  return candidateSchedulingPriority(classification) <= 1;
}
// ---------------------------------------------------------------------------
// Shared-origin and attribution signals
// ---------------------------------------------------------------------------

export type DependenceSignalKind =
  | 'SAME_REGISTERED_DOMAIN'
  | 'CANONICAL_LINK'
  | 'LINKS_TO_OTHER_PAGE'
  | 'ATTRIBUTION_STATEMENT'
  | 'TEXT_OVERLAP';

/**
 * An observation that two sources MAY share an origin.
 *
 * A signal never asserts editorial dependence. It only means independence could not be
 * established, so the pair is not credited as meaningful corroboration. The absence of every
 * signal does not prove independence either. Corroboration is therefore always reported as
 * "independence unconfirmed".
 */
export interface DependenceSignal {
  kind: DependenceSignalKind;
  detail: string;
}

export interface SourceEvidenceContext {
  source: EvidenceSource;
  /** Preserved snapshot text, when available. */
  snapshot?: string;
  /** The verified quotation relied upon from this source, when available. */
  quote?: string;
}

const MAX_SHINGLE_WORDS = 6000;
const SHINGLE_SIZE = 8;
const MIN_SHARED_SHINGLES = 20;
const MIN_OVERLAP_RATIO = 0.25;
// Short factual sentences match across independent sources by chance. Only long identical passages count.
const MIN_IDENTICAL_QUOTE_LENGTH = 120;
const ATTRIBUTION_SCAN_CHARS = 30000;
const ATTRIBUTION_WINDOW_CHARS = 100;

/** Identity of a link target. Only the host is case-insensitive. */
export function normalizeLinkTarget(url: string): string {
  try {
    const parsed = new URL(url);
    let path = parsed.pathname;
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
    // Only the host is case-insensitive. Paths and queries are case-sensitive.
    return `${parsed.hostname.toLowerCase()}${path}${parsed.search}`;
  } catch {
    return url.trim();
  }
}

function toShingles(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((w) => w.length > 0)
    .slice(0, MAX_SHINGLE_WORDS);
  const shingles = new Set<string>();
  for (let i = 0; i + SHINGLE_SIZE <= words.length; i++) {
    shingles.add(words.slice(i, i + SHINGLE_SIZE).join(' '));
  }
  return shingles;
}

function normalizeQuote(quote: string): string {
  return quote
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const ATTRIBUTION_TRIGGER =
  /\b(originally\s+(?:published|appeared|posted)|reprinted|republished|syndicated|adapted\s+from|excerpted\s+from|content\s+from|courtesy\s+of|source:|via|according\s+to|based\s+on)\b/gi;

function textAttributesTo(text: string, other: EvidenceSource): boolean {
  const otherDomain = getRegisteredDomain(other.url);
  const label = otherDomain.split('.')[0] ?? '';
  let host = '';
  try {
    host = new URL(other.url).hostname.toLowerCase();
  } catch {
    host = '';
  }
  if (label.length < 4 && !host) return false;

  const scan = text.slice(0, ATTRIBUTION_SCAN_CHARS);
  ATTRIBUTION_TRIGGER.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTRIBUTION_TRIGGER.exec(scan)) !== null) {
    const window = scan
      .slice(match.index, match.index + match[0].length + ATTRIBUTION_WINDOW_CHARS)
      .toLowerCase();
    if ((label.length >= 4 && window.includes(label)) || (host && window.includes(host))) {
      return true;
    }
  }
  return false;
}

/**
 * Detects shared-origin signals between two sources using only deterministic, bounded checks.
 * Hyperlinks, canonical declarations, attribution statements and text overlap are recorded as
 * signals. None of them is treated as confirmed editorial dependence.
 */
export function detectDependenceSignals(
  a: SourceEvidenceContext,
  b: SourceEvidenceContext,
  /**
   * Optional cache of word shingles per snapshot text (Phase 8 lineage compares many pairs).
   * Purely a performance aid: results are identical with or without it.
   */
  shingleCache?: Map<string, Set<string>>,
): DependenceSignal[] {
  const signals: DependenceSignal[] = [];
  const domainA = getRegisteredDomain(a.source.url);
  const domainB = getRegisteredDomain(b.source.url);

  if (domainA === domainB) {
    signals.push({
      kind: 'SAME_REGISTERED_DOMAIN',
      detail: `Both sources are published under ${domainA}.`,
    });
  }

  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const) {
    const canonical = from.source.pageMetadata?.canonicalUrl;
    if (canonical) {
      const canonicalDomain = getRegisteredDomain(canonical);
      if (
        normalizeLinkTarget(canonical) === normalizeLinkTarget(to.source.url) ||
        (canonicalDomain === getRegisteredDomain(to.source.url) &&
          canonicalDomain !== getRegisteredDomain(from.source.url))
      ) {
        signals.push({
          kind: 'CANONICAL_LINK',
          detail: 'One page declares a canonical URL on the other source.',
        });
      }
    }

    const targetKey = normalizeLinkTarget(to.source.url);
    if (
      from.source.pageMetadata?.outboundLinkUrls?.some((l) => normalizeLinkTarget(l) === targetKey)
    ) {
      signals.push({
        kind: 'LINKS_TO_OTHER_PAGE',
        detail: 'One page links directly to the other source page.',
      });
    }

    if (from.snapshot && textAttributesTo(from.snapshot, to.source)) {
      signals.push({
        kind: 'ATTRIBUTION_STATEMENT',
        detail: 'One source contains an attribution statement naming the other source.',
      });
    }
  }

  if (a.quote && b.quote) {
    const qa = normalizeQuote(a.quote);
    const qb = normalizeQuote(b.quote);
    if (
      qa.length >= MIN_IDENTICAL_QUOTE_LENGTH &&
      qb.length >= MIN_IDENTICAL_QUOTE_LENGTH &&
      (qa === qb || qa.includes(qb) || qb.includes(qa))
    ) {
      signals.push({
        kind: 'TEXT_OVERLAP',
        detail: 'The verified quotations from both sources are textually identical.',
      });
    }
  }

  if (a.snapshot && b.snapshot && hasSharedWording(a.snapshot, b.snapshot, shingleCache)) {
    signals.push({
      kind: 'TEXT_OVERLAP',
      detail: 'The two source texts share a large amount of identical wording.',
    });
  }

  return signals;
}

/**
 * The shared-wording rule used by `detectDependenceSignals`: at least 20 identical 8-word
 * shingles covering at least a quarter of the shorter text. A signal of possible shared origin,
 * never established dependence. Exported so Compare applies the same rule to submitted documents.
 */
export function hasSharedWording(
  a: string,
  b: string,
  shingleCache?: Map<string, Set<string>>,
): boolean {
  const shingles = (text: string) => {
    const hit = shingleCache?.get(text);
    if (hit) return hit;
    const made = toShingles(text);
    shingleCache?.set(text, made);
    return made;
  };
  const sa = shingles(a);
  const sb = shingles(b);
  const smaller = Math.min(sa.size, sb.size);
  if (smaller < MIN_SHARED_SHINGLES) return false;
  const [small, large] = sa.size <= sb.size ? [sa, sb] : [sb, sa];
  let shared = 0;
  for (const s of small) {
    if (large.has(s)) shared++;
  }
  return shared >= MIN_SHARED_SHINGLES && shared / smaller >= MIN_OVERLAP_RATIO;
}

const SYNDICATION_TRIGGER =
  /\b(originally\s+(?:published|appeared|posted)|reprinted|republished|syndicated|adapted\s+from|excerpted\s+from|content\s+from|courtesy\s+of)\b/i;

/**
 * Whether a text contains an attribution trigger ("originally published", "via", "according to"…)
 * followed closely by one of the given names (declared site names or hosts of other submitted
 * documents). Returns the kind of statement: a syndication notice or a general attribution.
 * Uses the same triggers and window as `detectDependenceSignals`. Names shorter than four
 * characters are ignored.
 */
export function findAttributionMention(
  text: string,
  names: string[],
): 'SYNDICATION_NOTICE' | 'ATTRIBUTION_STATEMENT' | null {
  const wanted = names.map((n) => n.trim().toLowerCase()).filter((n) => n.length >= 4);
  if (wanted.length === 0) return null;
  const scan = text.slice(0, ATTRIBUTION_SCAN_CHARS);
  ATTRIBUTION_TRIGGER.lastIndex = 0;
  let match: RegExpExecArray | null;
  let found: 'SYNDICATION_NOTICE' | 'ATTRIBUTION_STATEMENT' | null = null;
  while ((match = ATTRIBUTION_TRIGGER.exec(scan)) !== null) {
    const window = scan
      .slice(match.index, match.index + match[0].length + ATTRIBUTION_WINDOW_CHARS)
      .toLowerCase();
    if (wanted.some((n) => window.includes(n))) {
      if (SYNDICATION_TRIGGER.test(match[0])) return 'SYNDICATION_NOTICE';
      found = 'ATTRIBUTION_STATEMENT';
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Factual evidence assessment (symmetrical for support and contradiction)
// ---------------------------------------------------------------------------

export type EvidenceStance = 'SUPPORTS' | 'CONTRADICTS';

export interface EvidenceItem {
  stance: EvidenceStance;
  context: SourceEvidenceContext;
}

export type FactualEvidenceOutcome = 'SUPPORTED' | 'CONTRADICTED' | 'CONFLICTING' | 'INSUFFICIENT';

export type FactualEvidenceReason =
  | 'ESTABLISHED_SOURCE'
  | 'CORROBORATED_SECONDARY'
  | 'CONFLICTING_EVIDENCE'
  | 'UNCORROBORATED_SECONDARY_SOURCE'
  | 'INELIGIBLE_SOURCES_ONLY'
  | 'NO_EVIDENCE';

export interface FactualEvidenceAssessment {
  outcome: FactualEvidenceOutcome;
  reason: FactualEvidenceReason;
  /** Sources whose evidence establishes the conclusion. Empty unless SUPPORTED or CONTRADICTED. */
  establishingSourceIds: string[];
  eligibleSupportingSourceIds: string[];
  eligibleContradictingSourceIds: string[];
  /** Why otherwise-eligible secondary sources were not credited as corroborating each other. */
  blockedCorroborationSignals: DependenceSignal[];
}

function uniqueBySource(items: EvidenceItem[]): EvidenceItem[] {
  const seen = new Set<string>();
  const result: EvidenceItem[] = [];
  for (const item of items) {
    if (seen.has(item.context.source.id)) continue;
    seen.add(item.context.source.id);
    result.push(item);
  }
  return result;
}

/**
 * Decides whether verified, stance-bearing evidence permits a definitive factual conclusion.
 *
 * Rules (identical for SUPPORTS and CONTRADICTS):
 *  1. Unverified sources are ignored for conclusions.
 *  2. If eligible sources exist on BOTH sides the result is CONFLICTING. A definitive conclusion
 *     is not drawn from a disputed record.
 *  3. One ESTABLISHED source establishes the conclusion.
 *  4. VERIFIED_SECONDARY sources establish it only if two of them are published under different
 *     registered domains and show no shared-origin signal. A different domain alone is not
 *     independence, so a signal withholds the credit.
 *  5. Otherwise the evidence is INSUFFICIENT.
 */
export function assessFactualEvidence(items: EvidenceItem[]): FactualEvidenceAssessment {
  const supporting = uniqueBySource(items.filter((i) => i.stance === 'SUPPORTS'));
  const contradicting = uniqueBySource(items.filter((i) => i.stance === 'CONTRADICTS'));

  const eligible = (list: EvidenceItem[]) =>
    list.filter((i) => classifyEvidenceSource(i.context.source) !== 'UNVERIFIED');
  const eligibleSupport = eligible(supporting);
  const eligibleContradict = eligible(contradicting);

  const base = {
    eligibleSupportingSourceIds: eligibleSupport.map((i) => i.context.source.id),
    eligibleContradictingSourceIds: eligibleContradict.map((i) => i.context.source.id),
    blockedCorroborationSignals: [] as DependenceSignal[],
  };

  if (eligibleSupport.length > 0 && eligibleContradict.length > 0) {
    return {
      outcome: 'CONFLICTING',
      reason: 'CONFLICTING_EVIDENCE',
      establishingSourceIds: [],
      ...base,
    };
  }

  const side: EvidenceStance | null =
    eligibleSupport.length > 0 ? 'SUPPORTS' : eligibleContradict.length > 0 ? 'CONTRADICTS' : null;

  if (side === null) {
    return {
      outcome: 'INSUFFICIENT',
      reason: items.length > 0 ? 'INELIGIBLE_SOURCES_ONLY' : 'NO_EVIDENCE',
      establishingSourceIds: [],
      ...base,
    };
  }

  const eligibleSide = side === 'SUPPORTS' ? eligibleSupport : eligibleContradict;
  const conclusion: FactualEvidenceOutcome = side === 'SUPPORTS' ? 'SUPPORTED' : 'CONTRADICTED';

  const established = eligibleSide.filter(
    (i) => classifyEvidenceSource(i.context.source) === 'ESTABLISHED',
  );
  if (established.length > 0) {
    return {
      outcome: conclusion,
      reason: 'ESTABLISHED_SOURCE',
      establishingSourceIds: established.map((i) => i.context.source.id),
      ...base,
    };
  }

  const secondary = eligibleSide.filter(
    (i) => classifyEvidenceSource(i.context.source) === 'VERIFIED_SECONDARY',
  );
  const blocked: DependenceSignal[] = [];
  for (let i = 0; i < secondary.length; i++) {
    for (let j = i + 1; j < secondary.length; j++) {
      const signals = detectDependenceSignals(secondary[i]!.context, secondary[j]!.context);
      if (signals.length === 0) {
        return {
          outcome: conclusion,
          reason: 'CORROBORATED_SECONDARY',
          establishingSourceIds: [secondary[i]!.context.source.id, secondary[j]!.context.source.id],
          ...base,
        };
      }
      blocked.push(...signals);
    }
  }

  return {
    outcome: 'INSUFFICIENT',
    reason: 'UNCORROBORATED_SECONDARY_SOURCE',
    establishingSourceIds: [],
    ...base,
    blockedCorroborationSignals: blocked,
  };
}
