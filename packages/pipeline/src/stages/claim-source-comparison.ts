import { createHash } from 'node:crypto';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  ClaimSourceComparisonInput,
  ClaimSourceComparisonOutput,
  EvidenceSource,
  EvidenceSpan,
  IClaimSourceComparator,
} from '@ghostwriter/core';
import type { ILLMProvider } from '@ghostwriter/providers';
import { findAllExactOccurrences, findAllNormalizedOccurrences } from '@ghostwriter/verification';

export interface ComparisonModelResponse {
  proposedQuote?: string;
  stance: 'SUPPORTS' | 'CONTRADICTS' | 'INSUFFICIENT';
  relevance?: 'DIRECTLY_RELEVANT' | 'TANGENTIAL' | 'IRRELEVANT';
  quoteSupportsVerdict?: boolean;
  omittedContext?: string;
  divergenceNotes: string;
}

export class ClaimSourceComparisonStage implements IClaimSourceComparator {
  constructor(
    private llmProvider: ILLMProvider,
    private snapshotsBySourceId: Map<string, string>,
  ) {}

  private findSpanInSnapshot(
    sourceId: string,
    snapshotText: string,
    candidateQuote: string,
  ): EvidenceSpan | null {
    const trimmed = candidateQuote.trim();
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

    // 2. Try normalized match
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

    return null;
  }

  async executeStage(input: ClaimSourceComparisonInput): Promise<ClaimSourceComparisonOutput> {
    const comparisons: ClaimSourceComparison[] = [];

    for (const claim of input.claims) {
      for (const source of input.sources) {
        const snapshotText = this.snapshotsBySourceId.get(source.id);
        if (!snapshotText) continue;

        // Truncate to sensible length for LLM context window (first ~6000 chars)
        const excerpt =
          snapshotText.length > 6000 ? snapshotText.slice(0, 6000) + '...' : snapshotText;

        const prompt = `You are a forensic evidence comparison agent.
Analyze whether the source excerpt below provides evidence regarding this claim.

Claim: "${claim.claimText}"
Source: ${source.title} (${source.url})
Excerpt:
"""
${excerpt}
"""

Instructions:
1. If the source provides direct evidence, extract a VERBATIM quotation from the excerpt into "proposedQuote".
   CRITICAL: The quote MUST exist word-for-word in the excerpt. Do not paraphrase or edit.
2. Indicate stance: "SUPPORTS", "CONTRADICTS", or "INSUFFICIENT".
3. Indicate relevance: "DIRECTLY_RELEVANT", "TANGENTIAL", or "IRRELEVANT".
4. Indicate whether the quotation actually substantiates the proposed stance in "quoteSupportsVerdict" (true/false).
5. If the claim omits crucial context present in the source (e.g. conditions, time periods, denominators), extract the omitted text verbatim into "omittedContext".
6. Provide a clear, objective analysis in "divergenceNotes".`;

        const schemaDescription = `{
  "proposedQuote": "string (verbatim quotation from source, or omit if none)",
  "stance": "SUPPORTS" | "CONTRADICTS" | "INSUFFICIENT",
  "relevance": "DIRECTLY_RELEVANT" | "TANGENTIAL" | "IRRELEVANT",
  "quoteSupportsVerdict": "boolean (whether quote directly proves or disproves the claim)",
  "omittedContext": "string (verbatim quotation of omitted context, or omit if none)",
  "divergenceNotes": "string (explanation of how source relates to claim)"
}`;

        let response: ComparisonModelResponse;
        try {
          response = await this.llmProvider.generateStructured<ComparisonModelResponse>(
            prompt,
            schemaDescription,
            { temperature: 0 },
          );
        } catch {
          continue;
        }

        const matchedSpans: EvidenceSpan[] = [];
        const omittedSpans: EvidenceSpan[] = [];

        // Check semantic relevance and quote alignment
        const isIrrelevantOrTangential =
          response.relevance === 'IRRELEVANT' ||
          response.relevance === 'TANGENTIAL' ||
          response.quoteSupportsVerdict === false;

        let effectiveStance = response.stance || 'INSUFFICIENT';
        if (isIrrelevantOrTangential && effectiveStance !== 'INSUFFICIENT') {
          effectiveStance = 'INSUFFICIENT';
        }

        const baseNotes = response.divergenceNotes || 'Comparison generated from source text.';
        let divergenceNotes = `[${effectiveStance}] ${baseNotes}`;

        if (isIrrelevantOrTangential) {
          divergenceNotes +=
            ' [Evaluation: Quotation is tangential/irrelevant or does not substantiate the verdict.]';
        }

        // Attempt deterministic location of proposed quote in snapshot
        if (response.proposedQuote) {
          const verifiedSpan = this.findSpanInSnapshot(
            source.id,
            snapshotText,
            response.proposedQuote,
          );
          if (verifiedSpan) {
            matchedSpans.push(verifiedSpan);
          } else {
            divergenceNotes += ` [Notice: Proposed quotation "${response.proposedQuote.slice(0, 50)}..." could not be located in source snapshot and was excluded.]`;
          }
        }

        // Attempt deterministic location of omitted context in snapshot
        if (response.omittedContext) {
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

        comparisons.push(comparison);
      }
    }

    return { comparisons };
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
