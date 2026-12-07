import {
  extractStatedQuantities,
  SCOPE_QUALIFIERS,
  type StatedQuantity,
} from './numeric-compatibility';

/**
 * Shared numerical compatibility policy for a stated change ("from X to Y") inside one text.
 *
 * Used by the factual internal-contradiction pathway (`analyzeDirectionalAssertion`) and by Lens
 * computations, so both read the two figures the same way. The figures are read by
 * `extractStatedQuantities`, the same reader used for claim-versus-evidence comparison, and are
 * compared only when they measure the same thing:
 *
 * - same dimension after unit conversion ("2 km" and "1,500 m" are both lengths), same currency,
 *   and percent is never mixed with percentage points;
 * - same counted noun when both figures name one ("120 patients" vs "150 beds" are different);
 * - same rate basis ("per year" vs "per month" is a different measurement period);
 * - no conflicting population or scope qualifier ("of voters" vs "of members", "in Europe" vs
 *   "in Asia", "metropolitan" vs "city proper").
 *
 * A unit, scale or basis written only on the end figure is read as shared ("from 300 to 500
 * people", the ordinary way English elides it). Written only on the start figure, it is not
 * carried to a bare end figure ("from 300 metres to 5"): which quantity the end figure measures is
 * not stated, so the change is ambiguous. When a scale might be elided ("from 900 to 1.2 million"),
 * every reading is computed and a direction is reported only if all readings agree.
 *
 * Figures are compared as stated. Only an explicit approximation marker, a range or a bound widens
 * a figure into an interval; trailing zeros do not. Overlapping intervals give no direction.
 */

export type ChangeComparabilityReason =
  | 'SAME_KIND'
  | 'CONVERTED_UNITS'
  | 'SHARED_UNIT_ON_END_FIGURE'
  | 'DIFFERENT_DIMENSIONS'
  | 'DIFFERENT_CURRENCIES'
  | 'PERCENT_VS_PERCENTAGE_POINTS'
  | 'DIFFERENT_COUNTED_NOUNS'
  | 'UNIT_ON_START_FIGURE_ONLY'
  | 'DIFFERENT_MEASUREMENT_BASIS'
  | 'BASIS_ON_START_FIGURE_ONLY'
  | 'DIFFERENT_POPULATIONS'
  | 'DIFFERENT_SCOPE'
  | 'SCALE_READING_AMBIGUOUS'
  | 'APPROXIMATION_OVERLAP'
  | 'INTERVAL_OVERLAP';

export interface ChangeEndpoint {
  quantity: StatedQuantity;
  /** Offsets of the written figure (currency, digits, scale, percent sign) in the text. */
  start: number;
  end: number;
  negative: boolean;
  /** Words written after the figure, up to the next figure or the end of the clause. */
  tail: string;
  /** Unit word written immediately after the figure, if any. */
  unitWord?: string;
  /** Normalized rate basis ("year", "100000"). */
  basis?: string;
  /** Population or place qualifier ("voters", "europe"). */
  population?: string;
  /** Scope qualifier from `SCOPE_QUALIFIERS` written with this figure. */
  scope?: string;
}

export interface StatedChange {
  from: ChangeEndpoint;
  to: ChangeEndpoint;
  /** Sentence containing the change. */
  sentenceStart: number;
  sentenceEnd: number;
  /** Distinct scope qualifiers named anywhere in that sentence. */
  sentenceScopes: string[];
}

export type ChangeDirection = 'INCREASE' | 'DECREASE' | 'UNCHANGED' | 'INDETERMINATE';

export interface ChangeComparability {
  /** Both figures measure the same kind of quantity, for the same basis, population and scope. */
  comparable: boolean;
  /** Direction of the change. INDETERMINATE unless the figures are comparable and it is decidable. */
  direction: ChangeDirection;
  reason: ChangeComparabilityReason;
  message: string;
  /** Canonical values used for the direction (end-figure units when the unit was shared). */
  startValue?: number;
  endValue?: number;
  /** Label for the shared unit: a dimension, currency code or counted noun. */
  unitLabel?: string;
}

const PREFIX_WORDS = String.raw`(?:[A-Za-z]+\.?\s+){0,3}?~?\s?(?:[$€£¥]\s?)?([-−–]\s?)?$`;
const FROM_PREFIX = new RegExp(String.raw`\bfrom\s+` + PREFIX_WORDS, 'i');
const TO_SUFFIX = new RegExp(String.raw`\bto\s+` + PREFIX_WORDS, 'i');
const YEAR_G = /\b(1[5-9]\d\d|2[01]\d\d)\b/g;
const TAIL_STOP = /[;!?\n]|,(?!\d{3})|\.(?:\s|$)|\b(?:and|but|while|whereas|from|to)\b/i;
const NOT_UNIT_WORD =
  /^(in|on|at|of|and|or|to|from|by|the|a|an|per|for|is|was|were|are|during|between|among|over|under|each|every|since|after|before|than|last|this|that|which|who|when|while|but|with|without|its|their|annually|yearly|monthly|weekly|daily|hourly|quarterly)$/i;

const BASIS_RE =
  /^\s*(?:[A-Za-z²³%]+\s+){0,3}?(?:per\s+((?:\d[\d,]*(?:\.\d+)?)(?:\s+[A-Za-z]+)?|[A-Za-z]+)|(?:a|an|each|every)\s+(year|month|week|day|hour|quarter|decade)\b|(annually|yearly|monthly|weekly|daily|hourly|quarterly|per\s+annum)\b)/i;
const POPULATION_RE =
  /^\s*(?:[A-Za-z²³%]+\s+){0,3}?(?:of|among|in|for)\s+(?:the\s+|a\s+|an\s+|all\s+|its\s+|their\s+)?([A-Za-z][A-Za-z'-]*)/i;
const TEMPORAL_WORDS = new Set(
  'january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec spring summer autumn fall winter first second third fourth last next previous early late mid year years quarter quarters month months week weeks day days decade century fiscal fy q h total real terms value nominal'.split(
    ' ',
  ),
);
const PEOPLE_WORDS = /^(people|persons?|residents?|inhabitants?|population|capita|head)$/i;
const PERIOD_ALIASES: Record<string, string> = {
  annually: 'year',
  yearly: 'year',
  'per annum': 'year',
  annum: 'year',
  monthly: 'month',
  weekly: 'week',
  daily: 'day',
  hourly: 'hour',
  quarterly: 'quarter',
};

function normalizeBasis(raw: string): string {
  const r = raw.toLowerCase().replace(/,/g, '').replace(/\s+/g, ' ').trim();
  if (PERIOD_ALIASES[r]) return PERIOD_ALIASES[r]!;
  const parts = r.split(' ');
  if (/^\d/.test(parts[0] ?? '')) {
    // "per 100,000 people" and "per 100,000" share a basis; "per 100,000 births" does not.
    const noun = parts[1];
    return noun && !PEOPLE_WORDS.test(noun) ? `${parts[0]} ${noun.replace(/s$/, '')}` : parts[0]!;
  }
  const word = parts[0]!.replace(/s$/, '');
  return PEOPLE_WORDS.test(parts[0]!) ? 'person' : (PERIOD_ALIASES[word] ?? word);
}

function figureEnd(text: string, q: StatedQuantity): number {
  const s = text.indexOf(q.text, Math.max(0, q.index - 4));
  return s >= 0 && s <= q.index ? s + q.text.length : q.index + q.text.length;
}

function figureStart(text: string, q: StatedQuantity): number {
  const s = text.indexOf(q.text, Math.max(0, q.index - 4));
  return s >= 0 && s <= q.index ? s : q.index;
}

function sentenceBounds(text: string, index: number): [number, number] {
  let start = index;
  while (
    start > 0 &&
    !/[!?\n]/.test(text[start - 1]!) &&
    !(text[start - 1] === '.' && /\s/.test(text[start] ?? ' '))
  )
    start--;
  let end = index;
  while (
    end < text.length &&
    !/[!?\n]/.test(text[end]!) &&
    !(text[end] === '.' && (end + 1 >= text.length || /\s/.test(text[end + 1]!)))
  )
    end++;
  return [start, Math.min(text.length, end + 1)];
}

function describeTail(
  tail: string,
): Pick<ChangeEndpoint, 'unitWord' | 'basis' | 'population' | 'scope'> {
  const out: Pick<ChangeEndpoint, 'unitWord' | 'basis' | 'population' | 'scope'> = {};
  const unit = /^\s*([A-Za-z²³]+)/.exec(tail)?.[1];
  if (unit && !NOT_UNIT_WORD.test(unit)) out.unitWord = unit;
  const basis = BASIS_RE.exec(tail);
  if (basis) out.basis = normalizeBasis(basis[1] ?? basis[2] ?? basis[3] ?? '');
  const pop = POPULATION_RE.exec(tail)?.[1]?.toLowerCase();
  if (pop && !TEMPORAL_WORDS.has(pop)) out.population = pop.replace(/s$/, '');
  const scope = SCOPE_QUALIFIERS.find(([re]) => re.test(tail))?.[1];
  if (scope) out.scope = scope;
  return out;
}

/**
 * Finds every "from X to Y" change between two stated figures, in text order. Years are not
 * figures ("from 2011 to 2023" is a period), and a rate denominator ("per 100,000") belongs to the
 * figure before it.
 */
export function findStatedChanges(text: string): StatedChange[] {
  const out: StatedChange[] = [];
  if (!text) return out;
  const qs = extractStatedQuantities(text);
  const isRateDenominator = (q: StatedQuantity) =>
    /\bper\s*$/i.test(text.slice(Math.max(0, q.index - 8), q.index));
  for (let i = 0; i < qs.length; i++) {
    const a = qs[i]!;
    if (isRateDenominator(a)) continue;
    const aStart = figureStart(text, a);
    const pre = FROM_PREFIX.exec(text.slice(Math.max(0, aStart - 60), aStart));
    if (!pre) continue;
    let j = i + 1;
    while (j < qs.length && isRateDenominator(qs[j]!)) j++;
    const b = qs[j];
    if (!b) continue;
    const aEnd = figureEnd(text, a);
    const bStart = figureStart(text, b);
    if (bStart < aEnd) continue;
    const gap = text.slice(aEnd, bStart);
    if (gap.length > 100) continue;
    const to = TO_SUFFIX.exec(gap);
    if (!to) continue;
    const tail1 = gap.slice(0, to.index);
    const cleaned = tail1.replace(YEAR_G, ' ').replace(/\bper\s+\d[\d,]*(?:\.\d+)?/gi, ' ');
    if (/[\d;!?\n]|\.\s/.test(cleaned)) continue;
    const bEnd = figureEnd(text, b);
    const rest = text.slice(bEnd, bEnd + 80);
    const stop = rest.search(TAIL_STOP);
    const tail2 = stop < 0 ? rest : rest.slice(0, stop);
    const [sentenceStart, sentenceEnd] = sentenceBounds(text, a.index);
    out.push({
      from: {
        quantity: a,
        start: aStart,
        end: aEnd,
        negative: Boolean(pre[1]),
        tail: tail1,
        ...describeTail(tail1),
      },
      to: {
        quantity: b,
        start: bStart,
        end: bEnd,
        negative: Boolean(to[1]),
        tail: tail2,
        ...describeTail(tail2),
      },
      sentenceStart,
      sentenceEnd,
      sentenceScopes: [
        ...new Set(
          SCOPE_QUALIFIERS.filter(([re]) => re.test(text.slice(sentenceStart, sentenceEnd))).map(
            ([, s]) => s,
          ),
        ),
      ],
    });
  }
  return out;
}

function hasStatedUnit(q: StatedQuantity): boolean {
  return q.dimension !== 'count' || q.noun !== undefined;
}

function unitLabel(q: StatedQuantity): string | undefined {
  if (q.dimension === 'count') return q.noun;
  if (q.dimension.startsWith('currency:')) return q.dimension.slice('currency:'.length);
  return q.dimension;
}

function incomparable(reason: ChangeComparabilityReason, message: string): ChangeComparability {
  return { comparable: false, direction: 'INDETERMINATE', reason, message };
}

interface Reading {
  lo: number;
  hi: number;
  point: boolean;
}

function reading(q: StatedQuantity, negative: boolean, factor: number): Reading {
  const interval = q.approximate || q.kind !== 'POINT';
  const lo = (interval ? q.lo : q.value) * factor;
  const hi = (interval ? q.hi : q.value) * factor;
  return negative ? { lo: -hi, hi: -lo, point: !interval } : { lo, hi, point: !interval };
}

function directionOf(a: Reading, b: Reading): ChangeDirection {
  if (a.point && b.point) {
    return b.lo > a.lo ? 'INCREASE' : b.lo < a.lo ? 'DECREASE' : 'UNCHANGED';
  }
  if (a.hi < b.lo) return 'INCREASE';
  if (a.lo > b.hi) return 'DECREASE';
  return 'INDETERMINATE';
}

/** A figure written in full (with grouping, or of 1,000 or more) cannot carry an elided scale. */
function mayCarryElidedScale(q: StatedQuantity): boolean {
  return q.scale === 1 && !/,/.test(q.text) && Math.abs(q.value / q.unitFactor) < 1000;
}

/**
 * Decides whether the two figures of a stated change measure the same thing and, if so, the
 * direction of the change. Never returns a direction for incompatible or ambiguous figures.
 */
export function assessChangeComparability(change: StatedChange): ChangeComparability {
  const a = change.from.quantity;
  const b = change.to.quantity;
  const unitA = hasStatedUnit(a);
  const unitB = hasStatedUnit(b);

  if (unitA && !unitB) {
    return incomparable(
      'UNIT_ON_START_FIGURE_ONLY',
      `The start figure is stated in ${unitLabel(a)} but the end figure states no unit, so it is not established that both measure the same quantity.`,
    );
  }
  let reason: ChangeComparabilityReason = 'SAME_KIND';
  if (!unitA && unitB) {
    reason = 'SHARED_UNIT_ON_END_FIGURE';
  } else if (unitA && unitB) {
    if (a.dimension !== b.dimension) {
      if (a.dimension.startsWith('currency:') && b.dimension.startsWith('currency:')) {
        return incomparable(
          'DIFFERENT_CURRENCIES',
          `Cannot compare across different currencies (${unitLabel(a)} vs ${unitLabel(b)}).`,
        );
      }
      const pct = new Set([a.dimension, b.dimension]);
      if (pct.has('percent') && pct.has('percentage-points')) {
        return incomparable(
          'PERCENT_VS_PERCENTAGE_POINTS',
          'One figure is a percentage and the other is in percentage points; they are different quantities.',
        );
      }
      return incomparable(
        'DIFFERENT_DIMENSIONS',
        `Cannot compare across incompatible units (${unitLabel(a) ?? a.dimension} vs ${unitLabel(b) ?? b.dimension}).`,
      );
    }
    if (a.dimension === 'count' && a.noun && b.noun && a.noun !== b.noun) {
      return incomparable(
        'DIFFERENT_COUNTED_NOUNS',
        `Cannot compare counts of different things (${a.noun} vs ${b.noun}).`,
      );
    }
    if (a.unitFactor !== b.unitFactor) reason = 'CONVERTED_UNITS';
  }

  const { from, to } = change;
  if (from.basis && to.basis && from.basis !== to.basis) {
    return incomparable(
      'DIFFERENT_MEASUREMENT_BASIS',
      `The figures are rates over different bases or periods (per ${from.basis} vs per ${to.basis}).`,
    );
  }
  if (from.basis && !to.basis) {
    return incomparable(
      'BASIS_ON_START_FIGURE_ONLY',
      `The start figure is a rate per ${from.basis} but the end figure states no basis.`,
    );
  }
  if (from.population && to.population && from.population !== to.population) {
    return incomparable(
      'DIFFERENT_POPULATIONS',
      `The figures describe different populations or places (${from.population} vs ${to.population}).`,
    );
  }
  if (from.scope && to.scope && from.scope !== to.scope) {
    return incomparable(
      'DIFFERENT_SCOPE',
      `The figures describe different scopes (${from.scope} vs ${to.scope}).`,
    );
  }
  // Two different scope qualifiers in the sentence ("metropolitan ... city proper"): which figure
  // each one qualifies is not established.
  if (change.sentenceScopes.length > 1) {
    return incomparable(
      'DIFFERENT_SCOPE',
      `The sentence names more than one scope (${change.sentenceScopes.join(', ')}), so the figures may describe different scopes.`,
    );
  }

  // A bare start figure adopts the end figure's unit ("from 2 to 3 km").
  const startFactor = reason === 'SHARED_UNIT_ON_END_FIGURE' ? b.unitFactor : 1;
  const startReadings: Reading[] = [reading(a, from.negative, startFactor)];
  const endReadings: Reading[] = [reading(b, to.negative, 1)];
  if (b.scale !== 1 && mayCarryElidedScale(a)) {
    startReadings.push(reading(a, from.negative, startFactor * b.scale));
  }
  if (a.scale !== 1 && mayCarryElidedScale(b)) {
    endReadings.push(reading(b, to.negative, a.scale));
  }
  const directions = new Set<ChangeDirection>();
  for (const s of startReadings) for (const e of endReadings) directions.add(directionOf(s, e));

  const label = unitLabel(b) ?? unitLabel(a);
  const base = {
    comparable: true,
    startValue: (from.negative ? -1 : 1) * a.value * startFactor,
    endValue: (to.negative ? -1 : 1) * b.value,
    ...(label ? { unitLabel: label } : {}),
  };
  if (directions.size > 1) {
    return {
      ...base,
      direction: 'INDETERMINATE',
      reason: 'SCALE_READING_AMBIGUOUS',
      message:
        'A scale is written on only one figure, and the direction depends on whether it applies to both.',
    };
  }
  const direction = [...directions][0]!;
  if (direction === 'INDETERMINATE') {
    const approximate = a.approximate || b.approximate;
    return {
      ...base,
      direction,
      reason: approximate ? 'APPROXIMATION_OVERLAP' : 'INTERVAL_OVERLAP',
      message: approximate
        ? 'The figures are stated as approximate and their stated precision overlaps, so the direction cannot be established.'
        : 'The figures are ranges or bounds that overlap, so the direction cannot be established.',
    };
  }
  return {
    ...base,
    direction,
    reason,
    message:
      reason === 'CONVERTED_UNITS'
        ? 'Both figures measure the same dimension; compared after unit conversion.'
        : 'Both figures measure the same kind of quantity.',
  };
}
