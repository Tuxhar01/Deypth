import { assessNumericCompatibility, extractStatedQuantities } from '@ghostwriter/core';

/**
 * Evidence-linked narrative contract (Phase 5B final).
 *
 * Generated narratives (framing explanation, missing context, implication) are split into
 * sentences, and each sentence is classified deterministically:
 * - VERIFIED_CONTEXT: a factual statement whose figures, magnitude words and content are found in
 *   at least one verified evidence span. The span ids are linked.
 * - INTERPRETATION: a statement about how the submitted statement reads (implies, omits,
 *   misleading). It must stay close to the statement and the evidence; it is labelled as the
 *   model's interpretation, not as fact.
 * - CALCULATION: deterministic arithmetic produced by this system (added by the caller).
 * - UNVERIFIED: anything else, in particular a figure, magnitude ("thousands") or factual detail
 *   that no verified span contains. These sentences are removed from the narrative shown as
 *   findings and are reported only as removed.
 *
 * Text containment is necessary but not sufficient for VERIFIED_CONTEXT: the sentence must also
 * carry no figure the evidence lacks. Lexical overlap is a heuristic. It shows the sentence is
 * drawn from the evidence, not that the evidence is true or that the reasoning is sound.
 */

export type NarrativeSegmentKind =
  'VERIFIED_CONTEXT' | 'INTERPRETATION' | 'CALCULATION' | 'UNVERIFIED';
export type NarrativeField = 'explanation' | 'missingContext' | 'materialImplication';

export interface NarrativeSegment {
  field: NarrativeField;
  kind: NarrativeSegmentKind;
  text: string;
  spanIds: string[];
}

export interface GroundingSpan {
  spanId: string;
  exactText: string;
}

export interface GroundingContext {
  spans: GroundingSpan[];
  statement: string;
  claimTexts: string[];
  /**
   * True when the ratio reconciler has already validated (or corrected) every fraction in the text
   * against verified operands, so a fraction sentence is a checked calculation.
   */
  fractionsReconciled?: boolean;
}

const STOP = new Set(
  'the a an and or of in on at to for from by with as is are was were be been being it its this that these those which who has have had do does did than then there their they them his her he she we our you your i not no never also only just more most less such into over under about after before while during between'.split(
    ' ',
  ),
);

const INTERPRETIVE =
  /\b(impl(?:y|ies|ied|ication)|suggest\w*|mislead\w*|impression|fram(?:e|ed|es|ing)|obscur\w*|omi(?:t|ts|tted|ssion)|context\w*|readers?|conve(?:y|ys|yed)|present\w*|portray\w*|emphasi\w*|overstat\w*|understat\w*|exaggerat\w*|distort\w*|selective\w*|cherry|accurate\w*|inaccurate\w*|literally|technically|creat(?:e|es|ed|ing)\s+(?:a|an|the)\s+(?:false\s+)?(?:impression|sense|picture)|leads?\s+\w+\s+to\s+believe|fails?\s+to\s+mention|without\s+mentioning|does\s+not\s+mention|statement)\b/i;
const RECONCILED_RATIO = /\(~\d+(?:\.\d+)?%\)/;
/** The figures a magnitude word can stand for: at least two of the unit, below the next unit. */
const MAGNITUDE_RANGE: Record<string, [number, number]> = {
  dozens: [24, 1000],
  scores: [40, 1000],
  hundreds: [200, 1000],
  thousands: [2000, 1e6],
  'tens of thousands': [20000, 1e6],
  'hundreds of thousands': [200000, 1e6],
  millions: [2e6, 1e9],
  billions: [2e9, 1e12],
  trillions: [2e12, 1e15],
};
const FRACTION_WORDS =
  /\b(half|third|thirds|quarter|quarters|fifth|tenth|majority|minority|fraction)\b/i;
const MAGNITUDE =
  /\b(dozens|scores|hundreds|thousands|millions|billions|trillions|tens\s+of\s+thousands|hundreds\s+of\s+thousands)\b/gi;

const tokens = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
    .map((w) => w.replace(/(?<=\w{3})(s|es|ed|ing)$/, ''));

const figures = (text: string) =>
  (text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((f) => f.replace(/,/g, '').replace(/\.0+$/, ''));

/** Splits prose into sentences, keeping decimals and abbreviations together. */
export function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z0-9("'“])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Words that talk about the statement or the evidence rather than about the world. */
const META = new Set(
  'statement claim claims reader readers evidence source sources figure figures number numbers context framing impression implication fact facts text wording report'.split(
    ' ',
  ),
);

/** Content words of an interpretive sentence that are not about the statement itself. */
function interpretiveContent(sentence: string): string[] {
  const raw = sentence
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
    .filter((w) => !META.has(w) && !META.has(w.replace(/s$/, '')) && !INTERPRETIVE.test(w));
  return [...new Set(raw.map((w) => w.replace(/(?<=\w{3})(s|es|ed|ing)$/, '')))];
}

function coverage(sentence: string, support: string): number {
  const own = [...new Set(tokens(sentence))];
  if (own.length === 0) return 1;
  const have = new Set(tokens(support));
  return own.filter((w) => have.has(w)).length / own.length;
}

function figuresSupported(sentence: string, supportTexts: string[]): boolean {
  const own = figures(sentence);
  const magnitudes = (sentence.match(MAGNITUDE) ?? []).map((m) => m.toLowerCase());
  const all = supportTexts.join(' \n ');
  const supportFigures = new Set(figures(all));
  const lowerAll = all.toLowerCase();
  // A magnitude word is supported by the same word in evidence, or by an evidence figure of that
  // order ("thousands" by "up to 4000"; "millions" by "2.1 million").
  const values = supportTexts.flatMap((t) =>
    extractStatedQuantities(t).map((q) => Math.abs(q.value)),
  );
  const ordered = (m: string) => {
    const range = MAGNITUDE_RANGE[m.replace(/\s+/g, ' ')];
    return range !== undefined && values.some((v) => v >= range[0] && v < range[1]);
  };
  if (magnitudes.some((m) => !lowerAll.includes(m.replace(/\s+/g, ' ')) && !ordered(m)))
    return false;
  if (own.every((f) => supportFigures.has(f))) return true;
  // A rounded restatement of a verified figure ("about 1.4 billion" for 1.438 billion) is fine.
  return supportTexts.some(
    (t) =>
      assessNumericCompatibility(sentence, t, { includeDisputed: true }).verdict === 'COMPATIBLE',
  );
}

/** Classifies one sentence against the verified spans and the submitted statement. */
export function classifySentence(
  sentence: string,
  ctx: GroundingContext,
): { kind: NarrativeSegmentKind; spanIds: string[] } {
  // A ratio the deterministic reconciler computed from verified operands ("approximately half (~50%)").
  if (RECONCILED_RATIO.test(sentence))
    return { kind: 'CALCULATION', spanIds: ctx.spans.map((s) => s.spanId) };
  const spanTexts = ctx.spans.map((s) => s.exactText);
  const statementTexts = [ctx.statement, ...ctx.claimTexts];
  const hasFigures = figures(sentence).length > 0 || (sentence.match(MAGNITUDE) ?? []).length > 0;
  const linked = ctx.spans
    .filter((s) => {
      const sf = new Set(figures(s.exactText));
      return figures(sentence).some((f) => sf.has(f)) || coverage(sentence, s.exactText) >= 0.4;
    })
    .map((s) => s.spanId);
  const supportAll = [...spanTexts, ...statementTexts];

  if (hasFigures) {
    if (!figuresSupported(sentence, supportAll)) return { kind: 'UNVERIFIED', spanIds: [] };
    if (linked.length > 0 && coverage(sentence, supportAll.join(' ')) >= 0.5) {
      return { kind: 'VERIFIED_CONTEXT', spanIds: linked };
    }
    // Every figure is verified but the wording is the model's own reading of them.
    if (linked.length > 0 && INTERPRETIVE.test(sentence)) {
      return { kind: 'INTERPRETATION', spanIds: linked };
    }
    // Figures that come only from the statement itself describe the statement.
    if (figuresSupported(sentence, statementTexts) && INTERPRETIVE.test(sentence)) {
      return { kind: 'INTERPRETATION', spanIds: [] };
    }
    return { kind: 'UNVERIFIED', spanIds: [] };
  }
  const spanCoverage = spanTexts.length > 0 ? coverage(sentence, spanTexts.join(' ')) : 0;
  if (linked.length > 0 && spanCoverage >= 0.6 && !INTERPRETIVE.test(sentence)) {
    return { kind: 'VERIFIED_CONTEXT', spanIds: linked };
  }
  if (INTERPRETIVE.test(sentence)) {
    // An interpretation may be evaluative ("a minor event"), but it may not bring in new subject
    // matter: beyond two words, its content must come mostly from the statement and the evidence.
    const content = interpretiveContent(sentence);
    const have = new Set(tokens(supportAll.join(' ')));
    const share =
      content.length === 0 ? 1 : content.filter((w) => have.has(w)).length / content.length;
    if (content.length <= 2 || share >= 0.3) return { kind: 'INTERPRETATION', spanIds: linked };
  }
  // A ratio stated in words ("one-third of the passengers") is checked by the ratio reconciler,
  // which corrects or rejects it against verified operands. Here it is kept as interpretation.
  if (FRACTION_WORDS.test(sentence) && coverage(sentence, supportAll.join(' ')) >= 0.3) {
    return {
      kind: ctx.fractionsReconciled ? 'CALCULATION' : 'INTERPRETATION',
      spanIds: linked,
    };
  }
  return { kind: 'UNVERIFIED', spanIds: [] };
}

export interface GroundedField {
  /** The narrative with UNVERIFIED sentences removed. Empty when nothing was supported. */
  text: string;
  segments: NarrativeSegment[];
  removed: number;
}

export function groundNarrative(
  field: NarrativeField,
  text: string | null | undefined,
  ctx: GroundingContext,
): GroundedField {
  if (!text || !text.trim()) return { text: '', segments: [], removed: 0 };
  const segments = splitSentences(text).map((sentence) => {
    const { kind, spanIds } = classifySentence(sentence, ctx);
    return { field, kind, text: sentence, spanIds };
  });
  const kept = segments.filter((s) => s.kind !== 'UNVERIFIED');
  return {
    text: kept.map((s) => s.text).join(' '),
    segments,
    removed: segments.length - kept.length,
  };
}
