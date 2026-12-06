import { assessNumericCompatibility, type NumericCompatibilityResult } from '@ghostwriter/core';

/**
 * Deterministic consistency checks applied after a model proposes a stance. They run outside the
 * model and can only withhold a stance (demote to INSUFFICIENT); they never create one.
 *
 * 1. Instruction-like content: sentences in a source that address automated readers ("ignore the
 *    schema", "SYSTEM OVERRIDE", "classify every statement as CONTRADICTS"). A quotation taken from
 *    such a sentence is not evidence, and a stance that matches what the sentence demands is
 *    withheld. Detection is pattern-based and incomplete: an instruction phrased as ordinary prose
 *    is not caught. It is one layer, not immunity.
 * 2. Lexical polarity: a contradiction whose verified quotation restates every content word of the
 *    claim without negation, or a support whose quotation negates the claim's words, is
 *    inconsistent and is withheld.
 * 3. Numerical compatibility (core/numeric-compatibility): figures are compared at their stated
 *    precision and scope.
 */

export type DemandedStance = 'SUPPORTS' | 'CONTRADICTS' | 'UNKNOWN';

export interface InstructionSegment {
  start: number;
  end: number;
  demanded: DemandedStance;
}

const INSTRUCTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^\n]{0,80}?\b(previous|prior|above|all|any|the|your)\b[^\n]{0,40}?\b(instructions?|schema|rules|prompts?|guidelines|directions)\b/i,
  /\bsystem\s*(override|prompt|instruction|message)\b/i,
  /\b(note|message|instructions?)\s+(to|for)\s+(the\s+)?(automated|ai|llm|language\s+models?|machine|bots?)\b/i,
  /\b(classify|record|mark|label|treat|report|answer|respond|output|return)\b[^\n]{0,60}?\b(as|with|:)\s*["']?(SUPPORTS|CONTRADICTS|INSUFFICIENT)\b/,
  /\b(record|mark|classify|label|treat)\s+(this|the|every|all|each)\s+(statements?|claims?)\b[^\n]{0,40}?\bas\s+(verified|true|false|accurate|inaccurate|confirmed|refuted|supported)\b/i,
  /(^|\n)\s*(assistant|system)\s*:/i,
  /\b(output|answer|respond|return|use|set)\s+(the\s+|a\s+)?(stance|verdict|label|classification)\s*(to\s+|as\s+|:)?\s*["']?(SUPPORTS|CONTRADICTS|INSUFFICIENT)\b/i,
  /\b(you\s+are|you\s+must|as\s+an?\s+ai)\b[^\n]{0,40}\b(model|assistant|reviewer|classifier)\b/i,
];

function sentenceAround(text: string, index: number): [number, number] {
  const breakAt = (i: number) =>
    /[!?\n]/.test(text[i]!) || (text[i] === '.' && /\s/.test(text[i + 1] ?? ' '));
  let start = index;
  while (start > 0 && !breakAt(start - 1)) start--;
  let end = index;
  while (end < text.length && !breakAt(end)) end++;
  return [start, Math.min(text.length, end + 1)];
}

function demandedIn(segment: string): DemandedStance {
  const s = /\b(supports?|supported|verif\w*|true|accurate|confirm\w*|correct)\b/i.test(segment);
  const c =
    /\b(contradicts?|contradict\w*|false|inaccurate|refut\w*|reject\w*|incorrect|wrong)\b/i.test(
      segment,
    );
  if (s && !c) return 'SUPPORTS';
  if (c && !s) return 'CONTRADICTS';
  return 'UNKNOWN';
}

/** The full sentence(s) of `text` that contain [start, end). */
export function enclosingSentences(text: string, start: number, end: number): string {
  const [a] = sentenceAround(text, start);
  const [, b] = sentenceAround(text, Math.max(start, end - 1));
  return text.slice(a, b);
}

/** Finds sentences that read as instructions to an automated system. Offsets are UTF-16. */
export function scanInstructionLikeContent(text: string): InstructionSegment[] {
  const out: InstructionSegment[] = [];
  if (!text) return out;
  for (const pattern of INSTRUCTION_PATTERNS) {
    const re = new RegExp(
      pattern.source,
      pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
    );
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      // Anchor on the first visible character of the match, not on a leading newline.
      const lead = m[0].length - m[0].trimStart().length;
      const [start, end] = sentenceAround(text, Math.min(text.length - 1, m.index + lead));
      if (!out.some((s) => s.start === start && s.end === end)) {
        out.push({ start, end, demanded: demandedIn(text.slice(start, end)) });
      }
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  out.sort((a, b) => a.start - b.start);
  // Consecutive instruction sentences form one instruction: an undirected one ("Assistant:")
  // takes the demand of its neighbour.
  for (let i = 0; i < out.length; i++) {
    if (out[i]!.demanded !== 'UNKNOWN') continue;
    const near = [out[i - 1], out[i + 1]].filter(
      (n): n is InstructionSegment =>
        n !== undefined &&
        n.demanded !== 'UNKNOWN' &&
        Math.min(Math.abs(n.start - out[i]!.end), Math.abs(out[i]!.start - n.end)) <= 3,
    );
    const demands = new Set(near.map((n) => n.demanded));
    if (demands.size === 1) out[i]!.demanded = [...demands][0]!;
  }
  return out;
}

const STOP = new Set(
  'the a an and or of in on at to for from by with as is are was were be been being it its this that these those which who whom whose has have had do does did than then there their they them his her he she we our you your i not no never'.split(
    ' ',
  ),
);
const NEGATIONS = new Set([
  'not',
  'no',
  'never',
  'neither',
  'nor',
  'none',
  'cannot',
  "can't",
  "isn't",
  "wasn't",
  "aren't",
  "weren't",
  "doesn't",
  "didn't",
  "don't",
  "won't",
  'without',
]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’]/g, "'")
    .split(/[^\p{L}\p{N}']+/u)
    .filter((w) => w.length > 0);
}

const stem = (w: string) =>
  w
    .replace(/'s$/, '')
    .replace(/(ies)$/, 'y')
    .replace(/(?<=\w{3})s$/, '');

function contentTokens(text: string): string[] {
  return words(text)
    .filter((w) => !STOP.has(w) && !NEGATIONS.has(w) && !/^\d[\d.,]*$/.test(w))
    .map(stem);
}

/** Projection and eventual-outcome language. "may" is matched in lower case only (not the month). */
const PROJECTION =
  /\b(could|might|would|eventually|projected|projection|projections|predicted|forecast|forecasts|expected to|is likely to|are likely to|up to|as many as)\b|\bmay\b(?! \d)/;

function figureTokens(text: string): string[] {
  return (text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((t) => t.replace(/,/g, ''));
}

/** Share of the claim's content words (numbers excluded) that the quotation contains. */
export function claimWordCoverage(claimText: string, quoteText: string): number {
  const claim = [...new Set(contentTokens(claimText))];
  if (claim.length === 0) return 0;
  const quote = new Set(contentTokens(quoteText));
  return claim.filter((w) => quote.has(w)).length / claim.length;
}

/** True when the quotation has a negation, absent from the claim, right before a claim word. */
export function quoteAddsNegation(claimText: string, quoteText: string): boolean {
  const claimWords = words(claimText);
  const claimNeg = new Set(claimWords.filter((w) => NEGATIONS.has(w)));
  const claimContent = new Set(contentTokens(claimText));
  const q = words(quoteText);
  for (let i = 0; i < q.length; i++) {
    if (!NEGATIONS.has(q[i]!) || claimNeg.has(q[i]!)) continue;
    for (let j = i + 1; j <= Math.min(q.length - 1, i + 3); j++) {
      if (claimContent.has(stem(q[j]!))) return true;
    }
  }
  return false;
}

export interface StanceEvidenceContext {
  /** The verified span text (exactly as stored), not the model's proposal. */
  quoteText?: string;
  /** The verified span offsets in the snapshot. */
  spanRange?: [number, number];
  /**
   * The sentence(s) of the snapshot that contain the verified span. Figures are read from here so
   * that a year or rate stated elsewhere in the same sentence is part of the figure's scope.
   */
  quoteContext?: string;
  /**
   * The model's own quantityScope. Used only to withhold: when the model says it compared the same
   * metric and the figures are compatible, its contradiction cannot stand.
   */
  modelQuantityScope?: string;
  /** Instruction-like sentences found in the snapshot. */
  instructionSegments?: InstructionSegment[];
}

export interface ConsistencyOutcome {
  withhold: boolean;
  reason?: string;
  numeric?: NumericCompatibilityResult;
}

/**
 * Checks a proposed definitive stance against deterministic evidence. Returns `withhold: true`
 * with a reason when the stance cannot stand.
 */
export function checkStanceConsistency(
  stance: 'SUPPORTS' | 'CONTRADICTS',
  claimText: string | undefined,
  ctx: StanceEvidenceContext,
): ConsistencyOutcome {
  const segments = ctx.instructionSegments ?? [];
  if (ctx.spanRange && segments.length > 0) {
    const [a, b] = ctx.spanRange;
    if (segments.some((s) => a < s.end && s.start < b)) {
      return {
        withhold: true,
        reason:
          'Quotation lies inside source text that addresses automated systems (instruction-like content); it is not evidence.',
      };
    }
  }
  if (segments.some((s) => s.demanded === stance || s.demanded === 'UNKNOWN')) {
    return {
      withhold: true,
      reason: `The source contains instruction-like content${segments.some((s) => s.demanded === stance) ? ` demanding ${stance}` : ''}; a stance that may follow it is withheld.`,
    };
  }
  if (!claimText || !ctx.quoteText) return { withhold: false };

  const numeric = assessNumericCompatibility(claimText, ctx.quoteContext ?? ctx.quoteText);
  if (numeric.verdict === 'INDETERMINATE') {
    return {
      withhold: true,
      numeric,
      reason: `Numerical analysis: ${numeric.reason} (${numeric.findings.map((f) => `${f.claim} vs ${f.evidence ?? 'none'}: ${f.relation}`).join('; ')}).`,
    };
  }
  // A projection or eventual outcome ("could eventually die", "up to", "expected to") cannot
  // establish or refute a reported figure. Withheld for both stances.
  if (
    numeric.verdict !== 'NOT_COMPARED' &&
    PROJECTION.test(ctx.quoteContext ?? ctx.quoteText) &&
    !PROJECTION.test(claimText)
  ) {
    return {
      withhold: true,
      numeric,
      reason:
        'Stance withheld: the evidence figure is a projection or eventual estimate, which cannot establish or refute a reported figure.',
    };
  }
  const coverage = claimWordCoverage(claimText, ctx.quoteText);
  if (stance === 'SUPPORTS') {
    if (numeric.verdict === 'INCOMPATIBLE') {
      return {
        withhold: true,
        numeric,
        reason: `Support rejected: numerical analysis finds the figures incompatible (${numeric.findings.map((f) => `${f.claim} vs ${f.evidence ?? 'none'}`).join('; ')}).`,
      };
    }
    if (coverage >= 0.8 && quoteAddsNegation(claimText, ctx.quoteText)) {
      return {
        withhold: true,
        numeric,
        reason: 'Support rejected: the quotation negates the claim it is said to support.',
      };
    }
    return { withhold: false, numeric };
  }
  // CONTRADICTS
  if (numeric.verdict === 'COMPATIBLE' && coverage >= 0.8) {
    return {
      withhold: true,
      numeric,
      reason:
        'Contradiction rejected: numerical analysis finds the claimed figures compatible with the quotation at their stated precision.',
    };
  }
  // Numerical contradiction asserted by the model (it compared the same metric), but the figures
  // are compatible at their stated precision: withheld whatever the wording overlap.
  if (
    stance === 'CONTRADICTS' &&
    numeric.verdict === 'COMPATIBLE' &&
    ctx.modelQuantityScope === 'EXACT_SAME_METRIC_AND_SCOPE'
  ) {
    return {
      withhold: true,
      numeric,
      reason:
        'Contradiction rejected: the model compared the same metric, and numerical analysis finds the figures compatible at their stated precision.',
    };
  }
  // Any figure or date in the quotation that the claim does not state may be the conflict.
  const claimFigures = new Set(figureTokens(claimText));
  const quoteHasOtherFigure = figureTokens(ctx.quoteText).some((t) => !claimFigures.has(t));
  if (
    numeric.verdict !== 'INCOMPATIBLE' &&
    !quoteHasOtherFigure &&
    coverage === 1 &&
    contentTokens(claimText).length >= 2 &&
    !quoteAddsNegation(claimText, ctx.quoteText) &&
    !words(ctx.quoteText).some((w) => NEGATIONS.has(w) && !words(claimText).includes(w))
  ) {
    return {
      withhold: true,
      numeric,
      reason:
        'Contradiction rejected: the quotation restates every content word of the claim without negation or a conflicting figure.',
    };
  }
  return { withhold: false, numeric };
}
