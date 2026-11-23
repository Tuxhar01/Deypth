import { createHash } from 'node:crypto';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  ClaimSourceComparisonInput,
  ClaimSourceComparisonMetrics,
  ClaimSourceComparisonOutput,
  ComparisonFailureRecord,
  EvidenceSource,
  EvidenceSpan,
  IClaimSourceComparator,
} from '@ghostwriter/core';
import type { ILLMProvider } from '@ghostwriter/providers';
import { GeminiAuthError, GeminiRateLimitError } from '@ghostwriter/providers';
import { findAllExactOccurrences, findAllNormalizedOccurrences } from '@ghostwriter/verification';

export interface ComparisonModelResponse {
  proposedQuote?: string;
  stance: 'SUPPORTS' | 'CONTRADICTS' | 'INSUFFICIENT';
  relevance?: 'DIRECTLY_RELEVANT' | 'TANGENTIAL' | 'IRRELEVANT';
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

export interface SafeComparisonDiagnostic {
  sourceId: string;
  sourceUrl: string;
  snapshotLength: number;
  hasRelevantKeywords: boolean;
  llmCandidateQuotationCount: number;
  proposedQuoteBounded?: string;
  matchResult:
    'EXACT_MATCH' | 'NORMALIZED_MATCH' | 'REJECTED_NOT_IN_SNAPSHOT' | 'NO_QUOTE_PROPOSED';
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

/**
 * Selects a relevant, bounded excerpt from the source snapshot to pass to the LLM.
 *
 * For snapshots <= 25,000 characters (~6k tokens), returns the entire snapshot.
 * For larger documents, keeps the header context (first 8k chars) and gathers
 * paragraphs matching keywords from the claim up to 25,000 characters.
 */
export function extractRelevantExcerpt(
  snapshotText: string,
  claimText: string,
  maxExcerptLength: number = 25000,
): string {
  if (snapshotText.length <= maxExcerptLength) {
    return snapshotText;
  }

  // Extract key search terms from the claim (length >= 3, non-stopwords)
  const words = claimText
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase())
    .filter((w) => w.length >= 3);

  const stopWords = new Set([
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
  ]);
  const keywords = words.filter((w) => !stopWords.has(w));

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

export class ClaimSourceComparisonStage implements IClaimSourceComparator {
  public diagnostics: SafeComparisonDiagnostic[] = [];
  public metrics: ClaimSourceComparisonMetrics = {
    totalSources: 0,
    attemptedComparisons: 0,
    successfulComparisons: 0,
    failedComparisons: 0,
    failureReasons: [],
  };

  constructor(
    private llmProvider: ILLMProvider,
    private snapshotsBySourceId: Map<string, string>,
    private maxConcurrency: number = 3,
  ) {}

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

    // 4. If candidateQuote has multiple sentences or clauses, check each sentence/clause segment
    const segments = trimmed
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) =>
        s
          .trim()
          .replace(/[.,;:!?]+$/, '')
          .trim(),
      )
      .filter((s) => s.length >= 10);

    for (const seg of segments) {
      const segExact = findAllExactOccurrences(snapshotText, seg);
      if (segExact.length > 0) {
        const match = segExact[0]!;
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
      const segNorm = findAllNormalizedOccurrences(snapshotText, seg);
      if (segNorm.length > 0) {
        const match = segNorm[0]!;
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
      failureReasons: [],
    };

    console.log(
      JSON.stringify({
        level: 'INFO',
        event: 'STAGE_START',
        stage: 'CLAIM_SOURCE_COMPARISON',
        claimsCount: input.claims.length,
        sourcesCount: input.sources.length,
        concurrency: this.maxConcurrency,
        timestamp: new Date().toISOString(),
      }),
    );

    // Process source comparisons with bounded concurrency
    const perSourceResults = await mapConcurrent(
      input.sources,
      this.maxConcurrency,
      async (source): Promise<ClaimSourceComparison[]> => {
        const sourceComparisons: ClaimSourceComparison[] = [];
        const snapshotText = this.snapshotsBySourceId.get(source.id);

        if (!snapshotText) {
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
          return sourceComparisons;
        }

        for (const claim of input.claims) {
          this.metrics.attemptedComparisons++;
          const comparisonStart = Date.now();

          // Use smart bounded excerpt selection
          const excerpt = extractRelevantExcerpt(snapshotText, claim.claimText, 25000);

          // Check if snapshot contains relevant keywords from the claim
          const lowerSnapshot = snapshotText.toLowerCase();
          const words = claim.claimText
            .split(/\s+/)
            .map((w) => w.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase())
            .filter((w) => w.length >= 3);
          const hasRelevantKeywords = words.some((w) => lowerSnapshot.includes(w));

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
   - If the source provides direct evidence, extract a VERBATIM quotation from the excerpt into "proposedQuote".
   CRITICAL RULES FOR "proposedQuote":
   - The quote MUST be an exact, word-for-word substring copied directly from the excerpt above.
   - Do NOT paraphrase, rephrase, standardize dates, or edit any words.
   - If the excerpt uses abbreviations (e.g. "Dec. 25th 2021" or "Dec 25, 2021"), copy the exact characters as they appear in the excerpt. Do not change them to "December 25, 2021".
   - Do NOT add introductory words or commentary.
   - If no direct quotation is found in the excerpt, omit "proposedQuote".
2. Stance:
   - "SUPPORTS": Source excerpt directly confirms, corroborates, or substantiates the exact empirical proposition of the claim.
     CRITICAL STANCE RULES FOR "SUPPORTS":
     * Subject / Entity Match: The quote MUST substantiate the EXACT subject in the claim. If the claim asserts "Humans have landed on Mars", an excerpt describing "robotic rovers", "uncrewed probes", or "landers" DOES NOT SUPPORT the claim. If the source shows that missions so far have only been robotic or that humans have not landed, the stance is "CONTRADICTS". If it only mentions rovers without addressing human status, the stance is "INSUFFICIENT".
     * Temporal / Tense Match: If the claim asserts an event has already occurred / succeeded in the past, an excerpt describing future plans, proposals, or target milestones (e.g. "NASA plans to land humans on Mars in the 2030s") DOES NOT SUPPORT the claim that it has occurred. Future plans indicate the event has not yet occurred, which "CONTRADICTS" a claim of past completion.
     * Brevity is NOT deception, but a false claim is NEVER "SUPPORTS with MISLEADING_OMISSION": If a statement is factually inaccurate, unproven, or contradicted, the stance is "CONTRADICTS" or "INSUFFICIENT", NEVER "SUPPORTS".
   - "CONTRADICTS": Source excerpt directly refutes, contradicts, or disproves the claim proposition (e.g., stating that humans have never landed on Mars and only robotic missions have touched down, or that a reported event did not occur or is merely a future proposal). Extract the direct refuting statement as "proposedQuote".
   - "INSUFFICIENT": Excerpt does not contain enough evidence to confirm or refute the claim.
3. Relevance:
   - "DIRECTLY_RELEVANT": Excerpt directly addresses the specific empirical proposition and entities of the claim.
   - "TANGENTIAL": Excerpt discusses the broad topic (e.g. Mars exploration, rovers) but does not address the specific claim proposition (e.g. human landing).
   - "IRRELEVANT": Completely unrelated.
4. "quoteSubstantiatesStance":
   - Set to true ONLY if "proposedQuote" directly and conclusively proves the stance (whether SUPPORTS or CONTRADICTS).
   - Set to false if the quote is merely incidental, discusses a different entity (e.g. rovers vs humans), discusses a future proposal, or does not establish the stance.
5. Framing & Material Omission Analysis:
   - Brevity is NOT deception. A concise, accurate statement (e.g., stating a launch date, founding year, or historical milestone) is ACCURATELY_FRAMED unless a specific omission distorts the truth value of the assertion.
   - For a claim to have a "MISLEADING_OMISSION", ALL of the following must apply:
     * The literal proposition of the claim is SUBSTANTIATED / TRUE according to the evidence.
     * A specific fact, condition, qualifier, or denominator is omitted in the claim.
     * The omitted text is present in the source excerpt (copied verbatim into "omittedContext").
     * The omission materially changes the reader's interpretation of the core claim.
     * The omission is directly within the claim's scope.
   - If there is NO material omission: set "hasMaterialOmission": false, omit "omittedContext", and set "framingCategory" to "ACCURATELY_FRAMED" (or "UNDETERMINED").
   - If a genuine material omission/distortion exists on a substantiated claim: set "hasMaterialOmission": true, provide "omittedContext" verbatim, explain in "materialOmissionExplanation" how the omission changes the interpretation, and set "framingCategory" accordingly ("MISLEADING_OMISSION", "DECONTEXTUALIZED", "EXAGGERATED_MAGNITUDE", "DISTORTED_DENOMINATOR").
   - You must NEVER use "hasMaterialOmission" or "MISLEADING_OMISSION" to excuse an empirically contradicted or unproven assertion.
6. Provide a clear, objective analysis in "divergenceNotes".`;

          const schemaDescription = `{
  "proposedQuote": "string (exact verbatim quotation copied from excerpt, or omit if none)",
  "stance": "SUPPORTS" | "CONTRADICTS" | "INSUFFICIENT",
  "relevance": "DIRECTLY_RELEVANT" | "TANGENTIAL" | "IRRELEVANT",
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
          } catch (err: unknown) {
            if (err instanceof GeminiAuthError) {
              throw err;
            }
            this.metrics.failedComparisons++;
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
              sourceId: source.id,
              sourceUrl: source.url,
              snapshotLength: snapshotText.length,
              hasRelevantKeywords,
              llmCandidateQuotationCount: 0,
              matchResult: 'NO_QUOTE_PROPOSED',
              divergenceNotesSnippet: `Technical LLM Error: ${errMsg.slice(0, 100)}`,
            });
            continue;
          }

          const matchedSpans: EvidenceSpan[] = [];
          const omittedSpans: EvidenceSpan[] = [];

          // Check semantic relevance and quote alignment
          const quoteSubstantiates =
            response.quoteSubstantiatesStance !== undefined
              ? response.quoteSubstantiatesStance
              : response.quoteSupportsVerdict !== undefined
                ? response.quoteSupportsVerdict
                : true;

          let effectiveStance = response.stance || 'INSUFFICIENT';

          // Cross-check: If stance claims SUPPORTS, verify model notes do not explicitly contradict the proposition
          const combinedNotes = (
            (response.divergenceNotes || '') +
            ' ' +
            (response.materialOmissionExplanation || '')
          ).toLowerCase();

          const notesIndicateContradiction =
            combinedNotes.includes('has not landed') ||
            combinedNotes.includes('have not landed') ||
            combinedNotes.includes('never landed') ||
            combinedNotes.includes('no human') ||
            combinedNotes.includes('only robotic') ||
            combinedNotes.includes('only rover') ||
            combinedNotes.includes('uncrewed') ||
            combinedNotes.includes('unmanned') ||
            combinedNotes.includes('future mission') ||
            combinedNotes.includes('plans to land') ||
            combinedNotes.includes('aims to land') ||
            combinedNotes.includes('not yet') ||
            combinedNotes.includes('did not occur') ||
            combinedNotes.includes('never occurred') ||
            combinedNotes.includes('has not occurred');

          if (effectiveStance === 'SUPPORTS' && notesIndicateContradiction) {
            // A false or unproven assertion must never be admitted as SUPPORTS
            effectiveStance = response.proposedQuote ? 'CONTRADICTS' : 'INSUFFICIENT';
            response.hasMaterialOmission = false;
            response.framingCategory = 'UNDETERMINED';
          }

          const isIrrelevantOrTangential =
            response.relevance === 'IRRELEVANT' ||
            response.relevance === 'TANGENTIAL' ||
            (quoteSubstantiates === false && !notesIndicateContradiction);

          if (isIrrelevantOrTangential && effectiveStance !== 'INSUFFICIENT') {
            effectiveStance = 'INSUFFICIENT';
          }

          const baseNotes = response.divergenceNotes || 'Comparison generated from source text.';
          let divergenceNotes = `[${effectiveStance}] ${baseNotes}`;

          if (isIrrelevantOrTangential) {
            divergenceNotes +=
              ' [Evaluation: Quotation is tangential/irrelevant or does not substantiate the verdict.]';
          }

          // If material omission is present and justified on a substantiated claim, record framing
          if (
            response.hasMaterialOmission &&
            response.materialOmissionExplanation &&
            effectiveStance === 'SUPPORTS'
          ) {
            const framingCat = response.framingCategory || 'MISLEADING_OMISSION';
            divergenceNotes += ` [FRAMING:${framingCat}] [MATERIAL_OMISSION: ${response.materialOmissionExplanation.trim()}]`;
          } else if (response.framingCategory === 'ACCURATELY_FRAMED') {
            divergenceNotes += ' [FRAMING:ACCURATELY_FRAMED]';
          }

          let matchResult: SafeComparisonDiagnostic['matchResult'] = 'NO_QUOTE_PROPOSED';
          let matchedOffsetRange: [number, number] | undefined;

          // Attempt deterministic location of proposed quote in snapshot
          // Only locate if effectiveStance is definitive (SUPPORTS or CONTRADICTS)
          if (response.proposedQuote && effectiveStance !== 'INSUFFICIENT') {
            const verifiedSpan = this.findSpanInSnapshot(
              source.id,
              snapshotText,
              response.proposedQuote,
            );
            if (verifiedSpan) {
              matchedSpans.push(verifiedSpan);
              matchedOffsetRange = [verifiedSpan.startOffset, verifiedSpan.endOffset];
              const isExact =
                snapshotText.slice(verifiedSpan.startOffset, verifiedSpan.endOffset) ===
                response.proposedQuote.trim();
              matchResult = isExact ? 'EXACT_MATCH' : 'NORMALIZED_MATCH';
            } else {
              matchResult = 'REJECTED_NOT_IN_SNAPSHOT';
              divergenceNotes += ` [Notice: Proposed quotation "${response.proposedQuote.slice(0, 50)}..." could not be located in source snapshot and was excluded.]`;
            }
          } else if (response.proposedQuote && effectiveStance === 'INSUFFICIENT') {
            matchResult = 'REJECTED_NOT_IN_SNAPSHOT';
            divergenceNotes += ` [Notice: Proposed quotation "${response.proposedQuote.slice(0, 50)}..." is tangential or insufficient and cannot serve as corroborating citation.]`;
          }

          // Attempt deterministic location of omitted context in snapshot ONLY if hasMaterialOmission is true
          if (response.hasMaterialOmission && response.omittedContext) {
            const omittedSpan = this.findSpanInSnapshot(
              source.id,
              snapshotText,
              response.omittedContext,
            );
            if (omittedSpan) {
              omittedSpans.push(omittedSpan);
            }
          }

          const comparison: ClaimSourceComparison = {
            id: crypto.randomUUID(),
            claimId: claim.id,
            sourceId: source.id,
            matchedSpans,
            omittedOriginalSpans: omittedSpans,
            divergenceNotes,
            comparisonStatus: matchedSpans.length > 0 ? 'VERIFIED' : 'INSUFFICIENT_EVIDENCE',
            origin: 'MODEL_GENERATED',
          };

          sourceComparisons.push(comparison);

          // Record safe diagnostic entry
          const diag: SafeComparisonDiagnostic = {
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
        }

        return sourceComparisons;
      },
    );

    const comparisons = perSourceResults.flat();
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
