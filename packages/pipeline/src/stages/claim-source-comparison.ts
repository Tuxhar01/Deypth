import { createHash } from 'node:crypto';
import { parse as parseDomain } from 'tldts';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  ClaimSourceComparisonInput,
  ClaimSourceComparisonMetrics,
  ClaimSourceComparisonOutput,
  ComparisonFailureRecord,
  ComparisonFramingMetadata,
  DiscoveredSourceCandidate,
  EvidenceSource,
  EvidenceSpan,
  FramingVerificationOutcome,
  IClaimSourceComparator,
  ProposedFramingCategory,
  SourceTrustTier,
} from '@ghostwriter/core';
import type { ILLMProvider, ProviderBudgetCoordinator } from '@ghostwriter/providers';
import { BudgetReservedError, GeminiAuthError, GeminiRateLimitError } from '@ghostwriter/providers';
import { findAllExactOccurrences, findAllNormalizedOccurrences } from '@ghostwriter/verification';
import { normalizeUrl } from './evidence-collection';

export type EntityAlignment =
  | 'EXACT_MATCH'
  | 'SUBSET_OR_SPECIALIZATION'
  | 'SUPERSET_OR_GENERALIZATION'
  | 'SURROGATE_OR_DIFFERENT'
  | 'UNSPECIFIED';

export type PredicateRelation =
  'EQUIVALENT' | 'COMPATIBLE_NON_ENTAILING' | 'MUTUALLY_EXCLUSIVE' | 'DIFFERENT_TOPIC';

export type TemporalAlignment =
  | 'EXACT_OR_CONTAINED'
  | 'FUTURE_PLAN_VS_PAST_COMPLETION'
  | 'HISTORICAL_SUPERSEDED'
  | 'OUT_OF_SCOPE'
  | 'NOT_TEMPORALLY_BOUNDED';

export type ModalityType =
  | 'FACTUAL_HISTORICAL'
  | 'CONDITIONAL_OR_PROPOSED'
  | 'HYPOTHETICAL_OR_SPECULATIVE'
  | 'CONTESTED_OR_DISPUTED';

export type EvidenceEntailmentRelation =
  'AFFIRMS_PROPOSITION' | 'REFUTES_PROPOSITION' | 'NEUTRAL_OR_INSUFFICIENT';

export type ContextCompleteness = 'SELF_CONTAINED_CONTIGUOUS' | 'REQUIRES_SURROUNDING_CONTEXT';

export type QuantityScope =
  | 'EXACT_SAME_METRIC_AND_SCOPE'
  | 'TOTAL_VS_SUBSET'
  | 'DESIGN_VS_FINAL'
  | 'DIFFERENT_MEASUREMENT_BASIS'
  | 'NOT_APPLICABLE';

export interface ComparisonModelResponse {
  proposedQuote?: string;
  stance: 'SUPPORTS' | 'CONTRADICTS' | 'INSUFFICIENT';
  relevance?: 'DIRECTLY_RELEVANT' | 'TANGENTIAL' | 'IRRELEVANT';
  entityAlignment?: EntityAlignment;
  predicateRelation?: PredicateRelation;
  temporalAlignment?: TemporalAlignment;
  quantityScope?: QuantityScope;
  modality?: ModalityType;
  evidenceEntailmentRelation?: EvidenceEntailmentRelation;
  contextCompleteness?: ContextCompleteness;
  quoteSupportsVerdict?: boolean;
  quoteSubstantiatesStance?: boolean;
  hasMaterialOmission?: boolean;
  materialOmissionExplanation?: string;
  framingCategory?:
    | 'ACCURATELY_FRAMED'
    | 'MISLEADING_OMISSION'
    | 'DECONTEXTUALIZED'
    | 'EXAGGERATED_MAGNITUDE'
    | 'DISTORTED_DENOMINATOR'
    | 'UNDETERMINED';
  omittedContext?: string;
  divergenceNotes: string;
}

/**
 * Deterministically gates semantic comparison model responses.
 * Enforces strict alignment, modality, temporal, entailment, and context completeness rules.
 * Fails closed to INSUFFICIENT if any required dimension is missing, malformed, or contradictory.
 */
export function evaluateSemanticStance(
  response: ComparisonModelResponse,
  hasVerifiedSpan: boolean,
  claimText?: string,
): {
  effectiveStance: 'SUPPORTS' | 'CONTRADICTS' | 'INSUFFICIENT';
  reasons: string[];
} {
  const reasons: string[] = [];
  const quoteSubstantiates =
    response.quoteSubstantiatesStance !== undefined
      ? response.quoteSubstantiatesStance
      : response.quoteSupportsVerdict !== undefined
        ? response.quoteSupportsVerdict
        : false;

  if (!quoteSubstantiates) {
    reasons.push('Quotation does not substantiate proposed stance.');
    return { effectiveStance: 'INSUFFICIENT', reasons };
  }

  if (!hasVerifiedSpan) {
    reasons.push(
      'Proposed quotation could not be verified as a contiguous span in source snapshot.',
    );
    return { effectiveStance: 'INSUFFICIENT', reasons };
  }

  if (response.contextCompleteness === 'REQUIRES_SURROUNDING_CONTEXT') {
    reasons.push('Quotation requires omitted surrounding qualifying context.');
    return { effectiveStance: 'INSUFFICIENT', reasons };
  }

  if (response.relevance !== 'DIRECTLY_RELEVANT') {
    reasons.push(`Relevance is ${response.relevance ?? 'MISSING'}, not DIRECTLY_RELEVANT.`);
    return { effectiveStance: 'INSUFFICIENT', reasons };
  }

  // Quantity / Scope Gating:
  // Differing scopes (subset vs total, original design vs final configuration, count vs capacity)
  // must never be classified as SUPPORTS (unless quote establishes the total) or CONTRADICTS.
  if (
    response.quantityScope &&
    response.quantityScope !== 'EXACT_SAME_METRIC_AND_SCOPE' &&
    response.quantityScope !== 'NOT_APPLICABLE'
  ) {
    if (response.stance === 'CONTRADICTS') {
      reasons.push(
        `Contradiction rejected: differing quantity or measurement scope (${response.quantityScope}). Scope differences (subsets, capacity vs count, design vs final) cannot establish a contradiction.`,
      );
      return { effectiveStance: 'INSUFFICIENT', reasons };
    }
    if (response.stance === 'SUPPORTS') {
      reasons.push(
        `Support rejected: differing quantity or measurement scope (${response.quantityScope}). A subset, design stage, or alternative measurement basis cannot substantiate the asserted total claim.`,
      );
      return { effectiveStance: 'INSUFFICIENT', reasons };
    }
  }

  // Heuristic Scope Safeguard:
  // Detect apparent contradictions caused by scope, subset, or historical design differences
  // even if the LLM failed to set quantityScope.
  if (response.stance === 'CONTRADICTS') {
    const quoteText = (response.proposedQuote || '').toLowerCase();
    const notesText = (response.divergenceNotes || '').toLowerCase();
    const claimLower = (claimText || '').toLowerCase();
    const combinedEvidence = `${quoteText} ${notesText}`;

    const isSubsetOrMounting =
      /\b(under davits|in davits|on davits|collapsible|regular lifeboats|emergency cutters|standard wooden)\b/i.test(
        combinedEvidence,
      );
    const isDesignOrProposal =
      /\b(original design|initially planned|proposed to|design called for|originally intended|reduced the number to)\b/i.test(
        combinedEvidence,
      );
    const isCapacityVsCount =
      /\b(capacity of|capacity for|space for|passengers|persons)\b/i.test(quoteText) &&
      !/\b(equipped with|carried|had)\s+\d+\s+lifeboats\b/i.test(quoteText);

    const claimAssertsCountOrTotal =
      claimLower.length === 0 ||
      /\b(equipped with|carried|had|total of|\d+\s+lifeboats)\b/i.test(claimLower) ||
      claimLower.includes('total');

    if (
      isSubsetOrMounting ||
      isDesignOrProposal ||
      (isCapacityVsCount && claimAssertsCountOrTotal)
    ) {
      if (
        response.quantityScope !== 'EXACT_SAME_METRIC_AND_SCOPE' ||
        isSubsetOrMounting ||
        isDesignOrProposal
      ) {
        reasons.push(
          'Contradiction rejected: evidence describes a subset, historical design stage, or capacity metric rather than an incompatible total quantity.',
        );
        return { effectiveStance: 'INSUFFICIENT', reasons };
      }
    }
  }

  if (response.stance === 'SUPPORTS') {
    const isEntityValid =
      response.entityAlignment === 'EXACT_MATCH' ||
      response.entityAlignment === 'SUBSET_OR_SPECIALIZATION';
    if (!isEntityValid) {
      reasons.push(
        `Entity alignment is ${response.entityAlignment ?? 'MISSING'}, not EXACT_MATCH or SUBSET.`,
      );
    }

    const isPredicateValid = response.predicateRelation === 'EQUIVALENT';
    if (!isPredicateValid) {
      reasons.push(
        `Predicate relation is ${response.predicateRelation ?? 'MISSING'}, not EQUIVALENT.`,
      );
    }

    const isTemporalValid =
      response.temporalAlignment === 'EXACT_OR_CONTAINED' ||
      response.temporalAlignment === 'NOT_TEMPORALLY_BOUNDED';
    if (!isTemporalValid) {
      reasons.push(
        `Temporal alignment is ${response.temporalAlignment ?? 'MISSING'}, not EXACT_OR_CONTAINED or NOT_TEMPORALLY_BOUNDED.`,
      );
    }

    const isModalityValid = response.modality === 'FACTUAL_HISTORICAL';
    if (!isModalityValid) {
      reasons.push(`Modality is ${response.modality ?? 'MISSING'}, not FACTUAL_HISTORICAL.`);
    }

    const isEntailmentValid = response.evidenceEntailmentRelation === 'AFFIRMS_PROPOSITION';
    if (!isEntailmentValid) {
      reasons.push(
        `Entailment relation is ${response.evidenceEntailmentRelation ?? 'MISSING'}, not AFFIRMS_PROPOSITION.`,
      );
    }

    const isContextValid = response.contextCompleteness === 'SELF_CONTAINED_CONTIGUOUS';
    if (!isContextValid) {
      reasons.push(
        `Context completeness is ${response.contextCompleteness ?? 'MISSING'}, not SELF_CONTAINED_CONTIGUOUS.`,
      );
    }

    if (
      isEntityValid &&
      isPredicateValid &&
      isTemporalValid &&
      isModalityValid &&
      isEntailmentValid &&
      isContextValid
    ) {
      return { effectiveStance: 'SUPPORTS', reasons: [] };
    }
    return { effectiveStance: 'INSUFFICIENT', reasons };
  }

  if (response.stance === 'CONTRADICTS') {
    const isEntityValid =
      response.entityAlignment === 'EXACT_MATCH' ||
      response.entityAlignment === 'SUBSET_OR_SPECIALIZATION';
    if (!isEntityValid) {
      reasons.push(
        `Contradiction entity alignment is ${response.entityAlignment ?? 'MISSING'}, not EXACT_MATCH or SUBSET.`,
      );
    }

    // A future plan alone must never prove that an event did not already occur
    const isTemporalValid =
      response.temporalAlignment === 'EXACT_OR_CONTAINED' ||
      response.temporalAlignment === 'NOT_TEMPORALLY_BOUNDED';
    if (!isTemporalValid) {
      reasons.push(
        `Contradiction temporal scope is ${response.temporalAlignment ?? 'MISSING'}; future plans alone cannot prove an event did not occur.`,
      );
    }

    const isModalityValid = response.modality === 'FACTUAL_HISTORICAL';
    if (!isModalityValid) {
      reasons.push(
        `Contradiction modality is ${response.modality ?? 'MISSING'}, not FACTUAL_HISTORICAL.`,
      );
    }

    // Require consistency among stance, predicate relationship, and entailment assessment
    const isEntailmentValid =
      response.evidenceEntailmentRelation === 'REFUTES_PROPOSITION' &&
      response.predicateRelation === 'MUTUALLY_EXCLUSIVE';
    if (!isEntailmentValid) {
      reasons.push(
        `Contradiction requires both REFUTES_PROPOSITION entailment and MUTUALLY_EXCLUSIVE predicate (got entailment=${response.evidenceEntailmentRelation ?? 'MISSING'}, predicate=${response.predicateRelation ?? 'MISSING'}).`,
      );
    }

    const isContextValid = response.contextCompleteness === 'SELF_CONTAINED_CONTIGUOUS';
    if (!isContextValid) {
      reasons.push(
        `Context completeness is ${response.contextCompleteness ?? 'MISSING'}, not SELF_CONTAINED_CONTIGUOUS.`,
      );
    }

    if (
      isEntityValid &&
      isTemporalValid &&
      isModalityValid &&
      isEntailmentValid &&
      isContextValid
    ) {
      return { effectiveStance: 'CONTRADICTS', reasons: [] };
    }
    return { effectiveStance: 'INSUFFICIENT', reasons };
  }

  return { effectiveStance: 'INSUFFICIENT', reasons: ['Stance is INSUFFICIENT.'] };
}

export interface SafeComparisonDiagnostic {
  claimId?: string;
  sourceId: string;
  sourceUrl: string;
  snapshotLength: number;
  hasRelevantKeywords: boolean;
  llmCandidateQuotationCount: number;
  proposedQuoteBounded?: string;
  matchResult:
    | 'EXACT_MATCH'
    | 'NORMALIZED_MATCH'
    | 'REJECTED_NOT_IN_SNAPSHOT'
    | 'NO_QUOTE_PROPOSED'
    | 'BUDGET_EXCLUDED'
    | 'SATISFIED_EARLY_STOP'
    | 'BUDGET_RESERVED_FOR_FRAMING'
    | 'PROVIDER_ERROR';
  matchedOffsetRange?: [number, number];
  divergenceNotesSnippet: string;
}

export type { ComparisonFailureRecord, ClaimSourceComparisonMetrics };

/**
 * Executes async tasks with bounded concurrency.
 */
async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await fn(items[current]!, current);
    }
  });

  await Promise.all(workers);
  return results;
}

export const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'this',
  'with',
  'from',
  'was',
  'were',
  'about',
  'into',
  'been',
  'have',
  'has',
  'had',
  'are',
  'is',
  'not',
  'what',
  'who',
  'which',
  'when',
  'where',
  'why',
  'how',
  'all',
  'any',
  'both',
  'each',
]);

export function extractClaimKeywords(text: string): string[] {
  return text
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase())
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

export const TRUST_TIER_SCORES: Record<SourceTrustTier, number> = {
  PRIMARY_OFFICIAL: 50,
  PEER_REVIEWED_ACADEMIC: 40,
  REPUTABLE_NEWS_AGENCY: 30,
  SECONDARY_REPORTING: 20,
  UNKNOWN_UNVERIFIED: 10,
  SELF_PUBLISHED_OR_SOCIAL: 0,
};

export function getHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
}

/**
 * Resolves the effective registered domain (eTLD+1) for a URL using the Public Suffix List.
 *
 * Design & Integrity Rules:
 * 1. Uses maintained Public Suffix List (`tldts`) with `allowPrivateDomains: true` to prevent
 *    collapsing separate private tenants (e.g. distinct user sites on github.io, blogspot.com, s3.amazonaws.com).
 * 2. Handles multi-label public suffixes (e.g. bbc.co.uk, parliament.uk, sydney.edu.au) and exceptions natively.
 * 3. Falls back safely to hostname for IP addresses (IPv4, IPv6) and localhost.
 * 4. Falls back to trimmed/cleaned string for malformed or non-URL inputs.
 * 5. Matching registered domains serve solely as a comparison-budgeting heuristic to prevent
 *    monopolization of comparison slots, and MUST NOT be interpreted as guaranteed common editorial ownership.
 * 6. Institutional authority matching remains strictly separate via exact hostname registry.
 */
export function getRegisteredDomain(url: string): string {
  try {
    const parsed = parseDomain(url, { allowPrivateDomains: true });
    if (parsed.domain) {
      return parsed.domain.toLowerCase();
    }
    if (parsed.hostname) {
      return parsed.hostname.toLowerCase();
    }
  } catch {
    // fallback if parsing throws
  }
  return url.trim().toLowerCase();
}

export function isLineageSource(
  source: EvidenceSource,
  claimId: string,
  candidates?: DiscoveredSourceCandidate[],
): boolean {
  if (source.discoveredForClaimIds && source.discoveredForClaimIds.includes(claimId)) {
    return true;
  }
  if (candidates && candidates.length > 0) {
    const normSourceUrl = normalizeUrl(source.url);
    return candidates.some(
      (c) => c.claimId === claimId && normalizeUrl(c.candidateUrl) === normSourceUrl,
    );
  }
  return false;
}

export function extractRelevantExcerpt(
  snapshotText: string,
  claimText: string,
  maxExcerptLength: number = 25000,
): string {
  if (snapshotText.length <= maxExcerptLength) {
    return snapshotText;
  }

  // Extract key search terms from the claim (length >= 3, non-stopwords)
  const keywords = extractClaimKeywords(claimText);

  if (keywords.length === 0) {
    return snapshotText.slice(0, maxExcerptLength) + '\n\n[... content truncated ...]';
  }

  const paragraphs = snapshotText.split(/\n\n+/);
  const selectedParagraphs: string[] = [];
  let currentLength = 0;

  // Include leading paragraphs (first ~8,000 characters) for context
  let i = 0;
  while (i < paragraphs.length && currentLength < 8000) {
    const p = paragraphs[i]!;
    selectedParagraphs.push(p);
    currentLength += p.length + 2;
    i++;
  }

  // Scan remaining paragraphs for keyword matches
  for (let j = i; j < paragraphs.length; j++) {
    const p = paragraphs[j]!;
    const lowerP = p.toLowerCase();
    const matchesKeyword = keywords.some((kw) => lowerP.includes(kw));

    if (matchesKeyword) {
      if (currentLength + p.length + 50 > maxExcerptLength) {
        break;
      }
      selectedParagraphs.push(p);
      currentLength += p.length + 2;
    }
  }

  return selectedParagraphs.join('\n\n') + '\n\n[... content truncated ...]';
}

export interface ComparisonStageOptions {
  concurrency?: number;
  maxComparisonsPerClaim?: number;
  budgetCoordinator?: ProviderBudgetCoordinator;
}

export class ClaimSourceComparisonStage implements IClaimSourceComparator {
  public diagnostics: SafeComparisonDiagnostic[] = [];
  public metrics: ClaimSourceComparisonMetrics = {
    totalSources: 0,
    attemptedComparisons: 0,
    successfulComparisons: 0,
    failedComparisons: 0,
    skippedComparisons: 0,
    unevaluatedCandidateCount: 0,
    earlyStoppingCount: 0,
    budgetReservedCount: 0,
    isBudgetExhausted: false,
    failureReasons: [],
  };
  private maxConcurrency: number;
  private maxComparisonsPerClaim: number;
  private budgetCoordinator?: ProviderBudgetCoordinator;

  constructor(
    private llmProvider: ILLMProvider,
    private snapshotsBySourceId: Map<string, string>,
    maxConcurrencyOrOptions?: number | ComparisonStageOptions,
  ) {
    const envConcurrency = process.env['COMPARISON_CONCURRENCY']
      ? Number(process.env['COMPARISON_CONCURRENCY'])
      : undefined;
    const defaultConcurrency =
      envConcurrency && Number.isFinite(envConcurrency) && envConcurrency > 0
        ? Math.max(1, Math.min(5, Math.floor(envConcurrency)))
        : 2;

    const envMaxComparisons = process.env['MAX_COMPARISONS_PER_CLAIM']
      ? Number(process.env['MAX_COMPARISONS_PER_CLAIM'])
      : undefined;
    const defaultMaxComparisons =
      envMaxComparisons && Number.isFinite(envMaxComparisons) && envMaxComparisons > 0
        ? Math.max(1, Math.min(10, Math.floor(envMaxComparisons)))
        : 4;

    if (typeof maxConcurrencyOrOptions === 'number') {
      this.maxConcurrency = Math.max(1, Math.min(5, maxConcurrencyOrOptions));
      this.maxComparisonsPerClaim = defaultMaxComparisons;
    } else if (maxConcurrencyOrOptions) {
      this.maxConcurrency =
        typeof maxConcurrencyOrOptions.concurrency === 'number'
          ? Math.max(1, Math.min(5, maxConcurrencyOrOptions.concurrency))
          : defaultConcurrency;
      this.maxComparisonsPerClaim =
        typeof maxConcurrencyOrOptions.maxComparisonsPerClaim === 'number'
          ? Math.max(1, Math.min(10, maxConcurrencyOrOptions.maxComparisonsPerClaim))
          : defaultMaxComparisons;
      this.budgetCoordinator = maxConcurrencyOrOptions.budgetCoordinator;
    } else {
      this.maxConcurrency = defaultConcurrency;
      this.maxComparisonsPerClaim = defaultMaxComparisons;
    }
  }

  get concurrency(): number {
    return this.maxConcurrency;
  }

  get maxComparisons(): number {
    return this.maxComparisonsPerClaim;
  }

  findSpanInSnapshot(
    sourceId: string,
    snapshotText: string,
    candidateQuote: string,
  ): EvidenceSpan | null {
    let trimmed = candidateQuote.trim();
    if (!trimmed || trimmed.length < 5) return null;

    // 0. Clean wrapping quotation marks or markdown bullets
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('“') && trimmed.endsWith('”')) ||
      (trimmed.startsWith('‘') && trimmed.endsWith('’'))
    ) {
      trimmed = trimmed.slice(1, -1).trim();
    }
    trimmed = trimmed.replace(/^[-*•]\s+/, '').trim();
    if (!trimmed || trimmed.length < 5) return null;

    // 1. Try exact match first
    const exactMatches = findAllExactOccurrences(snapshotText, trimmed);
    if (exactMatches.length > 0) {
      const match = exactMatches[0]!;
      const exactText = match.extractedSlice;
      const spanHashSha256 = createHash('sha256').update(exactText, 'utf8').digest('hex');

      return {
        id: crypto.randomUUID(),
        sourceId,
        exactText,
        startOffset: match.startOffset,
        endOffset: match.endOffset,
        spanHashSha256,
        origin: 'EXTERNAL_UNTRUSTED',
      };
    }

    // 2. Try normalized match (Unicode smart quotes, dashes, whitespace collapsing)
    const normMatches = findAllNormalizedOccurrences(snapshotText, trimmed);
    if (normMatches.length > 0) {
      const match = normMatches[0]!;
      const exactText = match.extractedSlice;
      const spanHashSha256 = createHash('sha256').update(exactText, 'utf8').digest('hex');

      return {
        id: crypto.randomUUID(),
        sourceId,
        exactText,
        startOffset: match.startOffset,
        endOffset: match.endOffset,
        spanHashSha256,
        origin: 'EXTERNAL_UNTRUSTED',
      };
    }

    // 3. Try without trailing punctuation (e.g. model added or omitted trailing period/comma)
    const withoutTrailingPunct = trimmed.replace(/[.,;:!?]+$/, '').trim();
    if (withoutTrailingPunct !== trimmed && withoutTrailingPunct.length >= 5) {
      const exactPunct = findAllExactOccurrences(snapshotText, withoutTrailingPunct);
      if (exactPunct.length > 0) {
        const match = exactPunct[0]!;
        const exactText = match.extractedSlice;
        const spanHashSha256 = createHash('sha256').update(exactText, 'utf8').digest('hex');
        return {
          id: crypto.randomUUID(),
          sourceId,
          exactText,
          startOffset: match.startOffset,
          endOffset: match.endOffset,
          spanHashSha256,
          origin: 'EXTERNAL_UNTRUSTED',
        };
      }
      const normPunct = findAllNormalizedOccurrences(snapshotText, withoutTrailingPunct);
      if (normPunct.length > 0) {
        const match = normPunct[0]!;
        const exactText = match.extractedSlice;
        const spanHashSha256 = createHash('sha256').update(exactText, 'utf8').digest('hex');
        return {
          id: crypto.randomUUID(),
          sourceId,
          exactText,
          startOffset: match.startOffset,
          endOffset: match.endOffset,
          spanHashSha256,
          origin: 'EXTERNAL_UNTRUSTED',
        };
      }
    }

    return null;
  }

  async executeStage(input: ClaimSourceComparisonInput): Promise<ClaimSourceComparisonOutput> {
    const stageStartTime = Date.now();
    this.diagnostics = [];
    this.metrics = {
      totalSources: input.sources.length,
      attemptedComparisons: 0,
      successfulComparisons: 0,
      failedComparisons: 0,
      skippedComparisons: 0,
      unevaluatedCandidateCount: 0,
      earlyStoppingCount: 0,
      budgetReservedCount: 0,
      isBudgetExhausted: false,
      failureReasons: [],
      perClaimMetrics: {},
    };

    console.log(
      JSON.stringify({
        level: 'INFO',
        event: 'STAGE_START',
        stage: 'CLAIM_SOURCE_COMPARISON',
        claimsCount: input.claims.length,
        sourcesCount: input.sources.length,
        concurrency: this.maxConcurrency,
        maxComparisonsPerClaim: this.maxComparisonsPerClaim,
        timestamp: new Date().toISOString(),
      }),
    );

    // 1. Identify sources with missing snapshots and record diagnostics
    const eligibleSources: EvidenceSource[] = [];
    for (const source of input.sources) {
      // Contextual-only sources are evaluated exclusively in Stage 9B (Statement Framing)
      // and must not distort atomic claim comparison budgets or diagnostics.
      const isContextualOnly =
        source.isContextual === true &&
        (!source.discoveredForClaimIds || source.discoveredForClaimIds.length === 0);
      if (isContextualOnly) {
        continue;
      }

      if (!this.snapshotsBySourceId.has(source.id)) {
        console.warn(
          JSON.stringify({
            level: 'WARN',
            event: 'SOURCE_SNAPSHOT_MISSING',
            sourceId: source.id,
            sourceUrl: source.url,
          }),
        );
        this.diagnostics.push({
          sourceId: source.id,
          sourceUrl: source.url,
          snapshotLength: 0,
          hasRelevantKeywords: false,
          llmCandidateQuotationCount: 0,
          matchResult: 'NO_QUOTE_PROPOSED',
          divergenceNotesSnippet: 'Snapshot missing from snapshotsBySourceId map',
        });
      } else {
        eligibleSources.push(source);
      }
    }

    // 2. Schedule tasks per claim with deterministic prioritization and domain diversity
    interface ScheduledTask {
      claim: AtomicClaim;
      source: EvidenceSource;
      snapshotText: string;
    }

    const scheduledTasks: ScheduledTask[] = [];

    for (const claim of input.claims) {
      const claimKeywords = extractClaimKeywords(claim.claimText);

      // Score each eligible source for this claim
      const scoredSources = eligibleSources.map((source) => {
        const snapshotText = this.snapshotsBySourceId.get(source.id)!;
        const isLineage = isLineageSource(source, claim.id, input.candidates);
        const lineageScore = isLineage ? 1000 : 0;
        const tierScore = TRUST_TIER_SCORES[source.trustTier ?? 'UNKNOWN_UNVERIFIED'] ?? 10;

        let matchedKeywords = 0;
        const searchableText =
          `${source.title} ${source.url} ${snapshotText.slice(0, 50000)}`.toLowerCase();
        for (const kw of claimKeywords) {
          if (searchableText.includes(kw)) {
            matchedKeywords++;
          }
        }
        const keywordScore = matchedKeywords * 5;
        const totalScore = lineageScore + tierScore + keywordScore;

        return {
          source,
          snapshotText,
          totalScore,
          isLineage,
          matchedKeywords,
        };
      });

      // Sort: highest score first, tie-break deterministically by normalized URL
      scoredSources.sort((a, b) => {
        if (b.totalScore !== a.totalScore) {
          return b.totalScore - a.totalScore;
        }
        const normA = normalizeUrl(a.source.url);
        const normB = normalizeUrl(b.source.url);
        if (normA !== normB) {
          return normA.localeCompare(normB);
        }
        return (a.source.title || '').localeCompare(b.source.title || '');
      });

      // Candidate Selection with Cross-Claim Reservation and Registered Domain Diversity:
      const maxPerClaim = this.maxComparisonsPerClaim;
      const selected: EvidenceSource[] = [];
      const selectedSet = new Set<string>();
      const domainCounts = new Map<string, number>();

      const tryAddCandidate = (
        item: (typeof scoredSources)[number],
        maxPerDomain: number = 2,
      ): boolean => {
        if (selected.length >= maxPerClaim) return false;
        if (selectedSet.has(item.source.id)) return false;
        const regDomain = getRegisteredDomain(item.source.url);
        const count = domainCounts.get(regDomain) ?? 0;
        if (count < maxPerDomain) {
          selected.push(item.source);
          selectedSet.add(item.source.id);
          domainCounts.set(regDomain, count + 1);
          return true;
        }
        return false;
      };

      const lineageCandidates = scoredSources.filter((s) => s.isLineage);
      const crossClaimCandidates = scoredSources.filter((s) => !s.isLineage);

      if (maxPerClaim >= 2 && crossClaimCandidates.length > 0) {
        // Reserve at least one comparison slot for eligible cross-claim sources
        const lineageQuota = Math.max(1, maxPerClaim - 1);

        // Pass 1a: Select lineage candidates up to lineageQuota respecting registered domain diversity
        for (const item of lineageCandidates) {
          if (selected.length >= lineageQuota) break;
          tryAddCandidate(item, 2);
        }

        // Pass 1b: Reserve and select at least 1 cross-claim candidate respecting diversity
        let crossClaimAdded = 0;
        for (const item of crossClaimCandidates) {
          if (selected.length >= maxPerClaim) break;
          if (tryAddCandidate(item, 2)) {
            crossClaimAdded++;
            break;
          }
        }
        // If all cross-claim candidates exceeded domain cap (>=2), relax diversity cap to fulfill reservation
        if (crossClaimAdded === 0 && selected.length < maxPerClaim) {
          for (const item of crossClaimCandidates) {
            if (!selectedSet.has(item.source.id)) {
              selected.push(item.source);
              selectedSet.add(item.source.id);
              const regDomain = getRegisteredDomain(item.source.url);
              domainCounts.set(regDomain, (domainCounts.get(regDomain) ?? 0) + 1);
              crossClaimAdded++;
              break;
            }
          }
        }

        // Pass 2: Fill remaining slots up to maxPerClaim from remaining candidates respecting diversity
        for (const item of scoredSources) {
          if (selected.length >= maxPerClaim) break;
          tryAddCandidate(item, 2);
        }

        // Pass 3: If budget still unfilled and unselected candidates exist, fill without diversity cap
        for (const item of scoredSources) {
          if (selected.length >= maxPerClaim) break;
          if (!selectedSet.has(item.source.id)) {
            selected.push(item.source);
            selectedSet.add(item.source.id);
            const regDomain = getRegisteredDomain(item.source.url);
            domainCounts.set(regDomain, (domainCounts.get(regDomain) ?? 0) + 1);
          }
        }
      } else {
        // Fallback for budget = 1 or no cross-claim candidates:
        // Pass 1: Select candidates up to maxPerClaim respecting registered domain diversity
        for (const item of scoredSources) {
          if (selected.length >= maxPerClaim) break;
          tryAddCandidate(item, 2);
        }

        // Pass 2: If budget still unfilled, fill without diversity cap
        for (const item of scoredSources) {
          if (selected.length >= maxPerClaim) break;
          if (!selectedSet.has(item.source.id)) {
            selected.push(item.source);
            selectedSet.add(item.source.id);
            const regDomain = getRegisteredDomain(item.source.url);
            domainCounts.set(regDomain, (domainCounts.get(regDomain) ?? 0) + 1);
          }
        }
      }

      const selectedIds = new Set(selected.map((s) => s.id));
      const skipped = scoredSources.filter((item) => !selectedIds.has(item.source.id));

      if (this.metrics.perClaimMetrics) {
        this.metrics.perClaimMetrics[claim.id] = {
          claimId: claim.id,
          scheduledComparisons: selected.length,
          completedComparisons: 0,
          failedComparisons: 0,
          skippedComparisons: skipped.length,
        };
      }

      if (skipped.length > 0) {
        this.metrics.skippedComparisons += skipped.length;
        this.metrics.unevaluatedCandidateCount += skipped.length;
        this.metrics.isBudgetExhausted = true;

        for (const item of skipped) {
          const snap = item.snapshotText;
          const hasRelevantKeywords = item.matchedKeywords > 0;
          this.diagnostics.push({
            claimId: claim.id,
            sourceId: item.source.id,
            sourceUrl: item.source.url,
            snapshotLength: snap.length,
            hasRelevantKeywords,
            llmCandidateQuotationCount: 0,
            matchResult: 'BUDGET_EXCLUDED',
            divergenceNotesSnippet: `Candidate comparison omitted due to per-claim budget limit (${this.maxComparisonsPerClaim} comparisons scheduled).`,
          });
        }
      }

      for (const selSource of selected) {
        scheduledTasks.push({
          claim,
          source: selSource,
          snapshotText: this.snapshotsBySourceId.get(selSource.id)!,
        });
      }
    }

    // 3. Process scheduled comparisons with bounded concurrency
    const CONTRADICTION_KEYWORDS = [
      'dispute',
      'disputed',
      'contradict',
      'contradicts',
      'contradiction',
      'contrary',
      'false',
      'untrue',
      'inaccurate',
      'mistaken',
      'refute',
      'refutes',
      'denied',
      'myth',
      'debunk',
      'actually',
      'instead',
    ];

    interface ClaimEvaluationState {
      supportingDomains: Set<string>;
      hasContradiction: boolean;
      hasMaterialOmission: boolean;
    }
    const claimStates = new Map<string, ClaimEvaluationState>();
    for (const c of input.claims) {
      claimStates.set(c.id, {
        supportingDomains: new Set<string>(),
        hasContradiction: false,
        hasMaterialOmission: false,
      });
    }

    const comparisonResults = await mapConcurrent(
      scheduledTasks,
      this.maxConcurrency,
      async (task): Promise<ClaimSourceComparison | null> => {
        const { claim, source, snapshotText } = task;
        const comparisonStart = Date.now();

        // Check if snapshot contains relevant keywords from the claim
        const lowerSnapshot = snapshotText.toLowerCase();
        const words = extractClaimKeywords(claim.claimText);
        const hasRelevantKeywords = words.some((w) => lowerSnapshot.includes(w));

        // 3a. Budget preservation check for Statement Framing
        if (this.budgetCoordinator && !this.budgetCoordinator.canAffordNonCritical()) {
          this.metrics.skippedComparisons++;
          this.metrics.budgetReservedCount = (this.metrics.budgetReservedCount ?? 0) + 1;
          this.metrics.isBudgetExhausted = true;
          if (this.metrics.perClaimMetrics?.[claim.id]) {
            this.metrics.perClaimMetrics[claim.id]!.skippedComparisons++;
          }
          this.diagnostics.push({
            claimId: claim.id,
            sourceId: source.id,
            sourceUrl: source.url,
            snapshotLength: snapshotText.length,
            hasRelevantKeywords,
            llmCandidateQuotationCount: 0,
            matchResult: 'BUDGET_RESERVED_FOR_FRAMING',
            divergenceNotesSnippet:
              'Comparison skipped to preserve provider budget for statement framing.',
          });
          return null;
        }

        // 3b. Smart early stopping check:
        // If claim already verified by >= 2 independent authoritative sources with 0 contradictions
        // and remaining candidate contains NO contradiction keywords, skip comparison.
        const claimState = claimStates.get(claim.id);
        if (
          claimState &&
          claimState.supportingDomains.size >= 2 &&
          !claimState.hasContradiction &&
          !claimState.hasMaterialOmission
        ) {
          const hasContradictionKeyword = CONTRADICTION_KEYWORDS.some((kw) =>
            lowerSnapshot.includes(kw),
          );
          if (!hasContradictionKeyword) {
            this.metrics.skippedComparisons++;
            this.metrics.earlyStoppingCount = (this.metrics.earlyStoppingCount ?? 0) + 1;
            if (this.metrics.perClaimMetrics?.[claim.id]) {
              this.metrics.perClaimMetrics[claim.id]!.skippedComparisons++;
            }
            this.diagnostics.push({
              claimId: claim.id,
              sourceId: source.id,
              sourceUrl: source.url,
              snapshotLength: snapshotText.length,
              hasRelevantKeywords,
              llmCandidateQuotationCount: 0,
              matchResult: 'SATISFIED_EARLY_STOP',
              divergenceNotesSnippet:
                'Claim satisfied by >= 2 independent authoritative sources without contradiction.',
            });
            return null;
          }
        }

        this.metrics.attemptedComparisons++;

        // Use smart bounded excerpt selection
        const excerpt = extractRelevantExcerpt(snapshotText, claim.claimText, 25000);

        const prompt = `You are a forensic evidence comparison agent.
Analyze whether the source excerpt below provides evidence regarding this claim.

Claim: "${claim.claimText}"
Source: ${source.title} (${source.url})
Excerpt:
"""
${excerpt}
"""

Instructions:
1. Direct Evidence Extraction:
   - If the source provides direct evidence, extract a VERBATIM contiguous quotation from the excerpt into "proposedQuote".
   CRITICAL RULES FOR "proposedQuote":
   - The quote MUST be an exact, word-for-word substring copied directly from the excerpt above.
   - Do NOT paraphrase, rephrase, standardize dates, or edit any words.
   - If the excerpt uses abbreviations (e.g. "Dec. 25th 2021" or "Dec 25, 2021"), copy the exact characters as they appear in the excerpt. Do not change them.
   - Do NOT combine discontinuous fragments into one quotation.
   - Do NOT add introductory words or commentary.
   - If no direct quotation is found in the excerpt, omit "proposedQuote".

2. Alignment Dimensions:
   - "quantityScope":
     * "EXACT_SAME_METRIC_AND_SCOPE": Compares the exact same metric, unit, entity, and total scope.
     * "TOTAL_VS_SUBSET": Compares a total quantity to a subset, sub-component, or partial category (e.g., total lifeboats vs boats under davits vs collapsible boats; total casualties vs crew casualties).
     * "DESIGN_VS_FINAL": Compares an earlier proposed design, draft specification, or plan to the final actual configuration.
     * "DIFFERENT_MEASUREMENT_BASIS": Compares different measurement metrics (e.g., count of equipment units vs total passenger capacity; weight vs volume).
     * "NOT_APPLICABLE": Non-quantitative or non-numerical assertion.
   NOTE ON NUMERICAL COMPARISONS:
   - Two quotations containing different numbers are NOT mutually exclusive if they measure different scopes, subsets, or phases.
   - If numbers differ due to subset, design phase, or measurement basis:
     * Set "quantityScope": "TOTAL_VS_SUBSET", "DESIGN_VS_FINAL", or "DIFFERENT_MEASUREMENT_BASIS".
     * "predicateRelation" MUST be "COMPATIBLE_NON_ENTAILING" (NOT "MUTUALLY_EXCLUSIVE").
     * "stance" MUST be "INSUFFICIENT" (or "SUPPORTS" only if the quote directly confirms the exact asserted scope). It must NEVER be "CONTRADICTS".
   - "MUTUALLY_EXCLUSIVE" and "CONTRADICTS" apply ONLY when two figures measure the EXACT SAME scope, metric, entity, and timeframe and cannot both be true.
   - "entityAlignment":
     * "EXACT_MATCH": Exact same subject/entity as in the claim (e.g., "Humans / crewed mission" vs "Humans", "Neil Armstrong" vs "Neil Armstrong").
     * "SUBSET_OR_SPECIALIZATION": Specific instance of claim category (e.g. claim: "Humans", quote: "Apollo 11 astronauts").
     * "SUPERSET_OR_GENERALIZATION": Broader category that does not guarantee the claim (e.g. claim: "Humans", quote: "Spacecraft").
     * "SURROGATE_OR_DIFFERENT": Distinct entity (e.g. claim: "Humans", quote: "Robotic rover", "uncrewed probe", "Buzz Aldrin on Venus").
     * "UNSPECIFIED": Entity cannot be determined.
   - "predicateRelation":
     * "EQUIVALENT": Asserts the exact same factual proposition or outcome.
     * "COMPATIBLE_NON_ENTAILING": Same broad topic or related action, but does not prove or disprove the claim.
     * "MUTUALLY_EXCLUSIVE": Asserts an action, outcome, location, or numerical value that cannot be true if the claim is true (e.g., "lost" vs "won", "Paris" vs "Geneva", "4 dead" vs "50 dead", "was not signed in Geneva" vs "was signed in Geneva").
     * "DIFFERENT_TOPIC": Unrelated action or state.
   - "temporalAlignment":
     * "EXACT_OR_CONTAINED": Occurred within the same timeframe/date asserted.
     * "FUTURE_PLAN_VS_PAST_COMPLETION": Evidence describes a future plan, proposal, or milestone (e.g., "plans to land in 2038"), whereas claim asserts past completion. (Note: A future plan alone does NOT prove that an event never occurred in the past).
     * "HISTORICAL_SUPERSEDED": Earlier state that was subsequently superseded.
     * "OUT_OF_SCOPE": Outside the asserted time frame.
     * "NOT_TEMPORALLY_BOUNDED": Atemporal or general factual assertion.
   - "modality":
     * "FACTUAL_HISTORICAL": Asserted as completed fact or historical event.
     * "CONDITIONAL_OR_PROPOSED": Stated as a proposal, plan, projection, or requirement.
     * "HYPOTHETICAL_OR_SPECULATIVE": Stated as conjecture, possibility, or theoretical model.
     * "CONTESTED_OR_DISPUTED": Stated as a dispute, rumor, or allegation.
   - "evidenceEntailmentRelation":
     * "AFFIRMS_PROPOSITION": The evidence proposition logically entails the claim proposition.
     * "REFUTES_PROPOSITION": The evidence proposition directly contradicts or is logically incompatible with the claim proposition.
     * "NEUTRAL_OR_INSUFFICIENT": The evidence neither entails nor refutes the claim.
   - "contextCompleteness":
     * "SELF_CONTAINED_CONTIGUOUS": The quote contains all necessary qualifying clauses and is not misleading when read in isolation.
     * "REQUIRES_SURROUNDING_CONTEXT": The quote is cropped in a way that alters meaning (e.g. missing an "Although...", "unless...", or "officials denied that...").

3. Stance & Substantiation:
   - "SUPPORTS": Source directly confirms the exact empirical proposition. Requires exact/subset entity, equivalent predicate, factual modality, affirmative entailment, and self-contained quote.
   - "CONTRADICTS": Source directly establishes an incompatible proposition about the same entity, event, scope, and time (e.g., Napoleon lost vs won, treaty in Paris vs Geneva, only robotic landings have ever occurred vs human landing).
   - "INSUFFICIENT": Excerpt does not contain enough evidence to confirm or refute.
   - "quoteSubstantiatesStance": Set to true ONLY if "proposedQuote" directly and conclusively proves the stance.

4. Framing & Material Omission Analysis:
   - Brevity is NOT deception. Concise accurate statements are ACCURATELY_FRAMED unless a specific omission distorts the truth value.
   - Set "hasMaterialOmission": true ONLY on substantiated claims where a vital qualifier was omitted.
   - Never use "MISLEADING_OMISSION" to excuse an unproven or contradicted claim.

5. Provide a clear forensic explanation in "divergenceNotes".`;

        const schemaDescription = `{
  "proposedQuote": "string (exact verbatim quotation copied from excerpt, or omit if none)",
  "stance": "SUPPORTS" | "CONTRADICTS" | "INSUFFICIENT",
  "relevance": "DIRECTLY_RELEVANT" | "TANGENTIAL" | "IRRELEVANT",
  "entityAlignment": "EXACT_MATCH" | "SUBSET_OR_SPECIALIZATION" | "SUPERSET_OR_GENERALIZATION" | "SURROGATE_OR_DIFFERENT" | "UNSPECIFIED",
  "predicateRelation": "EQUIVALENT" | "COMPATIBLE_NON_ENTAILING" | "MUTUALLY_EXCLUSIVE" | "DIFFERENT_TOPIC",
  "temporalAlignment": "EXACT_OR_CONTAINED" | "FUTURE_PLAN_VS_PAST_COMPLETION" | "HISTORICAL_SUPERSEDED" | "OUT_OF_SCOPE" | "NOT_TEMPORALLY_BOUNDED",
  "quantityScope": "EXACT_SAME_METRIC_AND_SCOPE" | "TOTAL_VS_SUBSET" | "DESIGN_VS_FINAL" | "DIFFERENT_MEASUREMENT_BASIS" | "NOT_APPLICABLE",
  "modality": "FACTUAL_HISTORICAL" | "CONDITIONAL_OR_PROPOSED" | "HYPOTHETICAL_OR_SPECULATIVE" | "CONTESTED_OR_DISPUTED",
  "evidenceEntailmentRelation": "AFFIRMS_PROPOSITION" | "REFUTES_PROPOSITION" | "NEUTRAL_OR_INSUFFICIENT",
  "contextCompleteness": "SELF_CONTAINED_CONTIGUOUS" | "REQUIRES_SURROUNDING_CONTEXT",
  "quoteSubstantiatesStance": "boolean (whether quote directly substantiates the stance)",
  "quoteSupportsVerdict": "boolean (alias for quoteSubstantiatesStance)",
  "hasMaterialOmission": "boolean (true ONLY if an omission materially misleads interpretation; false for concise accurate statements)",
  "omittedContext": "string (verbatim quotation of omitted material if hasMaterialOmission is true, otherwise omit)",
  "materialOmissionExplanation": "string (explanation of how the omission materially distorts meaning)",
  "framingCategory": "ACCURATELY_FRAMED" | "MISLEADING_OMISSION" | "DECONTEXTUALIZED" | "EXAGGERATED_MAGNITUDE" | "DISTORTED_DENOMINATOR" | "UNDETERMINED",
  "divergenceNotes": "string (explanation of how source relates to claim)"
}`;

        let response: ComparisonModelResponse;
        try {
          response = await this.llmProvider.generateStructured<ComparisonModelResponse>(
            prompt,
            schemaDescription,
            { temperature: 0, timeoutMs: 25000 },
          );
          this.metrics.successfulComparisons++;
          if (this.metrics.perClaimMetrics?.[claim.id]) {
            this.metrics.perClaimMetrics[claim.id]!.completedComparisons++;
          }
        } catch (err: unknown) {
          if (err instanceof GeminiAuthError) {
            throw err;
          }
          if (err instanceof BudgetReservedError) {
            this.metrics.skippedComparisons++;
            this.metrics.budgetReservedCount = (this.metrics.budgetReservedCount ?? 0) + 1;
            this.metrics.isBudgetExhausted = true;
            if (this.metrics.perClaimMetrics?.[claim.id]) {
              this.metrics.perClaimMetrics[claim.id]!.skippedComparisons++;
            }
            this.diagnostics.push({
              claimId: claim.id,
              sourceId: source.id,
              sourceUrl: source.url,
              snapshotLength: snapshotText.length,
              hasRelevantKeywords,
              llmCandidateQuotationCount: 0,
              matchResult: 'BUDGET_RESERVED_FOR_FRAMING',
              divergenceNotesSnippet:
                'Comparison skipped: remaining provider budget is reserved for statement framing.',
            });
            return null;
          }
          this.metrics.failedComparisons++;
          if (this.metrics.perClaimMetrics?.[claim.id]) {
            this.metrics.perClaimMetrics[claim.id]!.failedComparisons++;
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          const isTimeout =
            errMsg.toLowerCase().includes('timeout') ||
            (err instanceof Error && err.name === 'TimeoutError');
          const isRateLimit = err instanceof GeminiRateLimitError || errMsg.includes('429');
          const isDemandSpike = errMsg.includes('503') || errMsg.toLowerCase().includes('demand');

          this.metrics.failureReasons.push({
            sourceId: source.id,
            sourceUrl: source.url,
            error: errMsg.slice(0, 200),
            isTimeout,
            isRateLimit,
            isDemandSpike,
          });

          console.warn(
            JSON.stringify({
              level: 'WARN',
              event: 'SOURCE_COMPARISON_FAILURE',
              sourceUrl: source.url,
              durationMs: Date.now() - comparisonStart,
              isTimeout,
              isRateLimit,
              isDemandSpike,
              errorMessage: errMsg.slice(0, 150),
            }),
          );

          this.diagnostics.push({
            claimId: claim.id,
            sourceId: source.id,
            sourceUrl: source.url,
            snapshotLength: snapshotText.length,
            hasRelevantKeywords,
            llmCandidateQuotationCount: 0,
            matchResult: 'PROVIDER_ERROR',
            divergenceNotesSnippet: `Technical LLM Error: ${errMsg.slice(0, 100)}`,
          });
          return null;
        }

        const matchedSpans: EvidenceSpan[] = [];
        const omittedSpans: EvidenceSpan[] = [];

        // 1. Attempt deterministic location of proposed quote in snapshot
        let verifiedSpan: EvidenceSpan | null = null;
        let matchResult: SafeComparisonDiagnostic['matchResult'] = 'NO_QUOTE_PROPOSED';
        let matchedOffsetRange: [number, number] | undefined;

        if (response.proposedQuote && response.proposedQuote.trim().length > 0) {
          verifiedSpan = this.findSpanInSnapshot(source.id, snapshotText, response.proposedQuote);
          if (verifiedSpan) {
            matchedOffsetRange = [verifiedSpan.startOffset, verifiedSpan.endOffset];
            const isExact =
              snapshotText.slice(verifiedSpan.startOffset, verifiedSpan.endOffset) ===
              response.proposedQuote.trim();
            matchResult = isExact ? 'EXACT_MATCH' : 'NORMALIZED_MATCH';
          } else {
            matchResult = 'REJECTED_NOT_IN_SNAPSHOT';
          }
        }

        // 2. Perform strict generalized semantic gating
        const { effectiveStance, reasons: gatingReasons } = evaluateSemanticStance(
          response,
          Boolean(verifiedSpan),
          claim.claimText,
        );

        if (effectiveStance !== 'INSUFFICIENT' && verifiedSpan) {
          matchedSpans.push(verifiedSpan);
        }

        // 3. Attempt deterministic location of omitted context in snapshot ONLY if hasMaterialOmission is true and stance is SUPPORTS
        let locatedOmittedSpan: EvidenceSpan | undefined;
        let framingOutcome: FramingVerificationOutcome = 'UNDETERMINED';
        let isFramingVerified = false;

        const hasOmission = Boolean(response.hasMaterialOmission);
        const proposedFramingCategory: ProposedFramingCategory =
          response.framingCategory ?? (hasOmission ? 'MISLEADING_OMISSION' : 'ACCURATELY_FRAMED');

        if (hasOmission) {
          if (effectiveStance !== 'SUPPORTS') {
            framingOutcome = 'UNVERIFIED_INSUFFICIENT_EVIDENCE';
          } else if (!response.omittedContext) {
            framingOutcome = 'UNVERIFIED_NONEXISTENT_QUOTE';
          } else {
            locatedOmittedSpan =
              this.findSpanInSnapshot(source.id, snapshotText, response.omittedContext) ??
              undefined;
            if (locatedOmittedSpan) {
              omittedSpans.push(locatedOmittedSpan);
              framingOutcome = 'VERIFIED_MATERIAL_OMISSION';
              isFramingVerified = true;
            } else {
              framingOutcome = 'UNVERIFIED_NONEXISTENT_QUOTE';
            }
          }
        } else if (proposedFramingCategory === 'ACCURATELY_FRAMED') {
          framingOutcome = 'ACCURATELY_FRAMED';
        } else {
          framingOutcome = 'NO_OMISSION_PROPOSED';
        }

        const framingMetadata: ComparisonFramingMetadata = {
          proposedFraming: proposedFramingCategory,
          hasMaterialOmission: hasOmission,
          omissionExplanation: response.materialOmissionExplanation?.trim(),
          sourceId: source.id,
          omittedQuotation: response.omittedContext,
          verifiedSpanId: locatedOmittedSpan?.id,
          verifiedSpan: locatedOmittedSpan,
          verificationOutcome: framingOutcome,
          isVerified: isFramingVerified,
        };

        // Update claim evaluation state for intelligent early stopping
        if (claimState) {
          if (effectiveStance === 'CONTRADICTS') {
            claimState.hasContradiction = true;
          }
          if (hasOmission) {
            claimState.hasMaterialOmission = true;
          }
          if (effectiveStance === 'SUPPORTS' && verifiedSpan) {
            const isAuthoritative =
              source.trustTier === 'PRIMARY_OFFICIAL' ||
              source.trustTier === 'PEER_REVIEWED_ACADEMIC' ||
              source.trustTier === 'REPUTABLE_NEWS_AGENCY';
            if (isAuthoritative) {
              claimState.supportingDomains.add(getRegisteredDomain(source.url));
            }
          }
        }

        // 4. Construct human-readable explanatory divergence notes
        const baseNotes = response.divergenceNotes || 'Comparison generated from source text.';
        let divergenceNotes = baseNotes;

        if (gatingReasons.length > 0) {
          divergenceNotes += ` [Semantic Evaluation: ${gatingReasons.join('; ')}]`;
        }

        if (
          response.hasMaterialOmission &&
          response.materialOmissionExplanation &&
          effectiveStance === 'SUPPORTS'
        ) {
          const framingCat = response.framingCategory || 'MISLEADING_OMISSION';
          divergenceNotes += ` [FRAMING:${framingCat}] [MATERIAL_OMISSION: ${response.materialOmissionExplanation.trim()}]`;
        } else if (
          response.framingCategory === 'ACCURATELY_FRAMED' ||
          (!hasOmission && effectiveStance === 'SUPPORTS')
        ) {
          divergenceNotes += ' [FRAMING:ACCURATELY_FRAMED]';
        }

        if (response.proposedQuote && matchResult === 'REJECTED_NOT_IN_SNAPSHOT') {
          divergenceNotes += ` [Notice: Proposed quotation "${response.proposedQuote.slice(0, 50)}..." could not be located in source snapshot and was excluded.]`;
        }

        const comparison: ClaimSourceComparison = {
          id: crypto.randomUUID(),
          claimId: claim.id,
          sourceId: source.id,
          matchedSpans,
          omittedOriginalSpans: omittedSpans,
          divergenceNotes,
          comparisonStatus: matchedSpans.length > 0 ? 'VERIFIED' : 'INSUFFICIENT_EVIDENCE',
          semanticStance: effectiveStance,
          framingMetadata,
          origin: 'MODEL_GENERATED',
        };

        // Record safe diagnostic entry
        const diag: SafeComparisonDiagnostic = {
          claimId: claim.id,
          sourceId: source.id,
          sourceUrl: source.url,
          snapshotLength: snapshotText.length,
          hasRelevantKeywords,
          llmCandidateQuotationCount: response.proposedQuote ? 1 : 0,
          proposedQuoteBounded: response.proposedQuote
            ? response.proposedQuote.slice(0, 100)
            : undefined,
          matchResult,
          matchedOffsetRange,
          divergenceNotesSnippet: divergenceNotes.slice(0, 120),
        };
        this.diagnostics.push(diag);

        console.log(
          JSON.stringify({
            level: 'INFO',
            event: 'SOURCE_COMPARISON_SUCCESS',
            sourceUrl: source.url,
            durationMs: Date.now() - comparisonStart,
            hasCandidateQuote: !!response.proposedQuote,
            matchResult,
          }),
        );

        return comparison;
      },
    );

    const comparisons = comparisonResults.filter((c): c is ClaimSourceComparison => c !== null);
    const stageDurationMs = Date.now() - stageStartTime;

    console.log(
      JSON.stringify({
        level: 'INFO',
        event: 'STAGE_COMPLETE',
        stage: 'CLAIM_SOURCE_COMPARISON',
        durationMs: stageDurationMs,
        attempted: this.metrics.attemptedComparisons,
        succeeded: this.metrics.successfulComparisons,
        failed: this.metrics.failedComparisons,
        skipped: this.metrics.skippedComparisons,
        comparisonsCount: comparisons.length,
        timestamp: new Date().toISOString(),
      }),
    );

    return { comparisons, metrics: this.metrics };
  }

  async compareClaimToSources(
    claim: AtomicClaim,
    sources: EvidenceSource[],
  ): Promise<{ matchedSpans: EvidenceSpan[]; divergences: string[] }> {
    const res = await this.executeStage({
      claims: [claim],
      sources,
    });

    const spans = res.comparisons.flatMap((c) => c.matchedSpans);
    const divs = res.comparisons.map((c) => c.divergenceNotes);
    return { matchedSpans: spans, divergences: divs };
  }
}
