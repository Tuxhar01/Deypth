import {
  ANALYSIS_VERSIONS,
  LENS_CATEGORY_SUPPORT,
  LensAnalysisSchema,
  analyzeStatementNumbers,
  lensCapabilities,
  stableHash,
  type EvidenceReference,
  type LensAnalysis,
  type LensCategory,
  type LensFinding,
  type SourceTrustTier,
} from '@ghostwriter/core';
import { isFramingEligibleSource } from '../policy/evidence-policy';

/**
 * Lens: contextual and narrative findings built deterministically from an investigation report.
 * Lens makes no model call. It re-reads what the investigation already verified:
 *
 *  1. Statement framing. A finding is ESTABLISHED only when the framing stage verified it
 *     (verified, semantic support verified, non-neutral classification) AND at least one cited
 *     passage is verified and comes from a framing-eligible source under the evidence policy.
 *  2. Deterministic arithmetic over figures in the submitted text (percentage-point confusion).
 *  3. Questions: deterministic text patterns and omissions proposed by the comparison model with a
 *     verified passage. A question is never a finding and never changes a verdict.
 *
 * Lens never infers intent, bias or deception, and never says that nothing was omitted.
 */

export interface LensSourceInput {
  id: string;
  trustTier?: string;
  title?: string;
  url?: string;
}

export interface LensInput {
  statement: string;
  claims: Array<{ id: string; claimText: string; factualStatus?: string }>;
  sources: LensSourceInput[];
  statementFraming?: {
    framingClassification: string;
    proposedFraming?: string;
    evidenceOutcome: string;
    isVerified: boolean;
    semanticSupportVerified?: boolean;
    missingContext?: string;
    explanation: string;
    materialImplication?: string;
    contextualCoverageStatus?: string;
    verifiedSpans: Array<{
      sourceId: string;
      spanId: string;
      exactText: string;
      startOffset: number;
      endOffset: number;
      isVerified: boolean;
    }>;
    narrativeSegments?: Array<{ field: string; kind: string; text: string; spanIds: string[] }>;
  };
  evidenceCoverage?: {
    contextualSourcesCount?: number;
    evaluatedContextualSourcesCount?: number;
    framingEvaluated?: boolean;
    isComplete?: boolean;
  };
  /** Live path only: omissions proposed by the comparison model, with their original passage. */
  proposedGaps?: Array<{
    claimId: string;
    category: string;
    description: string;
    passage?: {
      sourceId: string;
      spanId: string;
      exactText: string;
      startOffset: number;
      endOffset: number;
      containmentVerified: boolean;
    };
  }>;
}

const FRAMING_CATEGORY: Record<string, LensCategory> = {
  MISLEADING_OMISSION: 'OMITTED_QUALIFICATION',
  DECONTEXTUALIZED: 'MISLEADING_QUOTATION_CONTEXT',
  EXAGGERATED_MAGNITUDE: 'MISSING_BASELINE',
  DISTORTED_DENOMINATOR: 'MISSING_DENOMINATOR',
  CHANGED_DENOMINATORS: 'MISSING_DENOMINATOR',
  OMITTED_TIME_PERIODS: 'SELECTIVE_TIMEFRAME',
  SELECTIVE_CROPPING: 'MISLEADING_QUOTATION_CONTEXT',
  MISSING_SURROUNDING_TEXT: 'MISLEADING_QUOTATION_CONTEXT',
};

const GAP_CATEGORY: Record<string, LensCategory> = {
  MISSING_QUALIFIERS: 'OMITTED_QUALIFICATION',
  OMITTED_TIME_PERIODS: 'SELECTIVE_TIMEFRAME',
  CHANGED_DENOMINATORS: 'MISSING_DENOMINATOR',
  SELECTIVE_CROPPING: 'MISLEADING_QUOTATION_CONTEXT',
  MISSING_SURROUNDING_TEXT: 'MISLEADING_QUOTATION_CONTEXT',
};

const NON_FINDING_CLASSIFICATIONS = new Set(['ACCURATELY_FRAMED', 'UNDETERMINED']);

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function findingId(parts: Array<string | number | undefined>): string {
  return `lf-${stableHash(parts, 16)}`;
}

export function buildLensAnalysis(input: LensInput): LensAnalysis {
  const findings: LensFinding[] = [];
  const limitations: string[] = [
    'Lens examines only the evidence this investigation retrieved and verified. It is not a search for every possible omission.',
    'Lens does not infer intent, bias or deception.',
  ];
  const sourceById = new Map(input.sources.map((s) => [s.id, s]));
  const statementSpan = {
    start: 0,
    end: Math.min(input.statement.length, 2000),
    text: input.statement.slice(0, 2000),
  };
  const framing = input.statementFraming;
  let eligibleContextualPassages = 0;

  // 1. Statement framing.
  const framingEvaluated =
    input.evidenceCoverage?.framingEvaluated ?? (framing !== undefined && framing.isVerified);
  if (framing) {
    const eligibleSpans = framing.verifiedSpans.filter(
      (s) =>
        s.isVerified &&
        isFramingEligibleSource({
          trustTier: sourceById.get(s.sourceId)?.trustTier as SourceTrustTier | undefined,
        }),
    );
    eligibleContextualPassages = eligibleSpans.length;
    const established =
      framing.isVerified &&
      framing.semanticSupportVerified === true &&
      !NON_FINDING_CLASSIFICATIONS.has(framing.framingClassification) &&
      eligibleSpans.length > 0;
    if (established) {
      const category =
        FRAMING_CATEGORY[framing.proposedFraming ?? ''] ??
        FRAMING_CATEGORY[framing.framingClassification] ??
        'OMITTED_QUALIFICATION';
      const evidence: EvidenceReference[] = eligibleSpans.slice(0, 20).map((s) => ({
        sourceId: s.sourceId,
        spanId: s.spanId,
        quotation: clip(s.exactText, 4000),
        startOffset: s.startOffset,
        endOffset: Math.max(s.endOffset, s.startOffset + 1),
        containmentVerified: true,
      }));
      // Missing context: only the sentences grounded in verified passages, else the passages.
      const groundedMissing = (framing.narrativeSegments ?? [])
        .filter((seg) => seg.field === 'missingContext' && seg.kind === 'VERIFIED_CONTEXT')
        .map((seg) => seg.text)
        .join(' ');
      const first = eligibleSpans[0]!;
      const firstSource = sourceById.get(first.sourceId);
      findings.push({
        id: findingId(['framing', category, ...eligibleSpans.map((s) => s.spanId)]),
        category,
        status: 'ESTABLISHED',
        basis: 'VERIFIED_FRAMING',
        epistemic: 'SOURCE_ATTRIBUTED',
        claimIds: input.claims.map((c) => c.id).slice(0, 50),
        statementSpans: [statementSpan],
        explanation: clip(
          framing.explanation || 'Statement framing found a material omission.',
          1500,
        ),
        missingContext: clip(
          groundedMissing || eligibleSpans.map((s) => s.exactText).join(' … '),
          1500,
        ),
        evidence,
        computationIds: [],
        materialityRationale: framing.materialImplication
          ? clip(framing.materialImplication, 1500)
          : undefined,
        scope:
          'The whole submitted statement, against the contextual evidence this investigation retrieved.',
        uncertainty: [
          {
            code: 'MATERIALITY_MODEL_JUDGED',
            message:
              'The passages are verified verbatim in eligible established sources. Their materiality was judged by the framing model and checked by deterministic gates; narrative grounding is lexical, not semantic.',
          },
        ],
        clarification: `Consider adding the context reported by ${clip(firstSource?.title ?? 'the cited source', 120)}: "${clip(first.exactText, 220)}"`,
      });
    } else if (
      framing.isVerified === false ||
      NON_FINDING_CLASSIFICATIONS.has(framing.framingClassification)
    ) {
      if (framing.framingClassification === 'UNDETERMINED') {
        limitations.push(
          `Statement framing was not determined (${framing.evidenceOutcome}). No contextual finding is drawn from it.`,
        );
      }
    }
    if (framing.contextualCoverageStatus && framing.contextualCoverageStatus !== 'ADEQUATE') {
      limitations.push(
        `Contextual evidence coverage was ${framing.contextualCoverageStatus.toLowerCase()}.`,
      );
    }
  } else {
    limitations.push('Statement framing was not evaluated for this investigation.');
  }

  // 2 and 3. Deterministic numerical items and text-pattern questions.
  const numbers = analyzeStatementNumbers(input.statement);
  for (const item of numbers.items) {
    findings.push({
      id: findingId(['num', item.category, item.span.start, item.span.end]),
      category: item.category,
      status: item.status,
      basis: item.basis,
      epistemic: item.status === 'ESTABLISHED' ? 'COMPUTED' : 'UNRESOLVED',
      claimIds: input.claims
        .filter((c) => {
          if (!c.claimText) return false;
          if (
            input.statement.includes(c.claimText) &&
            overlapsClaim(input.statement, c.claimText, item.span)
          ) {
            return true;
          }
          // Fallback for paraphrased/normalized extracted claims sharing the numeric span phrase.
          const phrase = item.span.text.trim().toLowerCase();
          return phrase.length > 0 && c.claimText.toLowerCase().includes(phrase);
        })
        .map((c) => c.id)
        .slice(0, 50),
      statementSpans: [
        { start: item.span.start, end: item.span.end, text: clip(item.span.text, 2000) },
      ],
      explanation: clip(item.explanation, 1500),
      ...(item.missingContext ? { missingContext: clip(item.missingContext, 1500) } : {}),
      evidence: [],
      computationIds: item.computationIds,
      ...(item.materialityRationale ? { materialityRationale: item.materialityRationale } : {}),
      uncertainty: item.uncertainty.slice(0, 10),
      ...(item.status === 'ESTABLISHED' && item.clarification
        ? { clarification: item.clarification }
        : {}),
    });
  }

  // 3b. Omissions proposed by the comparison model. Questions only.
  let modelProposedGapsConsidered = 0;
  for (const gap of input.proposedGaps ?? []) {
    if (!gap.passage || !gap.passage.containmentVerified) continue;
    const category = GAP_CATEGORY[gap.category];
    if (!category) continue;
    modelProposedGapsConsidered++;
    const source = sourceById.get(gap.passage.sourceId);
    const eligible = isFramingEligibleSource({
      trustTier: source?.trustTier as SourceTrustTier | undefined,
    });
    findings.push({
      id: findingId(['gap', category, gap.claimId, gap.passage.spanId]),
      category,
      status: 'UNRESOLVED_QUESTION',
      basis: 'MODEL_PROPOSED_CONTEXT',
      epistemic: 'MODEL_INFERRED',
      claimIds: [gap.claimId],
      statementSpans: [],
      explanation: clip(
        `A comparison model proposed missing context for this claim: ${gap.description}`,
        1500,
      ),
      evidence: [
        {
          sourceId: gap.passage.sourceId,
          spanId: gap.passage.spanId,
          quotation: clip(gap.passage.exactText, 4000),
          startOffset: gap.passage.startOffset,
          endOffset: Math.max(gap.passage.endOffset, gap.passage.startOffset + 1),
          containmentVerified: true,
        },
      ],
      computationIds: [],
      uncertainty: [
        {
          code: 'MODEL_PROPOSAL_ONLY',
          message: `Proposed by one comparison and not verified as material.${eligible ? '' : ' The source is not eligible to establish a framing finding.'}`,
        },
      ],
    });
  }

  // Capability guard (fail closed): nothing is reported in a category without a detector, and a
  // question-only category never becomes an established finding.
  const supported = findings.filter((f) => {
    const support = LENS_CATEGORY_SUPPORT[f.category];
    if (support === 'NOT_ANALYZED') return false;
    if (support === 'QUESTION_ONLY' && f.status === 'ESTABLISHED') return false;
    return true;
  });
  const capabilities = lensCapabilities();

  // De-duplicate by id, keep order: established first.
  const seen = new Set<string>();
  const unique = supported
    .filter((f) => (seen.has(f.id) ? false : (seen.add(f.id), true)))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'ESTABLISHED' ? -1 : 1))
    .slice(0, 60);

  const established = unique.filter((f) => f.status === 'ESTABLISHED').length;
  const questions = unique.length - established;
  limitations.push('Unresolved questions are prompts for the reader, not findings.');

  const status =
    unique.length > 0 ? 'COMPLETED' : framingEvaluated ? 'NO_ELIGIBLE_FINDINGS' : 'PARTIAL';
  const insufficientContextualCoverage =
    !framingEvaluated ||
    framing?.contextualCoverageStatus === 'INSUFFICIENT' ||
    framing?.contextualCoverageStatus === 'NONE';
  const notice =
    established > 0
      ? `${established} contextual finding(s) grounded in verified evidence or computation${questions ? `, and ${questions} unresolved question(s)` : ''}.`
      : insufficientContextualCoverage
        ? `Insufficient contextual evidence to determine whether material context was omitted (${eligibleContextualPassages} eligible contextual passage(s) evaluated). This is an incomplete observation, not a finding that nothing was omitted.${questions ? ` ${questions} unresolved question(s) are listed.` : ''}`
        : `No material omission identified within the investigated evidence (${eligibleContextualPassages} eligible contextual passage(s) evaluated). This is a limited observation, not a finding that nothing was omitted.${questions ? ` ${questions} unresolved question(s) are listed.` : ''}`;

  return LensAnalysisSchema.parse({
    version: ANALYSIS_VERSIONS.LENS,
    status,
    findings: unique,
    quantities: numbers.quantities,
    computations: numbers.computations,
    framing: {
      evaluated: Boolean(framingEvaluated),
      ...(framing ? { classification: framing.framingClassification.slice(0, 60) } : {}),
      ...(framing ? { evidenceOutcome: framing.evidenceOutcome.slice(0, 60) } : {}),
      verified: Boolean(framing?.isVerified && framing.semanticSupportVerified),
    },
    coverage: {
      contextualSourcesEvaluated: input.evidenceCoverage?.evaluatedContextualSourcesCount ?? 0,
      eligibleContextualPassages,
      modelProposedGapsConsidered,
      limitations: limitations.slice(0, 12),
    },
    notice,
    capabilities,
  });
}

function overlapsClaim(
  statement: string,
  claimText: string,
  span: { start: number; end: number },
): boolean {
  const at = statement.indexOf(claimText);
  return at >= 0 && span.start < at + claimText.length && at < span.end;
}
