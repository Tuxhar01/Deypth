import {
  COMPARE_VERSION,
  CompareReportSchema,
  compareModelRequestReservation,
  stableHash,
  type AlignedGroup,
  type ClaimMatrix,
  type CompareClaim,
  type CompareDocument,
  type CompareLimits,
  type CompareReport,
  type CompareSpan,
  type CrossDocRelationType,
  type CrossDocRelationship,
  type MatrixCellStatus,
  type UncertaintyNote,
} from '@ghostwriter/core';
import type {
  ILLMProvider,
  ProviderBudgetCoordinator,
  ProviderModelConfig,
} from '@ghostwriter/providers';
import {
  classifyProviderFailure,
  isPrioritizedProvider,
  providerHasQualifiedRoute,
} from '@ghostwriter/providers';
import { computeSha256 } from '@ghostwriter/verification';
import { buildLensAnalysis } from '../analysis/lens';
import { LLM_TASKS } from '../llm-task-config';
import { fenceUntrusted, UNTRUSTED_CONTENT_NOTICE } from '../prompt-safety';
import { ClaimExtractionStage } from '../stages/claim-extraction';
import { generateCandidates, type AlignableClaim } from './alignment';
import {
  claimFeatures,
  classifyModality,
  compareScopes,
  containment,
  contentTokens,
  isNegated,
  jaccard,
  oneSidedDimensions,
  type ClaimFeatures,
} from './features';
import { buildCompareLineage } from './lineage';
import { MAX_NARRATIVE_OBSERVATIONS, buildNarrativeObservations } from './narrative';
import { classifyPair, type PairClassification } from './relationships';

// ---------------------------------------------------------------------------
// Inputs and outputs
// ---------------------------------------------------------------------------

/** One selected block, mapped into the scope text the claims are extracted from. */
export interface CompareBlockInput {
  blockId: string;
  scopeStart: number;
  scopeEnd: number;
  /** Offset of the block in the document's normalized text. */
  documentStart: number;
  page?: number;
  method: string;
  heading: boolean;
  /** Uncorrected low-confidence OCR word ranges, in scope offsets. */
  lowConfidenceRanges: Array<[number, number]>;
}

export interface CompareDocumentExecutionInput {
  document: Omit<CompareDocument, 'extraction'>;
  scopeText: string;
  blocks: CompareBlockInput[];
}

export interface CompareExecutionInput {
  comparisonId: string;
  documents: CompareDocumentExecutionInput[];
  limits: CompareLimits;
}

export interface CompareDeps {
  llmProvider: ILLMProvider;
  coordinator?: ProviderBudgetCoordinator;
  signal?: AbortSignal;
  /** Epoch ms after which no new model request starts. */
  deadlineEpochMs?: number;
  now?: () => Date;
}

export interface CompareExecutionOutput {
  report: CompareReport;
  cancelled: boolean;
}

const MIN_REMAINING_MS = 8000;
const MAX_ABSENCE_OBSERVATIONS = 12;

/** Bounds a report list; when items are dropped, the last slot says how many. Never silent. */
export function capList(items: string[], max: number, noun: string): string[] {
  if (items.length <= max) return items;
  const shown = items.slice(0, max - 1);
  return [...shown, `${items.length - shown.length} further ${noun}(s) not listed.`];
}
const PASSAGE_WINDOW = 400;

/** Observes one extraction call so the extraction stage's whole-text fallback is never used. */
export class RecordingProvider implements ILLMProvider {
  readonly name: string;
  failure: unknown = undefined;
  returned: unknown = undefined;
  calls = 0;
  constructor(private readonly inner: ILLMProvider) {
    this.name = inner.name;
  }
  generateText(prompt: string, config?: ProviderModelConfig): Promise<string> {
    return this.inner.generateText(prompt, config);
  }
  async generateStructured<T>(
    prompt: string,
    schema: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    this.calls++;
    try {
      const r = await this.inner.generateStructured<T>(prompt, schema, config);
      this.returned = r;
      return r;
    } catch (err) {
      this.failure = err;
      throw err;
    }
  }
}

interface WorkingClaim {
  claim: CompareClaim;
  features: ClaimFeatures;
  /** Wording the features were read from. */
  wording: string;
  position: number;
  index: number;
  heading: boolean;
}

const pairKey = (a: string, b: string) => [a, b].sort().join('|');

const CELL_FOR: Record<CrossDocRelationType, MatrixCellStatus> = {
  EQUIVALENT: 'EQUIVALENT_OR_COMPATIBLE',
  COMPATIBLE: 'EQUIVALENT_OR_COMPATIBLE',
  DIRECT_CONTRADICTION: 'CONTRADICTORY',
  NUMERICAL_INCONSISTENCY: 'CONTRADICTORY',
  QUALIFICATION: 'QUALIFICATION',
  ADDITIONAL_CONTEXT: 'QUALIFICATION',
  SCOPE_DIFFERENCE: 'DIFFERENT_SCOPE',
  TEMPORAL_DIFFERENCE: 'DIFFERENT_SCOPE',
  DEFINITION_DIFFERENCE: 'DIFFERENT_SCOPE',
  DIFFERENT_ATTRIBUTION: 'DIFFERENT_SCOPE',
  DIFFERENT_MODALITY: 'DIFFERENT_SCOPE',
  UNRESOLVED: 'UNRESOLVED',
};
const CELL_SEVERITY: Record<MatrixCellStatus, number> = {
  CONTRADICTORY: 6,
  QUALIFICATION: 5,
  DIFFERENT_SCOPE: 4,
  UNRESOLVED: 3,
  EQUIVALENT_OR_COMPATIBLE: 2,
  NOT_EVALUATED: 1,
  NOT_IDENTIFIED_IN_SELECTED_CONTENT: 0,
  ASSERTED: 7,
};

const ADJUDICATION_TYPES = new Set<CrossDocRelationType>([
  'EQUIVALENT',
  'COMPATIBLE',
  'DIRECT_CONTRADICTION',
  'QUALIFICATION',
  'ADDITIONAL_CONTEXT',
  'SCOPE_DIFFERENCE',
  'TEMPORAL_DIFFERENCE',
  'DEFINITION_DIFFERENCE',
  'UNRESOLVED',
]);

/** Bounds of the sentence containing [start, end). A span ending in punctuation ends there. */
export function sentenceBounds(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } {
  let s = start;
  while (s > 0 && !/[.!?\n]/.test(text[s - 1]!)) s--;
  if (end > start && /[.!?\n]/.test(text[end - 1]!)) return { start: s, end };
  let e = end;
  while (e < text.length && !/[.!?\n]/.test(text[e]!)) e++;
  return { start: s, end: Math.min(text.length, e + 1) };
}

export function sentenceAround(text: string, start: number, end: number): string {
  const b = sentenceBounds(text, start, end);
  return text.slice(b.start, b.end).trim();
}

// ---------------------------------------------------------------------------
// Stage
// ---------------------------------------------------------------------------

export class CompareStage {
  constructor(private readonly deps: CompareDeps) {}

  private stopReason(): 'CANCELLED' | 'DEADLINE' | 'BUDGET' | null {
    if (this.deps.signal?.aborted) return 'CANCELLED';
    const caps: number[] = [];
    const cap = this.deps.coordinator?.getDispatchTimeCapMs('COMPARISON');
    if (cap !== undefined) caps.push(cap);
    if (this.deps.deadlineEpochMs !== undefined) caps.push(this.deps.deadlineEpochMs - Date.now());
    if (caps.length > 0 && Math.min(...caps) < MIN_REMAINING_MS) return 'DEADLINE';
    const remaining = this.deps.coordinator?.getRemainingBudget();
    if (remaining !== undefined && remaining <= 0) return 'BUDGET';
    return null;
  }

  async execute(input: CompareExecutionInput): Promise<CompareExecutionOutput> {
    const startedAt = Date.now();
    const now = this.deps.now ?? (() => new Date());
    const limits = input.limits;
    const telemetryBefore = this.deps.coordinator?.getTelemetry().physicalAttempts ?? 0;
    const notices: string[] = [];
    const limitations: string[] = [];
    let cancelled = false;
    let extractionCalls = 0;
    let adjudicationCalls = 0;
    let technicalShortfall = false;

    const docsInput = [...input.documents].sort(
      (a, b) => a.document.position - b.document.position,
    );
    const documents: CompareDocument[] = [];
    const working: WorkingClaim[] = [];
    let totalKept = 0;

    // 1. Per-document extraction (one call per document, never concatenated).
    for (const d of docsInput) {
      const base = d.document;
      const stop = this.stopReason();
      if (stop) {
        if (stop === 'CANCELLED') cancelled = true;
        technicalShortfall = true;
        documents.push({
          ...base,
          extraction: {
            status: 'NOT_RUN',
            claimsExtracted: 0,
            claimsKept: 0,
            claimsOmitted: 0,
            claimsUnlocated: 0,
            failureCategory: stop,
          },
        });
        continue;
      }
      if (isPrioritizedProvider(this.deps.llmProvider))
        this.deps.llmProvider.setPriority('PRELIMINARY');
      const recorder = new RecordingProvider(this.deps.llmProvider);
      const stage = new ClaimExtractionStage(recorder);
      const out = await stage.executeStage({
        documentId: base.documentId,
        rawContent: d.scopeText,
      });
      extractionCalls += recorder.calls;
      if (recorder.failure !== undefined) {
        const category = classifyProviderFailure(recorder.failure);
        if (category === 'CANCELLED') cancelled = true;
        technicalShortfall = true;
        documents.push({
          ...base,
          extraction: {
            status: 'FAILED',
            claimsExtracted: 0,
            claimsKept: 0,
            claimsOmitted: 0,
            claimsUnlocated: 0,
            failureCategory: String(category).slice(0, 60),
          },
        });
        continue;
      }
      const returned = (recorder.returned as { claims?: unknown[] } | undefined)?.claims ?? [];
      const extracted = returned.length === 0 ? [] : out.claims;
      if (extracted.length === 0) {
        notices.push(`${base.label}: the extractor returned no claims from the selected content.`);
      }
      const room = Math.max(
        0,
        Math.min(limits.maxClaimsPerDocument, limits.maxTotalClaims - totalKept),
      );
      const kept = extracted.slice(0, room);
      totalKept += kept.length;
      let unlocated = 0;
      kept.forEach((c, index) => {
        let span: CompareSpan | undefined;
        if (c.span && c.span.endOffset - c.span.startOffset <= 2000) {
          const quote = d.scopeText.slice(c.span.startOffset, c.span.endOffset);
          if (quote.trim().length > 0) {
            const block = d.blocks.find(
              (b) => b.scopeStart <= c.span!.startOffset && c.span!.startOffset < b.scopeEnd,
            );
            span = {
              documentId: base.documentId,
              claimId: c.id,
              scopeStart: c.span.startOffset,
              scopeEnd: c.span.endOffset,
              ...(block
                ? {
                    documentStart: block.documentStart + (c.span.startOffset - block.scopeStart),
                    documentEnd:
                      block.documentStart +
                      (Math.min(c.span.endOffset, block.scopeEnd) - block.scopeStart),
                  }
                : {}),
              quote,
              quoteSha256: computeSha256(quote),
            };
          }
        }
        if (!span) unlocated++;
        const regions = span
          ? d.blocks
              .filter((b) => b.scopeStart < span!.scopeEnd && span!.scopeStart < b.scopeEnd)
              .slice(0, 10)
              .map((b) => {
                const s = Math.max(span!.scopeStart, b.scopeStart);
                const e = Math.min(span!.scopeEnd, b.scopeEnd);
                return {
                  blockId: b.blockId.slice(0, 64),
                  ...(b.page ? { page: b.page } : {}),
                  documentStart: b.documentStart + (s - b.scopeStart),
                  documentEnd: b.documentStart + (e - b.scopeStart),
                  method: b.method.slice(0, 40),
                  lowConfidenceOcr: b.lowConfidenceRanges.some(([x, y]) => x < e && y > s),
                  heading: b.heading,
                };
              })
          : [];
        const ambiguous = (c.contextNotes ?? '').startsWith('Ambiguous claim');
        const rawWording = span ? span.quote : c.claimText;
        const sentence = span
          ? sentenceAround(d.scopeText, span.scopeStart, span.scopeEnd)
          : c.claimText;
        const lowConfidenceOcr =
          regions.some((r) => r.lowConfidenceOcr) ||
          (!span && d.blocks.some((b) => b.lowConfidenceRanges.length > 0));
        const claimTokens = new Set(contentTokens(c.claimText));
        const sentenceTokens = new Set(contentTokens(sentence));
        const claimNums = [...c.claimText.matchAll(/\b\d+(?:\.\d+)?\b/g)].map((m) => m[0]);
        const sentenceNums = new Set([...sentence.matchAll(/\b\d+(?:\.\d+)?\b/g)].map((m) => m[0]));
        const groundedSubclaim =
          !lowConfidenceOcr &&
          Boolean(span) &&
          claimTokens.size > 0 &&
          isNegated(c.claimText) === isNegated(sentence) &&
          claimNums.every((n) => sentenceNums.has(n)) &&
          containment(claimTokens, sentenceTokens) >= 0.85;
        // Recover missing sentence subject/metric from narrow sub-spans, or isolate an atomic subclaim
        // out of a multi-claim sentence span without losing verbatim sentence grounding.
        const rawFeatures = claimFeatures(rawWording, { ambiguous, now: now() });
        const wording =
          groundedSubclaim &&
          (rawFeatures.entities.length === 0 ||
            !rawFeatures.scope.METRIC ||
            rawWording.length > c.claimText.length * 1.35)
            ? c.claimText
            : rawWording;
        const features =
          wording === rawWording ? rawFeatures : claimFeatures(wording, { ambiguous, now: now() });
        // Modality and attribution are read from the whole sentence ("According to X, …").
        const mod = classifyModality(sentence, { ambiguous, now: now() });
        features.modality = mod.modality;
        features.scope.MODALITY = mod.modality;
        if (mod.attribution) features.attribution = mod.attribution;
        features.scope.ATTRIBUTION =
          mod.attribution ?? (mod.modality === 'ATTRIBUTED' ? 'unnamed source' : null);
        const claim: CompareClaim = {
          id: c.id,
          documentId: base.documentId,
          text: c.claimText.slice(0, 1000),
          ...(span ? { span } : {}),
          located: Boolean(span),
          regions,
          modality: features.modality,
          negated: features.negated,
          ...(features.attribution ? { attribution: features.attribution } : {}),
          scope: features.scope,
          quantities: features.quantities.slice(0, 12).map((q) => ({
            text: q.text.slice(0, 200),
            value: q.value,
            dimension: q.dimension.slice(0, 40),
            ...(q.noun ? { noun: q.noun.slice(0, 60) } : {}),
            precisionClass: q.precisionClass,
            ...(q.year !== undefined ? { year: q.year } : {}),
          })),
          lowConfidenceOcr,
          ambiguous,
        };
        working.push({
          claim,
          features,
          wording,
          position: base.position,
          index,
          heading: regions.some((r) => r.heading),
        });
      });
      if (extracted.length > kept.length) technicalShortfall = true;
      documents.push({
        ...base,
        extraction: {
          status: 'COMPLETE',
          claimsExtracted: extracted.length,
          claimsKept: kept.length,
          claimsOmitted: extracted.length - kept.length,
          claimsUnlocated: unlocated,
        },
      });
    }

    const claims = working.map((w) => w.claim);
    const byId = new Map(working.map((w) => [w.claim.id, w]));
    const completeDocs = new Set(
      documents.filter((d) => d.extraction.status === 'COMPLETE').map((d) => d.documentId),
    );

    // 2. Deterministic candidates across documents.
    const alignable: AlignableClaim[] = working.map((w) => ({
      id: w.claim.id,
      documentId: w.claim.documentId,
      position: w.position,
      index: w.index,
      located: w.claim.located,
      features: w.features,
    }));
    const generation = generateCandidates(alignable, limits.maxCandidatePairs);
    if (generation.omitted.length > 0) technicalShortfall = true;

    // 3. Deterministic relationships.
    const docLevelTexts = new Map<string, string[]>();
    for (const w of working) {
      if (/\bfrom\b[\s\S]{1,40}\bto\b/i.test(w.wording)) {
        const list = docLevelTexts.get(w.claim.documentId) ?? [];
        list.push(w.wording);
        docLevelTexts.set(w.claim.documentId, list);
      }
    }
    const relate = (a: WorkingClaim, b: WorkingClaim) =>
      classifyPair(
        {
          id: a.claim.id,
          text: a.wording,
          features: a.features,
          lowConfidenceOcr: a.claim.lowConfidenceOcr,
          documentChanges: docLevelTexts.get(a.claim.documentId),
        },
        {
          id: b.claim.id,
          text: b.wording,
          features: b.features,
          lowConfidenceOcr: b.claim.lowConfidenceOcr,
          documentChanges: docLevelTexts.get(b.claim.documentId),
        },
      );
    const toRelationship = (
      a: WorkingClaim,
      b: WorkingClaim,
      c: PairClassification,
      extra: Partial<CrossDocRelationship> = {},
    ): CrossDocRelationship => ({
      id: `cr-${stableHash([a.claim.id, b.claim.id], 16)}`,
      type: c.type,
      claimIds: [a.claim.id, b.claim.id],
      documentIds: [a.claim.documentId, b.claim.documentId],
      spans: [a.claim.span, b.claim.span].filter((s): s is CompareSpan => Boolean(s)),
      scopeComparison: c.scopeComparison,
      epistemic: c.epistemic,
      derivation: c.derivation,
      explanation:
        c.addedBy && (c.type === 'QUALIFICATION' || c.type === 'ADDITIONAL_CONTEXT')
          ? `${c.explanation} Added by: ${documents.find((d) => d.documentId === (c.addedBy === 'A' ? a : b).claim.documentId)?.label ?? 'one document'}.`.slice(
              0,
              800,
            )
          : c.explanation.slice(0, 800),
      uncertainty: c.uncertainty.slice(0, 8),
      ...(c.numerical ? { numerical: c.numerical } : {}),
      externalVerification: 'NOT_EXTERNALLY_VERIFIED',
      ...extra,
    });
    const classified: Array<{
      rel: CrossDocRelationship;
      cls: PairClassification;
      a: WorkingClaim;
      b: WorkingClaim;
      score: number;
    }> = [];
    for (const cand of generation.kept) {
      const a = byId.get(cand.claimIds[0])!;
      const b = byId.get(cand.claimIds[1])!;
      const cls = relate(a, b);
      classified.push({ rel: toRelationship(a, b, cls), cls, a, b, score: cand.score });
    }

    // 4. Semantic adjudication, qualification-gated.
    const { task, promptVersion } = LLM_TASKS.compareAdjudication;
    const qualified = providerHasQualifiedRoute(this.deps.llmProvider, task, promptVersion);
    const needing = classified.filter(
      (x) => x.cls.needsAdjudication && x.rel.type === 'UNRESOLVED',
    );
    const requested = Math.min(needing.length, limits.maxAdjudications);
    let run = 0;
    let skippedForResources = 0;
    if (requested > 0 && !qualified) {
      limitations.push(
        `Semantic adjudication is unavailable: the prompt ${promptVersion} is not qualified for any configured model. ${requested} candidate pair(s) that need semantic interpretation remain unresolved.`,
      );
    }
    if (needing.length > limits.maxAdjudications) {
      limitations.push(
        `${needing.length - limits.maxAdjudications} further pair(s) needing semantic interpretation exceed the adjudication limit of ${limits.maxAdjudications} and remain unresolved.`,
      );
    }
    if (qualified) {
      for (const item of needing.slice(0, limits.maxAdjudications)) {
        const stop = this.stopReason();
        if (stop) {
          if (stop === 'CANCELLED') cancelled = true;
          skippedForResources++;
          continue;
        }
        const verdict = await this.adjudicate(item.a, item.b, item.cls, docsInput);
        adjudicationCalls += verdict.calls;
        if (verdict.cancelled) {
          cancelled = true;
          skippedForResources++;
          continue;
        }
        if (verdict.failed) {
          skippedForResources++;
          continue;
        }
        run++;
        if (verdict.relationship) item.rel = verdict.relationship;
      }
      if (skippedForResources > 0) technicalShortfall = true;
    }
    const relationships = classified.map((x) => x.rel);

    // 5. Heading against body within one document.
    const headlineRelationships: CrossDocRelationship[] = [];
    for (const d of documents) {
      const mine = working.filter((w) => w.claim.documentId === d.documentId && w.claim.located);
      const headings = mine.filter((w) => w.heading);
      const bodies = mine.filter((w) => !w.heading);
      for (const h of headings) {
        for (const body of bodies) {
          if (jaccard(h.features.tokens, body.features.tokens) < 0.3) continue;
          const cls = relate(h, body);
          if (
            [
              'QUALIFICATION',
              'ADDITIONAL_CONTEXT',
              'NUMERICAL_INCONSISTENCY',
              'SCOPE_DIFFERENCE',
              'TEMPORAL_DIFFERENCE',
              'DIRECT_CONTRADICTION',
            ].includes(cls.type)
          ) {
            headlineRelationships.push(toRelationship(h, body, cls));
          }
        }
      }
    }

    // 6. Groups (no transitive merge) and the claim matrix.
    const groups = buildGroups(classified);
    const matrix = buildMatrix({
      documents,
      working,
      relationships,
      groups,
      omitted: new Set(generation.omitted.map((c) => pairKey(c.claimIds[0], c.claimIds[1]))),
      completeDocs,
    });

    // 7. Narrative observations.
    const candidateClaimIds = new Map<string, Set<string>>();
    for (const c of generation.ranked) {
      for (const [x, y] of [c.claimIds, [c.claimIds[1], c.claimIds[0]]] as const) {
        const other = byId.get(y);
        if (!other) continue;
        const set = candidateClaimIds.get(x) ?? new Set<string>();
        set.add(other.claim.documentId);
        candidateClaimIds.set(x, set);
      }
    }
    const labelOf = (id: string) =>
      documents.find((d) => d.documentId === id)?.label ?? 'a document';
    const { observations: narrative, omitted: narrativeOmitted } = buildNarrativeObservations({
      claims,
      relationships,
      headlineRelationships,
      completeDocuments: completeDocs,
      omittedPairs: new Set(generation.omitted.map((c) => pairKey(c.claimIds[0], c.claimIds[1]))),
      candidateClaimIds,
      documentLabel: labelOf,
      maxAbsenceObservations: MAX_ABSENCE_OBSERVATIONS,
    });

    // 8. Lens per document (deterministic; no external evidence, so no omission finding).
    const lens = docsInput
      .filter((d) => completeDocs.has(d.document.documentId))
      .map((d) => ({
        documentId: d.document.documentId,
        lens: buildLensAnalysis({
          statement: d.scopeText,
          claims: claims
            .filter((c) => c.documentId === d.document.documentId)
            .map((c) => ({ id: c.id, claimText: c.text })),
          sources: [],
        }),
      }));
    for (const entry of lens) {
      const label = documents.find((d) => d.documentId === entry.documentId)?.label ?? 'A document';
      for (const comp of entry.lens.computations) {
        if (comp.method === 'INTERNAL_CONSISTENCY') {
          notices.push(`${label}: internal numerical inconsistency — ${comp.explanation}`);
        }
      }
    }

    // 9. Lineage between documents.
    const lineage = buildCompareLineage(
      docsInput.map((d) => ({
        documentId: d.document.documentId,
        label: d.document.label,
        kind: d.document.kind,
        text: d.scopeText,
        ...(d.document.metadata.finalUrl ? { finalUrl: d.document.metadata.finalUrl } : {}),
        ...(d.document.metadata.canonicalUrlDeclared
          ? { canonicalUrlDeclared: d.document.metadata.canonicalUrlDeclared }
          : {}),
        ...(d.document.metadata.siteName ? { siteName: d.document.metadata.siteName } : {}),
        ...(d.document.metadata.publishedAt
          ? { publishedAt: d.document.metadata.publishedAt }
          : {}),
      })),
    );

    // 10. Coverage, status and summary.
    const extractedDocs = documents.filter((d) => d.extraction.status === 'COMPLETE').length;
    const claimsOmitted = documents.reduce((s, d) => s + d.extraction.claimsOmitted, 0);
    const claimsUnlocated = documents.reduce((s, d) => s + d.extraction.claimsUnlocated, 0);
    for (const d of documents) {
      if (d.extraction.status !== 'COMPLETE') {
        limitations.push(
          `${d.label}: claims were not extracted (${d.extraction.failureCategory ?? d.extraction.status}); its content was not compared.`,
        );
      } else if (d.extraction.claimsOmitted > 0) {
        limitations.push(
          `${d.label}: ${d.extraction.claimsOmitted} claim(s) beyond the limit of ${limits.maxClaimsPerDocument} per document (or ${limits.maxTotalClaims} in total) were not compared.`,
        );
      }
      if (d.extraction.claimsUnlocated > 0) {
        limitations.push(
          `${d.label}: ${d.extraction.claimsUnlocated} claim(s) could not be located verbatim and were not compared.`,
        );
      }
      if (d.excludedBlockCount > 0) {
        limitations.push(
          `${d.label}: ${d.excludedBlockCount} block(s) were not selected and were not examined.`,
        );
      }
      if (d.provenance.artifactVerification === 'CLIENT_REPORTED') {
        notices.push(
          `${d.label}: text was extracted in your browser; the server could not verify that it matches the original file.`,
        );
      }
      if (d.lowConfidenceOcrBlocks > 0) {
        notices.push(
          `${d.label}: ${d.lowConfidenceOcrBlocks} block(s) contain uncorrected low-confidence OCR; relationships involving them are not definitive.`,
        );
      }
    }
    if (generation.omitted.length > 0) {
      limitations.push(
        `${generation.omitted.length} candidate pair(s) beyond the limit of ${limits.maxCandidatePairs} were not evaluated.`,
      );
    }
    if (narrativeOmitted > 0) {
      limitations.push(
        `${narrativeOmitted} further narrative observation(s) were found but not listed because the report shows at most ${MAX_ABSENCE_OBSERVATIONS} "present in one selection" observations and ${MAX_NARRATIVE_OBSERVATIONS} in total.`,
      );
    }
    if (cancelled) limitations.push('The comparison was cancelled before every step ran.');
    const status: CompareReport['status'] =
      extractedDocs < 2 ? 'FAILED' : technicalShortfall || cancelled ? 'PARTIAL' : 'COMPLETED';
    const adjudicationsSkipped = requested - run;
    const unresolvedCount = relationships.filter((r) => r.type === 'UNRESOLVED').length;

    const count = (types: CrossDocRelationType[]) =>
      relationships.filter((r) => types.includes(r.type)).length;
    const conditional = relationships.filter(
      (r) =>
        r.type === 'NUMERICAL_INCONSISTENCY' &&
        r.numerical?.status === 'CONDITIONALLY_INCONSISTENT',
    ).length;
    const summary = [
      `${documents.length} documents compared (${extractedDocs} with claims extracted, ${claims.length} claims).`,
      `${groups.length} aligned group(s); ${count(['DIRECT_CONTRADICTION', 'NUMERICAL_INCONSISTENCY'])} contradiction(s)${conditional > 0 ? ` (${conditional} conditional on scope neither document states)` : ''}; ${count(['SCOPE_DIFFERENCE', 'TEMPORAL_DIFFERENCE', 'DEFINITION_DIFFERENCE'])} scope, period or definition difference(s); ${count(['DIFFERENT_ATTRIBUTION', 'DIFFERENT_MODALITY'])} attribution or modality difference(s); ${unresolvedCount} unresolved.`,
      'Agreement between documents does not establish that a claim is true, and the comparison does not establish which document is correct. External verification is a separate action.',
    ].join(' ');

    const resources = {
      modelRequests: this.deps.coordinator
        ? Math.max(0, this.deps.coordinator.getTelemetry().physicalAttempts - telemetryBefore)
        : extractionCalls + adjudicationCalls,
      reservedModelRequests: compareModelRequestReservation(limits),
      extractionCalls,
      adjudicationCalls,
      searchRequests: 0 as const,
      durationMs: Math.max(0, Date.now() - startedAt),
    };

    const report = CompareReportSchema.parse({
      version: COMPARE_VERSION,
      comparisonId: input.comparisonId,
      status,
      limits,
      documents,
      claims,
      candidates: generation.kept,
      relationships,
      groups,
      matrix,
      narrative,
      lens,
      lineage,
      coverage: {
        documentsSubmitted: documents.length,
        documentsProcessed: extractedDocs,
        charactersSelected: documents.reduce((s, d) => s + d.selectedChars, 0),
        charactersExcluded: documents.reduce(
          (s, d) => s + Math.max(0, d.totalChars - d.selectedChars),
          0,
        ),
        claimsExtracted: documents.reduce((s, d) => s + d.extraction.claimsExtracted, 0),
        claimsKept: claims.length,
        claimsOmittedByLimit: claimsOmitted,
        claimsUnlocated,
        candidatePairsScored: generation.scored,
        candidatesGenerated: generation.ranked.length,
        candidatesEvaluated: generation.kept.length,
        candidatesOmittedByLimit: generation.omitted.length,
        adjudicationsRequested: requested,
        adjudicationsRun: run,
        adjudicationsSkipped,
        unresolvedRelationships: unresolvedCount,
        complete:
          status === 'COMPLETED' &&
          adjudicationsSkipped === 0 &&
          needing.length <= limits.maxAdjudications &&
          narrativeOmitted === 0,
        limitations: capList(limitations, 16, 'limitation'),
        capabilities: {
          perDocumentExtraction: 'AVAILABLE',
          deterministicAlignment: 'AVAILABLE',
          numericalComparison: 'AVAILABLE',
          semanticAdjudication: qualified ? 'AVAILABLE' : 'QUALIFICATION_BLOCKED',
          narrativeObservations: 'AVAILABLE',
          lineageSignals: 'AVAILABLE',
          hyperlinkLineage: 'NOT_IMPLEMENTED',
          externalVerification: 'USER_TRIGGERED',
        },
      },
      resources,
      summary,
      notices: capList(notices, 12, 'notice'),
      generatedAt: now().toISOString(),
    });
    return { report, cancelled };
  }

  /**
   * One adjudication call for an unresolved pair. Only reached through a qualified route. The
   * model proposes a relationship and quotes; identifiers, quotes and offsets are checked here
   * and the deterministic gates (scope, modality, attribution, numbers) override the proposal.
   */
  private async adjudicate(
    a: WorkingClaim,
    b: WorkingClaim,
    det: PairClassification,
    docs: CompareDocumentExecutionInput[],
  ): Promise<{
    relationship?: CrossDocRelationship;
    calls: number;
    failed?: boolean;
    cancelled?: boolean;
  }> {
    if (isPrioritizedProvider(this.deps.llmProvider))
      this.deps.llmProvider.setPriority('COMPARISON');
    return adjudicatePairWithEnforcement(this.deps.llmProvider, a, b, det, docs);
  }
}

export interface AdjudicatePairResult {
  relationship?: CrossDocRelationship;
  calls: number;
  failed?: boolean;
  cancelled?: boolean;
  schemaValid?: boolean;
  proposedType?: CrossDocRelationType | null;
  claimIdsValid?: boolean;
  quoteAValid?: boolean;
  quoteBValid?: boolean;
  accepted?: boolean;
}

/**
 * Exact production semantic-adjudication invocation and deterministic enforcement path.
 * Used by CompareStage.adjudicate() and by offline/live qualification without bypassing routing.
 */
export async function adjudicatePairWithEnforcement(
  llmProvider: ILLMProvider,
  a: { claim: CompareClaim; features: ClaimFeatures },
  b: { claim: CompareClaim; features: ClaimFeatures },
  det: PairClassification,
  docs: CompareDocumentExecutionInput[],
): Promise<AdjudicatePairResult> {
  const docA = docs.find((d) => d.document.documentId === a.claim.documentId)!;
  const docB = docs.find((d) => d.document.documentId === b.claim.documentId)!;
  const windowOf = (d: CompareDocumentExecutionInput, c: { claim: CompareClaim }) => {
    const s = Math.max(0, (c.claim.span?.scopeStart ?? 0) - PASSAGE_WINDOW);
    const e = Math.min(d.scopeText.length, (c.claim.span?.scopeEnd ?? 0) + PASSAGE_WINDOW);
    return { start: s, text: d.scopeText.slice(s, e) };
  };
  const wa = windowOf(docA, a);
  const wb = windowOf(docB, b);
  const prompt = `You compare two claims taken from two different documents a user submitted.
Classify the relationship of claim A to claim B as one of: EQUIVALENT, COMPATIBLE, DIRECT_CONTRADICTION, QUALIFICATION, ADDITIONAL_CONTEXT, SCOPE_DIFFERENCE, TEMPORAL_DIFFERENCE, DEFINITION_DIFFERENCE, UNRESOLVED.
Quote the exact words from each passage that support your answer. Do not judge which document is true, and do not infer intent or bias. If you are unsure, answer UNRESOLVED.
Claim A id: ${a.claim.id}
Claim B id: ${b.claim.id}

${UNTRUSTED_CONTENT_NOTICE}

Claim A:
${fenceUntrusted('CLAIM_A', a.claim.text)}
Passage A:
${fenceUntrusted('PASSAGE_A', wa.text)}
Claim B:
${fenceUntrusted('CLAIM_B', b.claim.text)}
Passage B:
${fenceUntrusted('PASSAGE_B', wb.text)}`;
  let res: {
    relationship?: unknown;
    claimIds?: unknown;
    quoteA?: unknown;
    quoteB?: unknown;
    rationale?: unknown;
  };
  try {
    res = await llmProvider.generateStructured(
      prompt,
      '{ "relationship": "string", "claimIds": ["string", "string"], "quoteA": "string", "quoteB": "string", "rationale": "string" }',
      { temperature: 0, ...LLM_TASKS.compareAdjudication },
    );
  } catch (err) {
    if (classifyProviderFailure(err) === 'CANCELLED') return { calls: 1, cancelled: true };
    return { calls: 1, failed: true, schemaValid: false };
  }
  const ids = Array.isArray(res.claimIds) ? res.claimIds.map(String).sort() : [];
  const claimIdsValid = ids.join('|') === [a.claim.id, b.claim.id].sort().join('|');
  const proposedRaw = String(res.relationship ?? '') as CrossDocRelationType;
  const typeValid = ADJUDICATION_TYPES.has(proposedRaw);
  const qa = typeof res.quoteA === 'string' ? res.quoteA : '';
  const qb = typeof res.quoteB === 'string' ? res.quoteB : '';
  const schemaValid =
    typeValid &&
    Array.isArray(res.claimIds) &&
    typeof res.quoteA === 'string' &&
    typeof res.quoteB === 'string' &&
    typeof res.rationale === 'string';
  const sentenceRange = (d: CompareDocumentExecutionInput, c: { claim: CompareClaim }) =>
    sentenceBounds(d.scopeText, c.claim.span!.scopeStart, c.claim.span!.scopeEnd);
  const locate = (
    d: CompareDocumentExecutionInput,
    c: { claim: CompareClaim },
    w: { start: number; text: string },
    q: string,
  ) => {
    if (q.length === 0 || q.length > 2000) return -1;
    const range = sentenceRange(d, c);
    let at = w.text.indexOf(q);
    while (at >= 0) {
      const abs = w.start + at;
      if (abs >= range.start && abs + q.length <= range.end) return at;
      at = w.text.indexOf(q, at + 1);
    }
    return -1;
  };
  const ia = locate(docA, a, wa, qa);
  const ib = locate(docB, b, wb, qb);
  const quoteAValid = ia >= 0;
  const quoteBValid = ib >= 0;

  const reject = (code: string, message: string): AdjudicatePairResult => ({
    calls: 1,
    schemaValid,
    proposedType: typeValid ? proposedRaw : null,
    claimIdsValid,
    quoteAValid,
    quoteBValid,
    accepted: false,
    relationship: {
      id: `cr-${stableHash([a.claim.id, b.claim.id], 16)}`,
      type: 'UNRESOLVED',
      claimIds: [a.claim.id, b.claim.id],
      documentIds: [a.claim.documentId, b.claim.documentId],
      spans: [a.claim.span, b.claim.span].filter((s): s is CompareSpan => Boolean(s)),
      scopeComparison: det.scopeComparison,
      epistemic: 'UNRESOLVED',
      derivation: 'NOT_ADJUDICATED',
      explanation: 'Semantic adjudication did not produce a usable relationship.',
      uncertainty: [{ code, message }, ...det.uncertainty].slice(0, 8),
      externalVerification: 'NOT_EXTERNALLY_VERIFIED',
    },
  });

  if (!claimIdsValid) {
    return reject(
      'ADJUDICATION_REJECTED_IDS',
      'The model referred to claims that are not the evaluated pair.',
    );
  }
  if (!typeValid) {
    return reject(
      'ADJUDICATION_REJECTED_TYPE',
      'The model proposed a relationship outside the allowed set.',
    );
  }
  if (!quoteAValid || !quoteBValid) {
    return reject(
      'ADJUDICATION_REJECTED_QUOTE',
      'A quotation was not found verbatim within the sentence of the claim it is meant to support; it was discarded.',
    );
  }
  const span = (
    doc: CompareDocumentExecutionInput,
    c: { claim: CompareClaim },
    start: number,
    quote: string,
  ): CompareSpan => ({
    documentId: doc.document.documentId,
    claimId: c.claim.id,
    scopeStart: start,
    scopeEnd: start + quote.length,
    quote,
    quoteSha256: computeSha256(quote),
  });
  const scope = det.scopeComparison;
  const stated = Object.entries(scope).some(
    ([d, v]) => v === 'DIFFERENT' && d !== 'PREDICATE' && d !== 'MODALITY' && d !== 'ATTRIBUTION',
  );
  const oneSided = oneSidedDimensions(a.features.scope, b.features.scope, [
    'TIME_PERIOD',
    'GEOGRAPHY',
    'POPULATION',
    'DEFINITION',
  ]);
  const numericConflict =
    det.numerical &&
    (det.numerical.status === 'INCONSISTENT' ||
      det.numerical.status === 'CONDITIONALLY_INCONSISTENT');
  const numericAgree =
    det.numerical &&
    (det.numerical.status === 'ESTABLISHED_COMPATIBLE' ||
      det.numerical.status === 'CONDITIONALLY_COMPATIBLE');
  const numericIndeterminate = det.numerical?.status === 'INDETERMINATE';
  const notes: UncertaintyNote[] = [
    {
      code: 'MODEL_INFERRED',
      message:
        'Proposed by a model and checked by deterministic gates. Quotation containment does not establish semantic correctness.',
    },
  ];
  let type: CrossDocRelationType = proposedRaw;
  if (
    type === 'DIRECT_CONTRADICTION' &&
    (stated ||
      oneSided.length > 0 ||
      a.features.modality !== 'FACTUAL' ||
      numericAgree ||
      numericIndeterminate)
  ) {
    type = 'UNRESOLVED';
    notes.push({
      code: numericIndeterminate ? 'GATE_NUMERICAL_INDETERMINATE' : 'GATE_CONTRADICTION_SCOPE',
      message: numericIndeterminate
        ? det.numerical?.reason ||
          'Numerical comparison is indeterminate (e.g. differing denominators or units); contradiction is not accepted.'
        : 'A contradiction needs factual claims with compatible stated scope; this pair does not meet that requirement.',
    });
  }
  if (
    (type === 'EQUIVALENT' || type === 'COMPATIBLE') &&
    (stated || numericConflict || numericIndeterminate)
  ) {
    type = 'UNRESOLVED';
    notes.push({
      code: numericIndeterminate ? 'GATE_NUMERICAL_INDETERMINATE' : 'GATE_AGREEMENT_SCOPE',
      message: numericIndeterminate
        ? det.numerical?.reason ||
          'Numerical comparison is indeterminate (e.g. differing denominators or units); agreement is not accepted.'
        : 'Agreement is not accepted where scope or figures differ.',
    });
  }
  if (type === 'EQUIVALENT' && a.features.negated !== b.features.negated) {
    type = 'UNRESOLVED';
    notes.push({
      code: 'GATE_NEGATION',
      message: 'One claim is negated; equivalence is not accepted.',
    });
  }
  if (a.claim.lowConfidenceOcr || b.claim.lowConfidenceOcr) {
    type = 'UNRESOLVED';
    notes.push({
      code: 'INPUT_EXTRACTION_UNCERTAIN',
      message: 'Low-confidence OCR wording; no definitive relationship.',
    });
  }
  return {
    calls: 1,
    schemaValid,
    proposedType: proposedRaw,
    claimIdsValid,
    quoteAValid,
    quoteBValid,
    accepted: type !== 'UNRESOLVED',
    relationship: {
      id: `cr-${stableHash([a.claim.id, b.claim.id], 16)}`,
      type,
      claimIds: [a.claim.id, b.claim.id],
      documentIds: [a.claim.documentId, b.claim.documentId],
      spans: [span(docA, a, wa.start + ia, qa), span(docB, b, wb.start + ib, qb)],
      scopeComparison: compareScopes(a.features.scope, b.features.scope),
      epistemic: type === 'UNRESOLVED' ? 'UNRESOLVED' : 'MODEL_INFERRED',
      derivation: 'MODEL_ADJUDICATED',
      explanation: (typeof res.rationale === 'string' && res.rationale.trim()
        ? `Model adjudication: ${res.rationale.replace(/\s+/g, ' ').trim()}`
        : 'Model adjudication.'
      ).slice(0, 800),
      uncertainty: notes.slice(0, 8),
      ...(det.numerical ? { numerical: det.numerical } : {}),
      externalVerification: 'NOT_EXTERNALLY_VERIFIED',
    },
  };
}

// ---------------------------------------------------------------------------
// Groups and matrix
// ---------------------------------------------------------------------------

function buildGroups(
  classified: Array<{ rel: CrossDocRelationship; score: number }>,
): AlignedGroup[] {
  const agree = classified
    .filter((x) => x.rel.type === 'EQUIVALENT' || x.rel.type === 'COMPATIBLE')
    .sort((x, y) => y.score - x.score || x.rel.id.localeCompare(y.rel.id));
  const agreement = new Map<string, CrossDocRelationship>();
  for (const x of agree) agreement.set(pairKey(x.rel.claimIds[0], x.rel.claimIds[1]), x.rel);
  const docOf = new Map<string, string>();
  for (const x of classified) {
    docOf.set(x.rel.claimIds[0], x.rel.documentIds[0]);
    docOf.set(x.rel.claimIds[1], x.rel.documentIds[1]);
  }
  const groups: Array<{ members: string[] }> = [];
  const groupOf = new Map<string, number>();
  for (const x of agree) {
    const [a, b] = x.rel.claimIds;
    const ga = groupOf.get(a);
    const gb = groupOf.get(b);
    if (ga === undefined && gb === undefined) {
      groups.push({ members: [a, b] });
      groupOf.set(a, groups.length - 1);
      groupOf.set(b, groups.length - 1);
      continue;
    }
    if (ga !== undefined && gb !== undefined) continue;
    const gi = (ga ?? gb)!;
    const newcomer = ga === undefined ? a : b;
    const members = groups[gi]!.members;
    // Clique rule: the newcomer must agree directly with every member, from a new document.
    const docs = new Set(members.map((m) => docOf.get(m)));
    if (docs.has(docOf.get(newcomer))) continue;
    if (members.every((m) => agreement.has(pairKey(m, newcomer)))) {
      members.push(newcomer);
      groupOf.set(newcomer, gi);
    }
  }
  return groups.map((g) => {
    const rels: CrossDocRelationship[] = [];
    for (let i = 0; i < g.members.length; i++) {
      for (let k = i + 1; k < g.members.length; k++) {
        const r = agreement.get(pairKey(g.members[i]!, g.members[k]!));
        if (r) rels.push(r);
      }
    }
    return {
      id: `cg-${stableHash([...g.members].sort(), 16)}`,
      claimIds: g.members,
      documentIds: g.members.map((m) => docOf.get(m)!),
      agreement: rels.every((r) => r.type === 'EQUIVALENT') ? 'EQUIVALENT' : 'COMPATIBLE',
      relationshipIds: rels.map((r) => r.id).slice(0, 6),
    };
  });
}

function buildMatrix(input: {
  documents: CompareDocument[];
  working: WorkingClaim[];
  relationships: CrossDocRelationship[];
  groups: AlignedGroup[];
  omitted: Set<string>;
  completeDocs: Set<string>;
}): ClaimMatrix {
  const { documents, working, relationships, groups } = input;
  const claimDoc = new Map(working.map((w) => [w.claim.id, w.claim.documentId]));
  const claimById = new Map(working.map((w) => [w.claim.id, w.claim]));
  const relsOf = new Map<string, CrossDocRelationship[]>();
  for (const r of relationships) {
    for (const id of r.claimIds) relsOf.set(id, [...(relsOf.get(id) ?? []), r]);
  }
  const cellFor = (rowClaims: string[], documentId: string, exclude: Set<string> = new Set()) => {
    const own = rowClaims.filter((c) => claimDoc.get(c) === documentId);
    if (own.length > 0) {
      return {
        documentId,
        status: 'ASSERTED' as MatrixCellStatus,
        claimIds: own.slice(0, 4),
        relationshipIds: [] as string[],
      };
    }
    const hits = rowClaims.flatMap((c) =>
      (relsOf.get(c) ?? []).filter(
        (r) =>
          !exclude.has(r.id) && r.claimIds.some((x) => x !== c && claimDoc.get(x) === documentId),
      ),
    );
    if (hits.length > 0) {
      const best = [...hits].sort(
        (x, y) => CELL_SEVERITY[CELL_FOR[y.type]] - CELL_SEVERITY[CELL_FOR[x.type]],
      )[0]!;
      return {
        documentId,
        status: CELL_FOR[best.type],
        claimIds: [
          ...new Set(hits.flatMap((r) => r.claimIds.filter((x) => claimDoc.get(x) === documentId))),
        ].slice(0, 4),
        relationshipIds: [...new Set(hits.map((r) => r.id))].slice(0, 6),
      };
    }
    const unevaluated =
      !input.completeDocs.has(documentId) ||
      rowClaims.some((c) => !claimById.get(c)?.located) ||
      rowClaims.some((c) =>
        working.some(
          (w) => w.claim.documentId === documentId && input.omitted.has(pairKey(c, w.claim.id)),
        ),
      );
    return {
      documentId,
      status: (unevaluated
        ? 'NOT_EVALUATED'
        : 'NOT_IDENTIFIED_IN_SELECTED_CONTENT') as MatrixCellStatus,
      claimIds: [] as string[],
      relationshipIds: [] as string[],
    };
  };
  const rows: ClaimMatrix['rows'] = [];
  const grouped = new Set<string>();
  for (const g of groups) {
    g.claimIds.forEach((c) => grouped.add(c));
    rows.push({
      id: g.id,
      label: claimById.get(g.claimIds[0]!)?.text.slice(0, 300) ?? 'Aligned claims',
      kind: 'GROUP',
      cells: documents.map((d) => {
        const own = g.claimIds.filter((c) => claimDoc.get(c) === d.documentId);
        return own.length > 0
          ? {
              documentId: d.documentId,
              status: 'EQUIVALENT_OR_COMPATIBLE' as MatrixCellStatus,
              claimIds: own,
              relationshipIds: g.relationshipIds,
            }
          : cellFor(g.claimIds, d.documentId, new Set(g.relationshipIds));
      }),
    });
  }
  const strongNonTemporal = new Set<string>();
  for (const r of relationships) {
    if (
      r.type === 'EQUIVALENT' ||
      r.type === 'COMPATIBLE' ||
      r.type === 'DIRECT_CONTRADICTION' ||
      r.type === 'NUMERICAL_INCONSISTENCY' ||
      r.type === 'QUALIFICATION'
    ) {
      strongNonTemporal.add(r.claimIds[0]);
      strongNonTemporal.add(r.claimIds[1]);
    }
  }
  const seenRelLabels = new Set<string>();
  for (const r of relationships) {
    if (r.type === 'EQUIVALENT' || r.type === 'COMPATIBLE') continue;
    const [a, b] = r.claimIds;
    // Skip secondary unresolved/temporal cross-pairings when both claims already have a primary match.
    if (
      (r.type === 'UNRESOLVED' || r.type === 'TEMPORAL_DIFFERENCE') &&
      (grouped.has(a) || strongNonTemporal.has(a)) &&
      (grouped.has(b) || strongNonTemporal.has(b))
    ) {
      continue;
    }
    const sig = `${r.type}:${a}:${b}`;
    if (seenRelLabels.has(sig)) continue;
    seenRelLabels.add(sig);
    rows.push({
      id: r.id,
      label: claimById.get(a)?.text.slice(0, 300) ?? 'Relationship',
      kind: 'RELATIONSHIP',
      cells: documents.map((d) => {
        if (d.documentId === claimDoc.get(a))
          return {
            documentId: d.documentId,
            status: 'ASSERTED' as MatrixCellStatus,
            claimIds: [a],
            relationshipIds: [r.id],
          };
        if (d.documentId === claimDoc.get(b))
          return {
            documentId: d.documentId,
            status: CELL_FOR[r.type],
            claimIds: [b],
            relationshipIds: [r.id],
          };
        return cellFor([a], d.documentId, new Set([r.id]));
      }),
    });
  }
  for (const w of working) {
    const id = w.claim.id;
    if (grouped.has(id) || (relsOf.get(id)?.length ?? 0) > 0) continue;
    rows.push({
      id: `uc-${stableHash([id], 16)}`,
      label: w.claim.text.slice(0, 300),
      kind: 'UNMATCHED_CLAIM',
      cells: documents.map((d) => cellFor([id], d.documentId)),
    });
  }
  return { rows: rows.slice(0, 120) };
}
