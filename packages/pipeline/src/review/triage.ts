import {
  REVIEW_VERSION,
  ReviewTriageReportSchema,
  reviewTriageReservation,
  type PriorityReason,
  type ReviewClaim,
  type ReviewLimits,
  type ReviewSegment,
  type ReviewTriageReport,
} from '@ghostwriter/core';
import type { ILLMProvider, ProviderBudgetCoordinator } from '@ghostwriter/providers';
import { classifyProviderFailure, isPrioritizedProvider } from '@ghostwriter/providers';
import { computeSha256 } from '@ghostwriter/verification';
import { RecordingProvider, capList, sentenceAround } from '../compare/compare-stage';
import { claimFeatures, classifyModality, hasConsequenceWording } from '../compare/features';
import { ClaimExtractionStage } from '../stages/claim-extraction';

/**
 * Phase 10 Editorial Review triage. The selected draft text is split into contiguous segments
 * of at most `segmentChars` (block boundaries first, then sentence boundaries), and the existing
 * claim extraction stage runs once per segment. Every claim keeps its verified draft offsets.
 * Claims are prioritized by explainable deterministic criteria; nothing is checked here and no
 * search request is made.
 */

export interface ReviewBlockInput {
  blockId: string;
  scopeStart: number;
  scopeEnd: number;
  page?: number;
  heading: boolean;
  lowConfidenceRanges: Array<[number, number]>;
}

export interface ReviewTriageInput {
  reviewId: string;
  scopeText: string;
  blocks: ReviewBlockInput[];
  draft: ReviewTriageReport['draft'];
  limits: ReviewLimits;
}

export interface ReviewTriageDeps {
  llmProvider: ILLMProvider;
  coordinator?: ProviderBudgetCoordinator;
  signal?: AbortSignal;
  deadlineEpochMs?: number;
  now?: () => Date;
}

export interface ReviewTriageOutput {
  report: ReviewTriageReport;
  cancelled: boolean;
}

const MIN_REMAINING_MS = 8000;

/**
 * Contiguous segments covering [0, text.length) exactly, each at most `max` characters. Whole
 * blocks are kept together where they fit; a longer block is split after a sentence end, else
 * at whitespace, else at the limit. Nothing is dropped.
 */
export function segmentScope(
  text: string,
  blocks: ReviewBlockInput[],
  max: number,
): Array<{ start: number; end: number; blockIds: string[] }> {
  const cuts: number[] = [];
  let start = 0;
  const blockEnds = blocks.map((b) => b.scopeEnd).filter((e) => e > 0 && e < text.length);
  while (text.length - start > max) {
    const limit = start + max;
    // Prefer the last block end that fits.
    const fitting = blockEnds.filter((e) => e > start && e <= limit);
    let cut = fitting.length > 0 ? fitting[fitting.length - 1]! : -1;
    if (cut < 0 || cut - start < max / 4) {
      const window = text.slice(start, limit);
      const sentence = Math.max(
        window.lastIndexOf('. '),
        window.lastIndexOf('! '),
        window.lastIndexOf('? '),
        window.lastIndexOf('\n'),
      );
      const space = window.lastIndexOf(' ');
      if (sentence > max / 4) cut = start + sentence + 1;
      else if (cut < 0 && space > max / 4) cut = start + space + 1;
      else if (cut < 0) cut = limit;
    }
    cuts.push(cut);
    start = cut;
  }
  const bounds = [0, ...cuts, text.length];
  const out: Array<{ start: number; end: number; blockIds: string[] }> = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const s = bounds[i]!;
    const e = bounds[i + 1]!;
    if (e <= s) continue;
    out.push({
      start: s,
      end: e,
      blockIds: blocks
        .filter((b) => b.scopeStart < e && s < b.scopeEnd)
        .map((b) => b.blockId.slice(0, 64))
        .slice(0, 400),
    });
  }
  return out;
}

const COMPARATIVE_RE =
  /\b(most|least|largest|smallest|highest|lowest|biggest|fastest|first|last|only|record|best|worst|more than|less than|fewer than|doubled|tripled|halved|twice|majority|minority)\b/i;
const ABSOLUTE_RE =
  /\b(always|never|all|none|every|everyone|no one|nobody|entirely|completely|guaranteed|proves?|unquestionabl[ey]|undeniabl[ey]|irrefutabl[ey]|indisputabl[ey])\b/i;
const CAUSAL_ASSERTION_RE =
  /\b(proves?\s+that|was\s+responsible\s+for|is\s+responsible\s+for|responsible\s+for|therefore|consequently|as\s+a\s+result|caused|led\s+to|drove|attributed\s+to)\b/i;
const EVALUATIVE_OPINION_RE =
  /\b(unquestionable\s+success|undeniable\s+success|complete\s+success|total\s+failure|triumph|disaster|best\s+policy|worst\s+policy)\b/i;

/**
 * Explainable priority. Points: statistic 3, causal claim 2, comparative or superlative 2,
 * absolute wording 1, named entity or date 1, attributed statement -1. A claim that is not a
 * factual assertion, or whose wording was not located verbatim, scores 0 and is not suggested.
 */
export function prioritizeClaim(
  wording: string,
  sentence: string,
  located: boolean,
  lowConfidenceOcr: boolean,
  now: Date,
): { score: number; reasons: PriorityReason[]; modality: string } {
  const features = claimFeatures(wording, { now });
  const mod = classifyModality(sentence, { now });
  const reasons: PriorityReason[] = [];
  let score = 0;
  if (features.quantities.length > 0) {
    score += 3;
    reasons.push('STATISTIC');
  }
  if (
    hasConsequenceWording(wording) ||
    CAUSAL_ASSERTION_RE.test(wording) ||
    CAUSAL_ASSERTION_RE.test(sentence)
  ) {
    score += 2;
    reasons.push('CAUSAL_CLAIM');
  }
  if (COMPARATIVE_RE.test(wording)) {
    score += 2;
    reasons.push('COMPARATIVE_OR_SUPERLATIVE');
  }
  if (ABSOLUTE_RE.test(wording)) {
    score += 1;
    reasons.push('ABSOLUTE_WORDING');
  }
  if (features.entities.length > 0 || features.years.length > 0) {
    score += 1;
    reasons.push('NAMED_ENTITY_OR_DATE');
  }
  const isEvaluative = EVALUATIVE_OPINION_RE.test(wording);
  if (mod.modality === 'ATTRIBUTED') {
    score = Math.max(0, score - 1);
    reasons.push('ATTRIBUTED_STATEMENT');
  } else if (mod.modality !== 'FACTUAL' || (isEvaluative && features.quantities.length === 0)) {
    score = 0;
    reasons.push('NOT_A_FACTUAL_ASSERTION');
  }
  if (!located) {
    score = 0;
    reasons.push('WORDING_NOT_LOCATED');
  }
  if (lowConfidenceOcr) reasons.push('LOW_CONFIDENCE_OCR');
  return { score: Math.min(20, score), reasons, modality: mod.modality };
}

/**
 * Suggested selection: the highest-priority selectable claims with a positive score (factual,
 * located, with at least one criterion), up to the cap, ties in draft order.
 */
export function suggestSelection(claims: ReviewClaim[], max: number): Set<string> {
  const ranked = claims
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => c.selectable && c.priority.score >= 1)
    .sort((a, b) => b.c.priority.score - a.c.priority.score || a.i - b.i)
    .slice(0, max);
  return new Set(ranked.map(({ c }) => c.id));
}

export class ReviewTriageStage {
  constructor(private readonly deps: ReviewTriageDeps) {}

  private stopReason(): 'CANCELLED' | 'DEADLINE' | 'BUDGET' | null {
    if (this.deps.signal?.aborted) return 'CANCELLED';
    const caps: number[] = [];
    const cap = this.deps.coordinator?.getDispatchTimeCapMs('PRELIMINARY');
    if (cap !== undefined) caps.push(cap);
    if (this.deps.deadlineEpochMs !== undefined) caps.push(this.deps.deadlineEpochMs - Date.now());
    if (caps.length > 0 && Math.min(...caps) < MIN_REMAINING_MS) return 'DEADLINE';
    const remaining = this.deps.coordinator?.getRemainingBudget();
    if (remaining !== undefined && remaining <= 0) return 'BUDGET';
    return null;
  }

  async execute(input: ReviewTriageInput): Promise<ReviewTriageOutput> {
    const startedAt = Date.now();
    const now = this.deps.now ?? (() => new Date());
    const { limits, scopeText } = input;
    const telemetryBefore = this.deps.coordinator?.getTelemetry().physicalAttempts ?? 0;
    if (scopeText.length > limits.maxSelectedChars) {
      // The service refuses such drafts; this guard keeps the stage from ever cutting one.
      throw new Error('REVIEW_SCOPE_TOO_LARGE');
    }
    const limitations: string[] = [];
    const notices: string[] = [];
    let cancelled = false;
    let calls = 0;
    let shortfall = false;
    let extracted = 0;
    let omitted = 0;
    let unlocated = 0;

    const segments: ReviewSegment[] = [];
    const claims: ReviewClaim[] = [];
    const parts = segmentScope(scopeText, input.blocks, limits.segmentChars);

    for (const [index, part] of parts.entries()) {
      const base = {
        index,
        scopeStart: part.start,
        scopeEnd: part.end,
        blockIds: part.blockIds,
      };
      const stop = this.stopReason();
      if (stop) {
        if (stop === 'CANCELLED') cancelled = true;
        shortfall = true;
        segments.push({
          ...base,
          extraction: 'NOT_RUN',
          failureCategory: stop,
          claimsExtracted: 0,
        });
        continue;
      }
      if (isPrioritizedProvider(this.deps.llmProvider))
        this.deps.llmProvider.setPriority('PRELIMINARY');
      const recorder = new RecordingProvider(this.deps.llmProvider);
      const text = scopeText.slice(part.start, part.end);
      const out = await new ClaimExtractionStage(recorder).executeStage({
        documentId: input.reviewId,
        rawContent: text,
      });
      calls += recorder.calls;
      if (recorder.failure !== undefined) {
        const category = classifyProviderFailure(recorder.failure);
        if (category === 'CANCELLED') cancelled = true;
        shortfall = true;
        segments.push({
          ...base,
          extraction: 'FAILED',
          failureCategory: String(category).slice(0, 60),
          claimsExtracted: 0,
        });
        continue;
      }
      // The stage falls back to the whole text as one claim when nothing came back; that
      // fallback is never a claim of the draft.
      const returned = (recorder.returned as { claims?: unknown[] } | undefined)?.claims ?? [];
      const found = returned.length === 0 ? [] : out.claims;
      extracted += found.length;
      segments.push({ ...base, extraction: 'COMPLETE', claimsExtracted: found.length });
      for (const c of found) {
        if (claims.length >= limits.maxClaims) {
          omitted++;
          continue;
        }
        let span: ReviewClaim['span'];
        if (c.span && c.span.endOffset - c.span.startOffset <= 2000) {
          const s = part.start + c.span.startOffset;
          const e = part.start + c.span.endOffset;
          const quote = scopeText.slice(s, e);
          if (quote.trim().length > 0 && e <= part.end) {
            span = { scopeStart: s, scopeEnd: e, quote, quoteSha256: computeSha256(quote) };
          }
        }
        if (!span) unlocated++;
        const overlapping = span
          ? input.blocks.filter(
              (b) => b.scopeStart < span!.scopeEnd && span!.scopeStart < b.scopeEnd,
            )
          : [];
        const lowOcr = overlapping.some((b) =>
          b.lowConfidenceRanges.some(([x, y]) => x < span!.scopeEnd && y > span!.scopeStart),
        );
        const sentence = span
          ? sentenceAround(scopeText, span.scopeStart, span.scopeEnd)
          : c.claimText;
        const p = prioritizeClaim(
          span ? span.quote : c.claimText,
          sentence,
          Boolean(span),
          lowOcr,
          now(),
        );
        claims.push({
          id: c.id,
          segmentIndex: index,
          text: c.claimText.slice(0, 1000),
          ...(span ? { span } : {}),
          regions: overlapping.slice(0, 10).map((b) => ({
            blockId: b.blockId.slice(0, 64),
            ...(b.page ? { page: b.page } : {}),
            heading: b.heading,
          })),
          modality: p.modality.slice(0, 30),
          priority: { score: p.score, reasons: p.reasons },
          selectable: Boolean(span),
          suggestedForCheck: false,
        });
      }
    }

    const suggested = suggestSelection(claims, limits.maxSelectedClaims);
    for (const c of claims) c.suggestedForCheck = suggested.has(c.id);

    const segmentsExtracted = segments.filter((s) => s.extraction === 'COMPLETE').length;
    for (const s of segments) {
      if (s.extraction !== 'COMPLETE') {
        limitations.push(
          `Characters ${s.scopeStart + 1}–${s.scopeEnd} (segment ${s.index + 1}): claims were not extracted (${s.failureCategory ?? s.extraction}); this part of the draft was not triaged.`,
        );
      }
    }
    if (omitted > 0) {
      shortfall = true;
      limitations.push(
        `${omitted} extracted claim(s) beyond the limit of ${limits.maxClaims} were not listed and cannot be checked in this review.`,
      );
    }
    if (unlocated > 0) {
      limitations.push(
        `${unlocated} claim(s) could not be located verbatim in the draft and cannot be checked.`,
      );
    }
    if (input.draft.excludedBlockCount > 0) {
      limitations.push(
        `${input.draft.excludedBlockCount} block(s) of the draft were not selected and were not examined.`,
      );
    }
    limitations.push(
      'Only claims the extractor identified are listed, and only selected claims are checked. Unlisted and unselected content is not reviewed.',
    );
    if (claims.some((c) => c.priority.reasons.includes('LOW_CONFIDENCE_OCR'))) {
      notices.push('Some claims contain uncorrected low-confidence OCR text.');
    }
    if (input.draft.artifactVerification === 'CLIENT_REPORTED') {
      notices.push(
        'The draft text was extracted in your browser; the server could not verify that it matches the original file.',
      );
    }

    const status: ReviewTriageReport['status'] =
      segmentsExtracted === 0 ? 'FAILED' : shortfall || cancelled ? 'PARTIAL' : 'COMPLETED';
    const report = ReviewTriageReportSchema.parse({
      version: REVIEW_VERSION,
      reviewId: input.reviewId,
      status,
      limits,
      draft: input.draft,
      segments,
      claims,
      coverage: {
        charactersSelected: scopeText.length,
        charactersNotSelected: Math.max(0, input.draft.totalChars - input.draft.selectedChars),
        segmentsTotal: segments.length,
        segmentsExtracted,
        claimsExtracted: extracted,
        claimsKept: claims.length,
        claimsOmittedByLimit: omitted,
        claimsUnlocated: unlocated,
        complete: status === 'COMPLETED' && unlocated === 0 && input.draft.excludedBlockCount === 0,
        limitations: capList(limitations, 16, 'limitation'),
      },
      resources: {
        modelRequests: this.deps.coordinator
          ? Math.max(0, this.deps.coordinator.getTelemetry().physicalAttempts - telemetryBefore)
          : calls,
        reservedModelRequests: reviewTriageReservation(limits),
        searchRequests: 0,
        durationMs: Math.max(0, Date.now() - startedAt),
      },
      notices: capList(notices, 12, 'notice'),
      generatedAt: now().toISOString(),
    });
    return { report, cancelled };
  }
}
