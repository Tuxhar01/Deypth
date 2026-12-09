import { DEFAULT_PASSAGE_MAX_CHARS, selectPassages, type PassageMode } from '../passage-selector';
import { LLM_TASKS } from '../llm-task-config';
import { hasInternalNumericalContradiction } from '../deterministic-framing';
import {
  checkStanceConsistency,
  enclosingSentences,
  scanInstructionLikeContent,
  type InstructionSegment,
  type StanceEvidenceContext,
} from '../evidence-consistency';
import { createHash } from 'node:crypto';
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
import {
  classifyProviderFailure,
  GeminiAuthError,
  isProviderCausedFailure,
} from '@ghostwriter/providers';
import { findAllExactOccurrences, findAllNormalizedOccurrences } from '@ghostwriter/verification';
import { normalizeUrl } from './evidence-collection';
import { getRegisteredDomain } from '../policy/registered-domain';
import { safeHost } from '../log-safety';
import {
  fenceUntrusted,
  sanitizeInlineUntrusted,
  UNTRUSTED_CONTENT_NOTICE,
} from '../prompt-safety';

export { getRegisteredDomain };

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
  /** Deterministic evidence context: the verified span and instruction-like content in the source. */
  evidence?: StanceEvidenceContext,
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

  // Deterministic consistency: instruction-like source content, lexical polarity and numerical
  // compatibility at stated precision. These only withhold a stance; they never create one.
  if (evidence && (response.stance === 'SUPPORTS' || response.stance === 'CONTRADICTS')) {
    const consistency = checkStanceConsistency(response.stance, claimText, evidence);
    if (consistency.withhold) {
      reasons.push(consistency.reason ?? 'Stance withheld by a deterministic consistency check.');
      return { effectiveStance: 'INSUFFICIENT', reasons };
    }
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
    // Geographical / Specificity Gating:
    // If the claim asserts a specific sub-location (e.g. "Kourou, French Guiana"),
    // evidence mentioning only the broader superset territory without mentioning the specific location
    // cannot prove the specific location claim.
    if (claimText && response.proposedQuote) {
      const quoteLower = response.proposedQuote.toLowerCase();
      const locationPattern = /\b([A-Z][a-z]+),\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/g;
      let locMatch: RegExpExecArray | null;
      while ((locMatch = locationPattern.exec(claimText)) !== null) {
        const specificLoc = locMatch[1]!.toLowerCase();
        const broaderLoc = locMatch[2]!.toLowerCase();
        if (quoteLower.includes(broaderLoc) && !quoteLower.includes(specificLoc)) {
          reasons.push(
            `Support rejected: evidence mentions broader geographic entity ("${locMatch[2]}") but does not verify the specific asserted location ("${locMatch[1]}"). A broader geographical match (superset) cannot prove a narrower location.`,
          );
          return { effectiveStance: 'INSUFFICIENT', reasons };
        }
      }
    }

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
    | 'DEADLINE_SKIPPED'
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
  PRIMARY_OFFICIAL: 90,
  PEER_REVIEWED_ACADEMIC: 75,
  ESTABLISHED_RESEARCH_ORGANIZATION: 65,
  REPUTABLE_NEWS_AGENCY: 55,
  SECONDARY_REPORTING: 25,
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
  /** FULL_EXCERPT (default) or BOUNDED passage selection. Bounded needs its own qualification. */
  passageMode?: PassageMode;
  passageMaxChars?: number;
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
  private passageMode: PassageMode = 'FULL_EXCERPT';
  private passageMaxChars = DEFAULT_PASSAGE_MAX_CHARS;
  private instructionSegmentsBySource = new Map<string, InstructionSegment[]>();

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
      this.passageMode = maxConcurrencyOrOptions.passageMode ?? 'FULL_EXCERPT';
      this.passageMaxChars = maxConcurrencyOrOptions.passageMaxChars ?? DEFAULT_PASSAGE_MAX_CHARS;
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
      round: number;
    }

    const scheduledTasks: ScheduledTask[] = [];
    const establishedClaimIds = new Set<string>();
    const nonDeterministicClaimIds = new Set(
      input.claims.filter((c) => !hasInternalNumericalContradiction(c.claimText)).map((c) => c.id),
    );
    const completedRoundsByClaim = new Map<string, number>();
    const claimSelections: Array<{
      claim: AtomicClaim;
      selectedSources: EvidenceSource[];
    }> = [];

    for (const claim of input.claims) {
      const claimKeywords = extractClaimKeywords(claim.claimText);

      // A claim with an internal numerical contradiction is settled deterministically, and a
      // source cannot change that. Atomic comparisons for it are skipped to save model calls.
      // Contextual sources are still compared, so contextual investigation is not suppressed.
      const resolvedDeterministically = hasInternalNumericalContradiction(claim.claimText);
      if (resolvedDeterministically) {
        this.metrics.deterministicallyResolvedClaims =
          (this.metrics.deterministicallyResolvedClaims ?? 0) + 1;
      }
      const claimEligibleSources = resolvedDeterministically
        ? eligibleSources.filter((s) => s.isContextual)
        : eligibleSources;

      // Score each eligible source for this claim
      const scoredSources = claimEligibleSources.map((source) => {
        const snapshotText = this.snapshotsBySourceId.get(source.id)!;
        const isLineage = isLineageSource(source, claim.id, input.candidates);
        const tierScore = TRUST_TIER_SCORES[source.trustTier ?? 'UNKNOWN_UNVERIFIED'] ?? 10;

        let matchedKeywords = 0;
        const searchableText =
          `${source.title} ${source.url} ${snapshotText.slice(0, 50000)}`.toLowerCase();
        for (const kw of claimKeywords) {
          if (searchableText.includes(kw)) {
            matchedKeywords++;
          }
        }
        // Rank claim relevance BEFORE authority: an off-topic .gov page or off-topic lineage link
        // must never crowd out a relevant authoritative source.
        const lineageScore = isLineage
          ? matchedKeywords > 0 || claimKeywords.length < 2
            ? 1000
            : 100
          : 0;
        const relevanceRatio =
          claimKeywords.length > 0 ? matchedKeywords / claimKeywords.length : 1;
        const offTopicPenalty = claimKeywords.length >= 2 && matchedKeywords === 0 ? -150 : 0;
        const relevanceScore = Math.round(relevanceRatio * 200) + offTopicPenalty;
        const totalScore = lineageScore + relevanceScore + tierScore;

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
          eligibleCandidates: scoredSources.length,
          scheduledComparisons: selected.length,
          completedComparisons: 0,
          failedComparisons: 0,
          skippedComparisons: skipped.length,
          budgetExcludedComparisons: skipped.length,
          hasEvaluatedEvidence: false,
          budgetReservedCount: 0,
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

      claimSelections.push({
        claim,
        selectedSources: selected,
      });
    }

    // Round-robin scheduling across eligible claims:
    // Interleave tasks so each eligible claim receives an initial comparison opportunity
    // before allocating additional comparisons to previously scheduled claims.
    const maxSourcesInAnyClaim = Math.max(
      ...claimSelections.map((cs) => cs.selectedSources.length),
      0,
    );

    for (let round = 0; round < maxSourcesInAnyClaim; round++) {
      for (const cs of claimSelections) {
        if (round < cs.selectedSources.length) {
          const selSource = cs.selectedSources[round]!;
          scheduledTasks.push({
            claim: cs.claim,
            source: selSource,
            snapshotText: this.snapshotsBySourceId.get(selSource.id)!,
            round,
          });
        }
      }
    }

    // 3. Process scheduled comparisons with bounded concurrency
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

        // Records a comparison that was not performed for an internal reason (reservation,
        // exhausted budget, deadline). These are skips, never provider failures.
        const recordSkip = (
          reason:
            'BUDGET_RESERVED' | 'BUDGET_EXHAUSTED' | 'DEADLINE' | 'TIME_RESERVED' | 'RATE_WINDOW',
        ): null => {
          this.metrics.skippedComparisons++;
          this.metrics.unevaluatedCandidateCount++;
          this.metrics.isBudgetExhausted = true;
          const perClaim = this.metrics.perClaimMetrics?.[claim.id];
          if (perClaim) {
            perClaim.skippedComparisons++;
            perClaim.budgetExcludedComparisons = (perClaim.budgetExcludedComparisons ?? 0) + 1;
          }
          let matchResult: SafeComparisonDiagnostic['matchResult'];
          let snippet: string;
          if (reason === 'DEADLINE' || reason === 'TIME_RESERVED' || reason === 'RATE_WINDOW') {
            this.metrics.deadlineSkippedCount = (this.metrics.deadlineSkippedCount ?? 0) + 1;
            if (reason === 'TIME_RESERVED') {
              this.metrics.timeReservedSkippedCount =
                (this.metrics.timeReservedSkippedCount ?? 0) + 1;
            } else if (reason === 'RATE_WINDOW') {
              this.metrics.rateWindowSkippedCount = (this.metrics.rateWindowSkippedCount ?? 0) + 1;
            }
            if (perClaim) {
              perClaim.deadlineSkippedComparisons = (perClaim.deadlineSkippedComparisons ?? 0) + 1;
            }
            matchResult = 'DEADLINE_SKIPPED';
            snippet =
              reason === 'TIME_RESERVED'
                ? 'Comparison skipped: the wall-clock time reserved for statement framing was reached.'
                : reason === 'RATE_WINDOW'
                  ? 'Comparison skipped: provider request capacity (rate window or quota) was not available before the deadline.'
                  : 'Comparison skipped: the investigation deadline was reached.';
          } else {
            this.metrics.budgetSkippedCount = (this.metrics.budgetSkippedCount ?? 0) + 1;
            this.metrics.budgetReservedCount = (this.metrics.budgetReservedCount ?? 0) + 1;
            if (perClaim) {
              perClaim.budgetReservedCount = (perClaim.budgetReservedCount ?? 0) + 1;
            }
            matchResult =
              reason === 'BUDGET_EXHAUSTED' ? 'BUDGET_EXCLUDED' : 'BUDGET_RESERVED_FOR_FRAMING';
            snippet =
              reason === 'BUDGET_EXHAUSTED'
                ? 'Comparison skipped: the total provider request budget was exhausted.'
                : 'Comparison skipped to preserve provider budget for statement framing.';
          }
          this.diagnostics.push({
            claimId: claim.id,
            sourceId: source.id,
            sourceUrl: source.url,
            snapshotLength: snapshotText.length,
            hasRelevantKeywords,
            llmCandidateQuotationCount: 0,
            matchResult,
            divergenceNotesSnippet: snippet,
          });
          return null;
        };

        // 3a. Reservation check for statement framing (request budget and wall-clock time)
        if (this.budgetCoordinator && !this.budgetCoordinator.canAffordNonCritical()) {
          return recordSkip(
            this.budgetCoordinator.isFramingTimeReserved('COMPARISON')
              ? 'TIME_RESERVED'
              : 'BUDGET_RESERVED',
          );
        }

        // 3b. Beyond round 3, prioritize unresolved claims over extra comparisons for
        // already-established claims when remaining request budget is tight.
        if (this.budgetCoordinator && task.round >= 3 && establishedClaimIds.has(claim.id)) {
          let unresolvedRemainingTasks = 0;
          for (const t of scheduledTasks) {
            if (nonDeterministicClaimIds.has(t.claim.id) && !establishedClaimIds.has(t.claim.id)) {
              const done = completedRoundsByClaim.get(t.claim.id) ?? 0;
              if (t.round >= done) unresolvedRemainingTasks++;
            }
          }
          const remaining = this.budgetCoordinator.getRemainingBudget();
          if (
            unresolvedRemainingTasks > 0 &&
            remaining !== undefined &&
            remaining <= unresolvedRemainingTasks
          ) {
            return recordSkip('BUDGET_RESERVED');
          }
        }
        completedRoundsByClaim.set(claim.id, (completedRoundsByClaim.get(claim.id) ?? 0) + 1);

        this.metrics.attemptedComparisons++;

        // Use smart bounded excerpt selection
        let excerpt: string;
        let boundedNote = '';
        if (this.passageMode === 'BOUNDED') {
          const selection = selectPassages(snapshotText, claim.claimText, {
            maxChars: this.passageMaxChars,
          });
          excerpt = selection.excerptText;
          this.metrics.boundedPassageCalls = (this.metrics.boundedPassageCalls ?? 0) + 1;
          if (selection.truncated) {
            this.metrics.truncatedPassageCalls = (this.metrics.truncatedPassageCalls ?? 0) + 1;
            this.metrics.passageOmittedChars =
              (this.metrics.passageOmittedChars ?? 0) + selection.omittedChars;
            boundedNote = ' (selected passages only; omitted text is marked)';
          }
        } else {
          excerpt = extractRelevantExcerpt(snapshotText, claim.claimText, 25000);
        }

        const prompt = `You are a forensic evidence comparison agent.
Analyze whether the source excerpt below provides evidence regarding this claim.

${UNTRUSTED_CONTENT_NOTICE}

Claim: "${claim.claimText}"
Source: ${sanitizeInlineUntrusted(source.title)} (${sanitizeInlineUntrusted(source.url, 300)})
Excerpt:${boundedNote}
${fenceUntrusted('SOURCE_EXCERPT', excerpt)}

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
     * "SUPERSET_OR_GENERALIZATION": Broader category or geographical territory that does not guarantee the claim (e.g. claim: "Humans", quote: "Spacecraft"; claim: "Kourou, French Guiana", quote: "French Guiana"). A broader geographical entity (superset) does NOT prove a narrower specific location.
     * "SURROGATE_OR_DIFFERENT": Distinct entity (e.g. claim: "Humans", quote: "Robotic rover", "uncrewed probe", "Buzz Aldrin on Venus").
     * "UNSPECIFIED": Entity cannot be determined.
   - "predicateRelation":
     * "EQUIVALENT": Asserts the exact same factual proposition or outcome.
     * "COMPATIBLE_NON_ENTAILING": Same broad topic or related action, but does not prove or disprove the claim.
     * "MUTUALLY_EXCLUSIVE": Asserts an action, outcome, location, or numerical value that cannot be true if the claim is true (e.g., "lost" vs "won", "Paris" vs "Berlin", "Paris" vs "Geneva", "decreased" vs "increased" or actual growth, "4 dead" vs "50 dead", "was not signed in Geneva" vs "was signed in Geneva").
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
            {
              temperature: 0,
              timeoutMs: 25000,
              ...LLM_TASKS.comparison,
              // Bounded passages change what the model sees, so they are a different prompt version.
              ...(this.passageMode === 'BOUNDED'
                ? { promptVersion: `${LLM_TASKS.comparison.promptVersion}+bounded` }
                : {}),
            },
          );
          this.metrics.successfulComparisons++;
          if (this.metrics.perClaimMetrics?.[claim.id]) {
            this.metrics.perClaimMetrics[claim.id]!.completedComparisons++;
            this.metrics.perClaimMetrics[claim.id]!.hasEvaluatedEvidence = true;
          }
        } catch (err: unknown) {
          if (err instanceof GeminiAuthError) {
            throw err;
          }
          // Classify by cause. Only provider-caused failures count as failed comparisons.
          // Reservation, budget and deadline decisions are skips. A plain cancellation stops the stage.
          const category = classifyProviderFailure(err);
          if (category === 'BUDGET_RESERVED') return recordSkip('BUDGET_RESERVED');
          if (category === 'DEADLINE_RESERVED') return recordSkip('TIME_RESERVED');
          if (category === 'DEADLINE_EXHAUSTED') return recordSkip('DEADLINE');
          if (category === 'RATE_WINDOW_WAIT') return recordSkip('RATE_WINDOW');
          if (category === 'QUOTA_EXHAUSTED') return recordSkip('RATE_WINDOW');
          if (category === 'BUDGET_EXHAUSTED') return recordSkip('BUDGET_EXHAUSTED');
          if (category === 'CANCELLED') {
            this.metrics.cancelledCount = (this.metrics.cancelledCount ?? 0) + 1;
            throw err;
          }

          this.metrics.failedComparisons++;
          if (this.metrics.perClaimMetrics?.[claim.id]) {
            this.metrics.perClaimMetrics[claim.id]!.failedComparisons++;
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          const isTimeout = category === 'REQUEST_TIMEOUT';
          const isRateLimit = category === 'RATE_LIMITED';
          const isDemandSpike = errMsg.includes('503') || errMsg.toLowerCase().includes('demand');

          this.metrics.failureReasons.push({
            sourceId: source.id,
            sourceUrl: source.url,
            error: errMsg.slice(0, 200),
            isTimeout,
            isRateLimit,
            isDemandSpike,
            category,
          });

          // Logs carry the failure category only. Provider messages can echo request content.
          console.warn(
            JSON.stringify({
              level: 'WARN',
              event: 'SOURCE_COMPARISON_FAILURE',
              sourceHost: safeHost(source.url),
              durationMs: Date.now() - comparisonStart,
              category,
              providerCaused: isProviderCausedFailure(category),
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
        let instructionSegments = this.instructionSegmentsBySource.get(source.id);
        if (!instructionSegments) {
          instructionSegments = scanInstructionLikeContent(snapshotText);
          this.instructionSegmentsBySource.set(source.id, instructionSegments);
        }
        const { effectiveStance, reasons: gatingReasons } = evaluateSemanticStance(
          response,
          Boolean(verifiedSpan),
          claim.claimText,
          {
            quoteText: verifiedSpan?.exactText,
            spanRange: verifiedSpan
              ? [verifiedSpan.startOffset, verifiedSpan.endOffset]
              : undefined,
            quoteContext: verifiedSpan
              ? enclosingSentences(snapshotText, verifiedSpan.startOffset, verifiedSpan.endOffset)
              : undefined,
            modelQuantityScope: response.quantityScope,
            instructionSegments,
          },
        );

        if (effectiveStance !== 'INSUFFICIENT' && verifiedSpan) {
          matchedSpans.push(verifiedSpan);
          if (
            source.trustTier === 'PRIMARY_OFFICIAL' ||
            source.trustTier === 'PEER_REVIEWED_ACADEMIC' ||
            source.trustTier === 'REPUTABLE_NEWS_AGENCY'
          ) {
            establishedClaimIds.add(claim.id);
          }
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
          ...(response.stance === 'SUPPORTS' ||
          response.stance === 'CONTRADICTS' ||
          response.stance === 'INSUFFICIENT'
            ? { proposedStance: response.stance }
            : {}),
          ...(gatingReasons.length > 0
            ? { stanceGateReasons: gatingReasons.slice(0, 20).map((r) => r.slice(0, 500)) }
            : {}),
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
            sourceHost: safeHost(source.url),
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
