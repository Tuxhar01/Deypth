/**
 * Deterministic numerical compatibility between a claim and a piece of evidence.
 *
 * Each stated figure is read as an interval implied by how it is written: its stated precision
 * (significant figures, decimals), exactness markers ("exactly"), approximation markers
 * ("about"), ranges ("between 3 and 5") and inequalities ("more than"). Figures are compared only
 * when they measure the same thing: same unit dimension after conversion, same rate denominator
 * ("per person"), no conflicting year, and no conflicting scope qualifier ("metropolitan" vs "city
 * proper"). There is no universal percentage tolerance: the tolerance is the precision each text
 * itself states.
 *
 * Outcomes:
 * - COMPATIBLE: every addressed figure overlaps a comparable evidence figure.
 * - INCOMPATIBLE: some figure is disjoint from every comparable evidence figure (a genuine
 *   numerical contradiction, at the stated precision).
 * - INDETERMINATE: precision or scope cannot be established (for example "exactly N" against
 *   "approximately N", or the evidence reports the figure for a different scope). Abstain.
 * - NOT_COMPARED: the claim has no figure, or the evidence states no figure of the same kind.
 */

export type NumericCompatibilityVerdict =
  'COMPATIBLE' | 'INCOMPATIBLE' | 'INDETERMINATE' | 'NOT_COMPARED';

export interface StatedQuantity {
  text: string;
  index: number;
  /** Interval implied by the text, in canonical units. */
  lo: number;
  hi: number;
  value: number;
  /** "exactly", "precisely": the writer asserts no rounding. */
  exact: boolean;
  /** "about", "approximately", "estimated": the writer asserts rounding. */
  approximate: boolean;
  /** Integer ending in zeros with no marker: it may be exact or rounded. */
  precisionAmbiguous: boolean;
  /**
   * Explicit precision model (release blocker 1). A round integer count with no marker is
   * ROUND_UNSPECIFIED: it may be an exact tally or a rounded figure, and nothing in the text
   * says which. Its trailing zeros never establish agreement on their own (see `relate`).
   */
  precisionClass:
    | 'EXACT_STATED'
    | 'APPROXIMATE_STATED'
    | 'DECIMAL_STATED'
    | 'INTEGER_STATED'
    | 'ROUND_UNSPECIFIED'
    | 'SCALED'
    | 'RANGE'
    | 'BOUND';
  kind: 'POINT' | 'RANGE' | 'LOWER_BOUND' | 'UPPER_BOUND';
  /** Dimension: percent, currency:USD, length, mass, area, volume, duration, count. */
  dimension: string;
  /** Counted noun for counts (people, cases). Undefined when the text names none. */
  noun?: string;
  /** Normalized rate denominator ("person", "100000 person"). */
  per?: string;
  year?: number;
  scope?: string;
  /**
   * The sentence negates, corrects or disputes something ("was wrong", "not", "corrected"). Such a
   * figure may be the one being refuted, so it is neither compared nor counted as agreement.
   */
  disputed: boolean;
  /** Scale written with the figure ("million" = 1e6). 1 when none is written. */
  scale: number;
  /** Factor from the written unit to the canonical unit of its dimension (km = 1000). */
  unitFactor: number;
}

export interface NumericPairFinding {
  claim: string;
  evidence?: string;
  relation: 'COMPATIBLE' | 'DISJOINT' | 'PRECISION_INSUFFICIENT' | 'SCOPE_MISMATCH';
}

export interface NumericCompatibilityResult {
  verdict: NumericCompatibilityVerdict;
  findings: NumericPairFinding[];
  reason: string;
}

const SCALE: Record<string, number> = {
  thousand: 1e3,
  thousands: 1e3,
  k: 1e3,
  million: 1e6,
  millions: 1e6,
  mn: 1e6,
  m: 1e6,
  billion: 1e9,
  billions: 1e9,
  bn: 1e9,
  b: 1e9,
  trillion: 1e12,
  trillions: 1e12,
  tn: 1e12,
};

/** Unit word to dimension and factor to the canonical unit. */
const UNITS: Array<{ re: RegExp; dimension: string; factor: number }> = [
  { re: /^(percent|per\s?cent|%)$/, dimension: 'percent', factor: 1 },
  { re: /^(percentage\s+points?|pp)$/, dimension: 'percentage-points', factor: 1 },
  { re: /^(km|kilomet(?:re|er)s?)$/, dimension: 'length', factor: 1000 },
  { re: /^(m|met(?:re|er)s?)$/, dimension: 'length', factor: 1 },
  { re: /^(cm|centimet(?:re|er)s?)$/, dimension: 'length', factor: 0.01 },
  { re: /^(mm|millimet(?:re|er)s?)$/, dimension: 'length', factor: 0.001 },
  { re: /^(ft|feet|foot)$/, dimension: 'length', factor: 0.3048 },
  { re: /^(mi|miles?)$/, dimension: 'length', factor: 1609.344 },
  { re: /^(kg|kilograms?|kilos?)$/, dimension: 'mass', factor: 1 },
  { re: /^(g|grams?)$/, dimension: 'mass', factor: 0.001 },
  { re: /^(t|tonnes?|metric\s+tons?)$/, dimension: 'mass', factor: 1000 },
  { re: /^(tons?)$/, dimension: 'mass', factor: 1000 },
  { re: /^(lbs?|pounds?)$/, dimension: 'mass', factor: 0.45359237 },
  { re: /^(square\s+(?:kilomet(?:re|er)s?|km)|km2|km²)$/, dimension: 'area', factor: 1e6 },
  { re: /^(square\s+met(?:re|er)s?|m2|m²)$/, dimension: 'area', factor: 1 },
  { re: /^(hectares?|ha)$/, dimension: 'area', factor: 1e4 },
  { re: /^(cubic\s+met(?:re|er)s?|m3|m³)$/, dimension: 'volume', factor: 1 },
  { re: /^(litres?|liters?|l)$/, dimension: 'volume', factor: 0.001 },
  { re: /^(years?)$/, dimension: 'duration', factor: 365.25 },
  { re: /^(months?)$/, dimension: 'duration', factor: 30.44 },
  { re: /^(days?)$/, dimension: 'duration', factor: 1 },
];

const CURRENCY_SYMBOL: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY' };
const CURRENCY_WORD: Array<[RegExp, string]> = [
  [/^(dollars?|usd)$/, 'USD'],
  [/^(euros?|eur)$/, 'EUR'],
  [/^(pounds\s+sterling|gbp)$/, 'GBP'],
  [/^(yen|jpy)$/, 'JPY'],
  [/^(rupees?|inr)$/, 'INR'],
];

/** Counted nouns that name the same population. */
const NOUN_GROUPS: Array<[RegExp, string]> = [
  [/^(people|persons?|residents?|inhabitants?|individuals?|citizens?|population)$/, 'people'],
  [/^(deaths?|dead|fatalities|killed|lives)$/, 'deaths'],
  [/^(cases?|incidents?)$/, 'cases'],
];

export const SCOPE_QUALIFIERS: Array<[RegExp, string]> = [
  [/\b(metropolitan|metro area|greater)\b/i, 'metro'],
  [/\bcity proper\b/i, 'city-proper'],
  [/\b(urban area|urban agglomeration)\b/i, 'urban'],
  [/\b(worldwide|globally|global)\b/i, 'global'],
  [/\b(nationwide|national(?:ly)?)\b/i, 'national'],
  [/\b(at full pool|at capacity|maximum capacity|design capacity)\b/i, 'capacity'],
];

const REFUTATION_CUES =
  /\b(not|never|no longer|wrong|incorrect|erroneous(?:ly)?|mistaken(?:ly)?|false|corrected|correction|superseded|revised|retracted|disputed|misreported|rather than|instead of)\b/i;

/** Capitalized words that introduce a quantity at the start of a sentence ("Only 31 people"). */
const QUANTITY_INTRODUCERS = new Set(
  'only about around nearly over under some more less fewer just almost roughly approximately exactly precisely all at in on by the a an of to from with and or than total estimated since after before until between up down there here at least most'.split(
    ' ',
  ),
);

const EXACT_RE = /\b(exactly|precisely|a total of exactly)\s*$/i;
const APPROX_RE =
  /\b(approximately|approx\.?|about|around|roughly|nearly|almost|estimated|an estimated|some|circa|ca\.|close to|just over|just under)\s*$|~\s*$/i;
const LOWER_RE = /\b(more than|over|above|greater than|exceeding|at least|in excess of)\s*$/i;
const UPPER_RE = /\b(less than|under|below|fewer than|at most|up to|no more than)\s*$/i;

const NUMBER = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?`;
const SCALE_WORD = String.raw`(?:\s*(thousands?|millions?|billions?|trillions?|bn|mn|tn|[kmb])\b)?`;
const PERCENT = String.raw`(?:\s*(%|percent\b|per\s?cent\b))?`;
const RANGE_SEP = String.raw`\s*(-|–|—|to|and)\s*`;

const QUANTITY_RE = new RegExp(
  String.raw`([$€£¥])?\s?` +
    NUMBER +
    SCALE_WORD +
    PERCENT +
    String.raw`(?:` +
    RANGE_SEP +
    String.raw`([$€£¥])?\s?` +
    NUMBER +
    SCALE_WORD +
    PERCENT +
    String.raw`)?`,
  'gi',
);

function lemma(word: string): string {
  return word.toLowerCase().replace(/[^a-z²³%]/g, '');
}

function precisionStep(
  intPart: string,
  decPart: string | undefined,
): {
  step: number;
  ambiguous: boolean;
} {
  if (decPart !== undefined) return { step: Math.pow(10, -decPart.length), ambiguous: false };
  const digits = intPart.replace(/,/g, '');
  const trailing = digits.length - digits.replace(/0+$/, '').length;
  if (trailing === 0 || digits === '0') return { step: 1, ambiguous: false };
  // Trailing zeros without a marker (or with "about"): the writer's precision is not stated. The
  // figure is read at two significant figures ("100" as 95-105, "5,000,000" as 4.95-5.05 million),
  // which is how round figures are normally meant. Known limit: a writer who rounds to one
  // significant figure ("about 2,000" for 2,400) is read as contradicted; the exactness rule and the
  // abstention on scope differences are the safeguards against acting on that.
  // The last zero is always treated as possibly a rounding digit, so a round ten ("30") is read
  // as 25-35: "30 people died" does not establish a precision that contradicts "31".
  const sig = Math.max(1, digits.length - 2);
  return { step: Math.pow(10, Math.min(trailing, sig)), ambiguous: true };
}

function parseNumber(intPart: string, decPart: string | undefined): number {
  return parseFloat(`${intPart.replace(/,/g, '')}${decPart !== undefined ? `.${decPart}` : ''}`);
}

function isYearLike(
  text: string,
  index: number,
  raw: string,
  hasScale: boolean,
  hasCurrency: boolean,
): boolean {
  if (hasScale || hasCurrency || /[,.]/.test(raw)) return false;
  const n = Number(raw);
  if (!(n >= 1000 && n <= 2199) || raw.length !== 4) return false;
  const after = text.slice(index + raw.length, index + raw.length + 25);
  // "2,000 people" never matches here (comma); "1500 metres" is a quantity, not a year.
  return !/^\s*(%|percent|per\s?cent|[a-z]*met(?:re|er)s?\b|km\b|kg\b|feet\b|ft\b|miles?\b|tonnes?\b|tons?\b|people\b|persons?\b|residents?\b|cases?\b|deaths?\b|units?\b|vehicles?\b|beds?\b)/i.test(
    after,
  );
}

function yearsIn(text: string): Array<{ year: number; index: number }> {
  const out: Array<{ year: number; index: number }> = [];
  const re = /\b(1[5-9]\d\d|2[01]\d\d)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (!isYearLike(text, m.index, m[1]!, false, false)) continue;
    // A year inside a larger comma-grouped number is not a year.
    if (/[\d,]$/.test(text.slice(0, m.index)) || /^[,.]\d/.test(text.slice(m.index + 4))) continue;
    out.push({ year: Number(m[1]), index: m.index });
  }
  return out;
}

function sentenceBounds(text: string, index: number): [number, number] {
  let start = index;
  const breaksBefore = (i: number) =>
    /[!?\n]/.test(text[i]!) || (text[i] === '.' && /\s/.test(text[i + 1] ?? ' '));
  while (start > 0 && !breaksBefore(start - 1)) start--;
  let end = index;
  const endsSentence = (i: number) =>
    /[!?\n]/.test(text[i]!) ||
    (text[i] === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1]!)));
  while (end < text.length && !endsSentence(end)) end++;
  return [start, end];
}

/** Reads every stated figure in a text, excluding years. */
export function extractStatedQuantities(text: string): StatedQuantity[] {
  const out: StatedQuantity[] = [];
  if (!text) return out;
  const years = yearsIn(text);
  QUANTITY_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = QUANTITY_RE.exec(text)) !== null) {
    const [, cur1, int1, dec1, scale1, pct1] = m;
    let [whole, , , , , , sep, cur2, int2, dec2, scale2, pct2] = m;
    // "and" joins a range only after "between"; "from X to Y" is a change, not a range.
    const beforeMatch = text.slice(Math.max(0, m.index - 12), m.index);
    // A year never opens a range with a non-year figure ("in 2011 to 1.4 billion"), and a rate
    // denominator never opens one ("per 100,000 to 45"): the "to" there starts a change.
    const firstIsYear =
      int2 !== undefined &&
      isYearLike(text, m.index + m[0].indexOf(int1!), int1!, Boolean(scale1), Boolean(cur1));
    const secondIsYear =
      int2 !== undefined && !dec2 && !scale2 && !cur2 && /^(1[5-9]\d\d|2[01]\d\d)$/.test(int2);
    const isRange =
      int2 !== undefined &&
      !(firstIsYear && !secondIsYear) &&
      !/\bper\s*$/i.test(beforeMatch) &&
      (sep === 'and'
        ? /\bbetween\s*$/i.test(beforeMatch)
        : !/\bfrom\s+(?:[A-Za-z]+\.?\s+){0,3}?~?\s*[-−–]?\s*$|\bfrom\s*[-−–]?\s*$/i.test(
            text.slice(Math.max(0, m.index - 50), m.index + m[0].search(/[$€£¥\d]/)),
          ));
    if (int2 !== undefined && !isRange) {
      // Keep only the first figure; the second is read on the next iteration.
      const firstLen = Math.max(
        1,
        m[0].search(new RegExp(String.raw`\s*(-|–|—|to|and)\s*[$€£¥]?\s?\d`)),
      );
      whole = m[0].slice(0, firstLen);
      QUANTITY_RE.lastIndex = m.index + firstLen;
      sep = undefined;
      cur2 = undefined;
      int2 = undefined;
      dec2 = undefined;
      scale2 = undefined;
      pct2 = undefined;
    }
    const index = m.index + whole.indexOf(int1!);
    // Inside an identifier or a longer token (for example "STS-31" or "C1_1"): not a figure.
    const prev = text[index - 1] ?? '';
    if (/[A-Za-z_]/.test(prev) || (prev === '-' && /[A-Za-z]/.test(text[index - 2] ?? '')))
      continue;
    if (isYearLike(text, index, int1!, Boolean(scale1), Boolean(cur1)) && !int2) continue;
    // A designator ("Apollo 11", "Route 66", "Windows 10"): a capitalized name word followed by a
    // bare integer. Not a quantity.
    const prevWord = /([A-Za-z]+)\s+$/.exec(text.slice(Math.max(0, index - 30), index))?.[1];
    if (
      prevWord &&
      /^[A-Z][a-z]+$/.test(prevWord) &&
      !QUANTITY_INTRODUCERS.has(prevWord.toLowerCase()) &&
      !dec1 &&
      !/,/.test(int1!) &&
      !scale1 &&
      !pct1 &&
      !cur1 &&
      !int2
    ) {
      continue;
    }

    const before = text.slice(Math.max(0, m.index - 40), m.index);
    const afterStart = m.index + whole.length;
    const after = text.slice(afterStart, afterStart + 60);

    const scaleWord1 = scale1?.toLowerCase();
    const scaleWord2 = scale2?.toLowerCase() ?? scaleWord1;
    // A bare "m" or "b" is a scale only after a currency symbol or when attached to the digits.
    const scaleFactor = (w: string | undefined, attached: boolean, currency: boolean) => {
      if (!w) return 1;
      if ((w === 'm' || w === 'b' || w === 'k') && !attached && !currency) return 1;
      return SCALE[w] ?? 1;
    };
    const attached1 =
      scale1 !== undefined &&
      !/\s/.test(
        whole.slice(whole.indexOf(int1!) + int1!.length + (dec1 ? dec1.length + 1 : 0)).charAt(0),
      );
    let s1 = scaleFactor(scaleWord1, attached1, Boolean(cur1));
    let unitFromScale: string | undefined;
    if (s1 === 1 && (scaleWord1 === 'm' || scaleWord1 === 'k')) unitFromScale = scaleWord1;
    const s2 = int2 ? (scale2 ? scaleFactor(scaleWord2, true, Boolean(cur2 ?? cur1)) : s1) : s1;
    // "3 to 5 million": the scale written on the second figure applies to both.
    if (int2 && !scale1 && scale2) s1 = s2;

    const isPercent = Boolean(pct1 || pct2);
    const v1 = parseNumber(int1!, dec1) * s1;
    const p1 = precisionStep(int1!, dec1);

    // Unit, counted noun and rate denominator from the words that follow.
    const tail = (unitFromScale ? `${unitFromScale} ` : '') + after;
    const words = tail
      .replace(/^[\s,]+/, '')
      .split(/\s+/)
      .slice(0, 4)
      .map((w) => w.replace(/[.,;:)]+$/, ''));
    let dimension = isPercent ? 'percent' : 'count';
    let factor = 1;
    let noun: string | undefined;
    const currency = cur1 ?? cur2;
    if (currency) dimension = `currency:${CURRENCY_SYMBOL[currency] ?? currency}`;
    if (!isPercent && !currency) {
      const two = lemma(`${words[0] ?? ''} ${words[1] ?? ''}`);
      const one = lemma(words[0] ?? '');
      const spaced = `${(words[0] ?? '').toLowerCase()} ${(words[1] ?? '').toLowerCase()}`.trim();
      const unit =
        UNITS.find((u) => u.re.test(spaced)) ??
        UNITS.find((u) => u.re.test((words[0] ?? '').toLowerCase())) ??
        UNITS.find((u) => u.re.test(two)) ??
        UNITS.find((u) => u.re.test(one));
      const cw = CURRENCY_WORD.find(([re]) => re.test(one));
      if (cw) {
        dimension = `currency:${cw[1]}`;
      } else if (unit) {
        dimension = unit.dimension;
        factor = unit.factor;
        if (unit.dimension === 'percent') dimension = 'percent';
      } else if (
        one &&
        /^[a-z]+$/.test(one) &&
        !/^(in|on|at|of|and|or|to|from|by|the|a|an|per|for|is|was|were|are)$/.test(one)
      ) {
        noun = NOUN_GROUPS.find(([re]) => re.test(one))?.[1] ?? one.replace(/s$/, '');
      }
    }
    // Nouns before the figure ("population of 1.4 billion", "death toll of 31").
    if (!noun && dimension === 'count') {
      const pre = before
        .toLowerCase()
        .match(
          /([a-z]+)\s+(?:of|was|is|were|at|stood\s+at|reported\s+at|estimated\s+at|numbered|reached|totalled|totaled)\s*(?:approximately|about|around|roughly|nearly|exactly|some|an estimated|more than|over|under|less than)?\s*$/,
        );
      const w = pre?.[1];
      if (w) {
        const g = NOUN_GROUPS.find(([re]) => re.test(w));
        if (g) noun = g[1];
      }
    }

    const perMatch = tail.match(
      /^[\s,]*(?:[a-z²³]+\s+){0,5}?(?:per|each|for every|(?:a|an)(?=\s+(?:year|day|month|week|hour|person|head)\b))\s+((?:\d[\d,]*\s+)?[a-z]+)\b/i,
    );
    let per: string | undefined;
    if (perMatch) {
      per = perMatch[1]!
        .toLowerCase()
        .replace(/,/g, '')
        .replace(/\b(capita|people|head|resident|inhabitant|citizen)s?\b/, 'person')
        .replace(/s$/, '')
        .replace(/\bpersons?\b/, 'person');
      // "a year", "each day" after a duration-free figure reads as a rate.
    }
    if (/^\s*per\s?cent\b/i.test(after) && !isPercent) {
      dimension = 'percent';
      per = undefined;
    }

    let lo: number;
    let hi: number;
    let kind: StatedQuantity['kind'] = 'POINT';
    const exact = EXACT_RE.test(before);
    const approximate = APPROX_RE.test(before);
    const half1 = (p1.step * s1) / 2;
    if (int2) {
      const v2 = parseNumber(int2, dec2) * s2;
      const p2 = precisionStep(int2, dec2);
      kind = 'RANGE';
      lo = Math.min(v1, v2) - half1;
      hi = Math.max(v1, v2) + (p2.step * s2) / 2;
    } else if (LOWER_RE.test(before)) {
      kind = 'LOWER_BOUND';
      lo = v1;
      hi = Number.POSITIVE_INFINITY;
    } else if (UPPER_RE.test(before)) {
      kind = 'UPPER_BOUND';
      lo = Number.NEGATIVE_INFINITY;
      hi = v1;
    } else if (exact) {
      lo = v1;
      hi = v1;
    } else {
      lo = v1 - half1;
      hi = v1 + half1;
    }

    // Year and scope qualifier from the same sentence, nearest first.
    const [sStart, sEnd] = sentenceBounds(text, index);
    const inSentence = years.filter((y) => y.index >= sStart && y.index <= sEnd);
    // A year belongs to the figure it qualifies: first a year that follows the figure with no other
    // figure in between ("8.1 percent in January 2021"), then one that precedes it the same way
    // ("In 2023, ... 1.438 billion"), and only then the nearest in the sentence.
    const figureEnd = afterStart;
    const following = inSentence.find(
      (y) =>
        y.index >= figureEnd &&
        y.index - figureEnd <= 40 &&
        !/\d/.test(text.slice(figureEnd, y.index)),
    );
    const preceding = [...inSentence]
      .reverse()
      .find((y) => y.index + 4 <= index && !/\d/.test(text.slice(y.index + 4, index)));
    const nearest =
      following ??
      preceding ??
      [...inSentence].sort((a, b) => Math.abs(a.index - index) - Math.abs(b.index - index))[0];
    const sentence = text.slice(sStart, sEnd);
    const scope = SCOPE_QUALIFIERS.find(([re]) => re.test(sentence))?.[1];
    const disputed = REFUTATION_CUES.test(sentence);

    const precisionClass: StatedQuantity['precisionClass'] =
      kind === 'RANGE'
        ? 'RANGE'
        : kind !== 'POINT'
          ? 'BOUND'
          : exact
            ? 'EXACT_STATED'
            : approximate
              ? 'APPROXIMATE_STATED'
              : dec1 !== undefined
                ? 'DECIMAL_STATED'
                : s1 !== 1
                  ? 'SCALED'
                  : p1.ambiguous
                    ? 'ROUND_UNSPECIFIED'
                    : 'INTEGER_STATED';

    out.push({
      text: whole.trim(),
      index,
      lo: lo * factor,
      hi: hi * factor,
      value: v1 * factor,
      exact,
      approximate,
      precisionAmbiguous: p1.ambiguous && !exact && !approximate && !int2,
      precisionClass,
      kind,
      dimension,
      noun,
      per,
      year: nearest?.year,
      scope,
      disputed,
      scale: s1,
      unitFactor: factor,
    });
  }
  return out;
}

function sameKind(a: StatedQuantity, b: StatedQuantity): boolean {
  if (a.dimension !== b.dimension) return false;
  if (a.dimension === 'count' && a.noun && b.noun && a.noun !== b.noun) return false;
  return true;
}

function relate(c: StatedQuantity, e: StatedQuantity): NumericPairFinding['relation'] {
  if ((c.per ?? '') !== (e.per ?? '')) return 'SCOPE_MISMATCH';
  if (c.year !== undefined && e.year !== undefined && c.year !== e.year) return 'SCOPE_MISMATCH';
  if (c.scope && e.scope && c.scope !== e.scope) return 'SCOPE_MISMATCH';
  // Intervals are half-open at their rounding edges: 4.5 billion belongs to "5 billion" or to
  // "4 billion", never to both. Degenerate (exact) intervals are closed.
  const overlap =
    (c.lo < e.hi && e.lo < c.hi) ||
    (c.lo === c.hi && e.lo <= c.lo && c.lo <= e.hi) ||
    (e.lo === e.hi && c.lo <= e.lo && e.lo <= c.hi);
  // A scope stated on one side only, or a year on one side only, makes a mismatch uncertain.
  const scopeUncertain =
    Boolean(c.scope) !== Boolean(e.scope) || (c.year === undefined) !== (e.year === undefined);
  if (!overlap) return scopeUncertain ? 'SCOPE_MISMATCH' : 'DISJOINT';
  // A round count with no stated precision ("1,500 passengers", "30 people") may be an exact
  // tally or a rounded figure. Its trailing zeros alone never establish agreement: when the
  // intervals overlap only because of its assumed rounding, the precision is insufficient.
  // Measurements with units ("1,500 km") keep their conventional rounding.
  const collapse = (q: StatedQuantity) =>
    q.dimension === 'count' && q.precisionClass === 'ROUND_UNSPECIFIED'
      ? { lo: q.value, hi: q.value }
      : { lo: q.lo, hi: q.hi };
  if (c.precisionClass === 'ROUND_UNSPECIFIED' || e.precisionClass === 'ROUND_UNSPECIFIED') {
    const cc = collapse(c);
    const ec = collapse(e);
    const pointOverlap =
      (cc.lo < ec.hi && ec.lo < cc.hi) ||
      (cc.lo === cc.hi && ec.lo <= cc.lo && cc.lo <= ec.hi) ||
      (ec.lo === ec.hi && cc.lo <= ec.lo && ec.lo <= cc.hi);
    if (!pointOverlap) return 'PRECISION_INSUFFICIENT';
  }
  // An exact assertion is not established (or refuted) by a rounded or approximate figure.
  const evidenceImprecise =
    e.approximate || e.precisionAmbiguous || e.kind !== 'POINT' || e.hi > e.lo;
  if (c.exact && evidenceImprecise && !(e.exact && e.value === c.value)) {
    return 'PRECISION_INSUFFICIENT';
  }
  return 'COMPATIBLE';
}

/**
 * Compares the figures in a claim with the figures in an evidence text. Pure and deterministic.
 */
export function assessNumericCompatibility(
  claimText: string,
  evidenceText: string,
  options: {
    /**
     * Compare figures from negated or corrective sentences too. Used when checking that a narrative
     * only restates figures present in evidence (figure presence), not for stance gating.
     */
    includeDisputed?: boolean;
  } = {},
): NumericCompatibilityResult {
  // A negated claim ("is not 640 metres") inverts the comparison, and a disputed evidence figure may
  // be the one being refuted. Neither is compared: the gate stays inert for them.
  const keep = (q: StatedQuantity) => options.includeDisputed || !q.disputed;
  const claimQs = extractStatedQuantities(claimText).filter(keep);
  const evidenceQs = extractStatedQuantities(evidenceText).filter(keep);
  if (claimQs.length === 0) {
    return { verdict: 'NOT_COMPARED', findings: [], reason: 'The claim states no figure.' };
  }
  const findings: NumericPairFinding[] = [];
  const perClaim: Array<NumericPairFinding['relation']> = [];
  for (const c of claimQs) {
    const candidates = evidenceQs.filter((e) => sameKind(c, e));
    if (candidates.length === 0) continue;
    const relations = candidates.map((e) => ({ e, r: relate(c, e) }));
    const pick =
      relations.find((x) => x.r === 'COMPATIBLE') ??
      relations.find((x) => x.r === 'PRECISION_INSUFFICIENT') ??
      relations.find((x) => x.r === 'DISJOINT') ??
      relations[0]!;
    // A figure with any comparable compatible reading is compatible. Disjoint only if every
    // comparable reading is disjoint; scope mismatches do not count as comparable.
    const comparable = relations.filter((x) => x.r !== 'SCOPE_MISMATCH');
    const r =
      comparable.length === 0
        ? 'SCOPE_MISMATCH'
        : comparable.some((x) => x.r === 'COMPATIBLE')
          ? 'COMPATIBLE'
          : comparable.some((x) => x.r === 'PRECISION_INSUFFICIENT')
            ? 'PRECISION_INSUFFICIENT'
            : 'DISJOINT';
    perClaim.push(r);
    findings.push({ claim: c.text, evidence: pick.e.text, relation: r });
  }
  if (perClaim.length === 0) {
    return {
      verdict: 'NOT_COMPARED',
      findings,
      reason: 'The evidence states no figure of the same kind as the claim.',
    };
  }
  if (perClaim.includes('DISJOINT')) {
    return {
      verdict: 'INCOMPATIBLE',
      findings,
      reason:
        'A claimed figure lies outside every comparable evidence figure at its stated precision.',
    };
  }
  if (perClaim.includes('SCOPE_MISMATCH') || perClaim.includes('PRECISION_INSUFFICIENT')) {
    return {
      verdict: 'INDETERMINATE',
      findings,
      reason: perClaim.includes('PRECISION_INSUFFICIENT')
        ? 'The claim asserts a precision the evidence does not state.'
        : 'The evidence reports the figure for a different or unestablished scope.',
    };
  }
  return {
    verdict: 'COMPATIBLE',
    findings,
    reason: 'Every claimed figure is consistent with the evidence at the stated precision.',
  };
}
