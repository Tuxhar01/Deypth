import { extractStatedQuantities } from '../domain/numeric-compatibility';
import { assessChangeComparability, findStatedChanges } from '../domain/change-compatibility';
import { checkStatementNumericalIntegrity } from '../domain/numerical';
import type { LensCategory, NumericalComputation, NumericalQuantity } from './contracts';
import { stableHash } from './stable-id';

/**
 * Deterministic numerical reading of a submitted statement for Lens. Everything here is computed
 * from figures stated in the text itself; nothing is looked up or inferred about the world.
 *
 * Output:
 *  - an inventory of stated quantities with their explicit precision class;
 *  - computations (percentage-point difference, relative change, absolute difference, internal
 *    consistency) with their inputs, method, rounding and assumptions;
 *  - candidate Lens items: ESTABLISHED only for a demonstrable arithmetic confusion
 *    (a percentage-point change stated as a percent change), otherwise questions.
 */

export interface NumericalLensItem {
  category: LensCategory;
  status: 'ESTABLISHED' | 'UNRESOLVED_QUESTION';
  basis: 'NUMERICAL_COMPUTATION' | 'TEXT_PATTERN';
  span: { start: number; end: number; text: string };
  explanation: string;
  missingContext?: string;
  materialityRationale?: string;
  clarification?: string;
  computationIds: string[];
  uncertainty: Array<{ code: string; message: string }>;
}

export interface NumericalAnalysis {
  quantities: NumericalQuantity[];
  computations: NumericalComputation[];
  items: NumericalLensItem[];
}

const MAX_QUANTITIES = 60;
const PERCENT = String.raw`(?:%|\s?percent\b|\s?per\s?cent\b)`;
const NUM = String.raw`(\d+(?:\.\d+)?)`;
const CHANGE_VERB = String.raw`(rose|rise|rises|increased|increase|increases|grew|grow|grows|jumped|climbed|surged|fell|fall|falls|declined|decline|declines|dropped|drop|drops|decreased|decrease|decreases|plunged|slipped)`;

function round(n: number, digits: number): number {
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function display(n: number, unit: string): string {
  const r = Math.abs(n) >= 100 ? round(n, 0) : Math.abs(n) >= 10 ? round(n, 1) : round(n, 2);
  return `${r} ${unit}`.trim();
}

function sentenceAround(text: string, index: number): { start: number; end: number } {
  let start = index;
  while (start > 0 && !/[.!?\n]/.test(text[start - 1]!)) start--;
  let end = index;
  while (
    end < text.length &&
    !/[!?\n]/.test(text[end]!) &&
    !(text[end] === '.' && /\s|$/.test(text[end + 1] ?? ' '))
  )
    end++;
  return { start, end: Math.min(text.length, end + 1) };
}

export function analyzeStatementNumbers(text: string): NumericalAnalysis {
  const quantities: NumericalQuantity[] = extractStatedQuantities(text)
    .slice(0, MAX_QUANTITIES)
    .map((q) => ({
      id: `q-${stableHash([q.index, q.text], 12)}`,
      text: q.text.slice(0, 200),
      start: q.index,
      end: Math.min(text.length, q.index + q.text.length),
      value: q.value,
      dimension: q.dimension,
      ...(q.noun ? { noun: q.noun.slice(0, 60) } : {}),
      precisionClass: q.precisionClass,
      kind: q.kind,
      precisionUnstated: q.dimension === 'count' && q.precisionClass === 'ROUND_UNSPECIFIED',
      ...(q.year !== undefined ? { year: q.year } : {}),
      ...(q.scope ? { scope: q.scope.slice(0, 60) } : {}),
      ...(q.per ? { per: q.per.slice(0, 60) } : {}),
    }));
  const computations: NumericalComputation[] = [];
  const items: NumericalLensItem[] = [];
  const quantityAt = (index: number) =>
    quantities.find((q) => q.start <= index && index < Math.max(q.end, q.start + 1));
  const changes = findStatedChanges(text);
  const comparableChangeAt = (aIndex: number, bIndex: number) => {
    const change = changes.find(
      (c) => c.from.quantity.index === aIndex && c.to.quantity.index === bIndex,
    );
    if (!change) return null;
    const result = assessChangeComparability(change);
    return result.comparable ? result : null;
  };

  // 1. Changes between two percentages: "from 4% to 6%" (allowing years like "in 2022" between).
  const pctChange = new RegExp(
    String.raw`\bfrom\s+${NUM}${PERCENT}[^.;]{0,40}?\bto\s+${NUM}${PERCENT}`,
    'gi',
  );
  let m: RegExpExecArray | null;
  while ((m = pctChange.exec(text)) !== null) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (!(a > 0)) continue;
    const pp = b - a;
    const rel = (pp / a) * 100;
    const aIndex = m.index + m[0].indexOf(m[1]!);
    const bIndex = m.index + m[0].lastIndexOf(m[2]!);
    // Shared policy: both percentages must describe the same population, scope and basis.
    if (!comparableChangeAt(aIndex, bIndex)) continue;
    const qa = quantityAt(aIndex);
    const qb = quantityAt(bIndex);
    const inputs = [
      {
        quantityId: qa?.id ?? `q-${stableHash([aIndex, m[1]], 12)}`,
        text: `${m[1]}%`,
        value: a,
        provenance: 'SUBMITTED_TEXT' as const,
      },
      {
        quantityId: qb?.id ?? `q-${stableHash([bIndex, m[2]], 12)}`,
        text: `${m[2]}%`,
        value: b,
        provenance: 'SUBMITTED_TEXT' as const,
      },
    ];
    const ppComp: NumericalComputation = {
      id: `nc-${stableHash(['pp', aIndex, bIndex], 12)}`,
      method: 'PERCENTAGE_POINT_DIFFERENCE',
      inputs,
      result: round(pp, 6),
      unit: 'percentage points',
      displayResult: display(pp, 'percentage points'),
      rounding: 'Shown to at most two decimal places; computed exactly from the stated values.',
      assumptions: [
        'Both percentages describe the same quantity, population and measurement method.',
      ],
      explanation: `${b}% minus ${a}% is ${display(pp, 'percentage points')}.`,
    };
    const relComp: NumericalComputation = {
      id: `nc-${stableHash(['rel', aIndex, bIndex], 12)}`,
      method: 'RELATIVE_CHANGE',
      inputs,
      result: round(rel, 6),
      unit: 'percent',
      displayResult: display(rel, 'percent'),
      rounding: 'Shown to at most two decimal places; computed exactly from the stated values.',
      assumptions: [
        'Both percentages describe the same quantity, population and measurement method.',
      ],
      explanation: `The change from ${a}% to ${b}% is a relative change of ${display(rel, 'percent')} (${display(pp, 'percentage points')} divided by ${a}%).`,
    };
    computations.push(ppComp, relComp);

    // Is the change stated as "rose N percent" (when N is actually percentage points) OR
    // "N-percentage-point reduction" (when N is actually the relative percent change)?
    const sentence = sentenceAround(text, m.index);
    const sentenceText = text.slice(sentence.start, sentence.end);
    const statedPct = new RegExp(
      String.raw`${CHANGE_VERB}\s+(?:by\s+)?${NUM}${PERCENT}(?!\s*-?\s*points?)`,
      'i',
    ).exec(sentenceText);
    const statedPoints = new RegExp(String.raw`${NUM}\s*-?\s*percentage[- ]?points?\b`, 'i').exec(
      sentenceText,
    );
    if (statedPct) {
      const n = Number(statedPct[2]);
      const matchesPoints = Math.abs(n - Math.abs(pp)) <= Math.max(0.05, Math.abs(pp) * 0.02);
      const matchesRelative = Math.abs(n - Math.abs(rel)) <= Math.max(0.5, Math.abs(rel) * 0.02);
      if (matchesPoints && !matchesRelative) {
        const start = sentence.start + statedPct.index;
        items.push({
          category: 'PERCENTAGE_POINT_CONFUSION',
          status: 'ESTABLISHED',
          basis: 'NUMERICAL_COMPUTATION',
          span: { start, end: start + statedPct[0].length, text: statedPct[0] },
          explanation: `The statement describes a change from ${a}% to ${b}% as "${statedPct[0].trim()}". That difference is ${display(pp, 'percentage points')}; as a relative change it is ${display(rel, 'percent')}.`,
          missingContext: `The change is ${display(pp, 'percentage points')} (a relative change of ${display(rel, 'percent')}).`,
          materialityRationale:
            'A percentage-point difference reported as a percent change understates or overstates the relative size of the change.',
          clarification: `Say "${display(Math.abs(pp), 'percentage points')}" or "${display(Math.abs(rel), 'percent')}" explicitly.`,
          computationIds: [ppComp.id, relComp.id],
          uncertainty: [
            {
              code: 'SAME_MEASURE_ASSUMED',
              message: 'Computed from the stated figures, assuming both describe the same measure.',
            },
          ],
        });
      }
    } else if (statedPoints) {
      const n = Number(statedPoints[1]);
      const matchesPoints = Math.abs(n - Math.abs(pp)) <= Math.max(0.05, Math.abs(pp) * 0.02);
      const matchesRelative = Math.abs(n - Math.abs(rel)) <= Math.max(0.5, Math.abs(rel) * 0.02);
      if (matchesRelative && !matchesPoints) {
        const start = sentence.start + statedPoints.index;
        items.push({
          category: 'PERCENTAGE_POINT_CONFUSION',
          status: 'ESTABLISHED',
          basis: 'NUMERICAL_COMPUTATION',
          span: { start, end: start + statedPoints[0].length, text: statedPoints[0] },
          explanation: `The statement describes a change from ${a}% to ${b}% as "${statedPoints[0].trim()}". That difference is ${display(Math.abs(pp), 'percentage points')}, while ${display(Math.abs(rel), 'percent')} is the relative reduction.`,
          missingContext: `The change is ${display(Math.abs(pp), 'percentage points')} (a ${display(Math.abs(rel), 'percent')} relative reduction).`,
          materialityRationale:
            'A relative percentage change reported as percentage points misstates the absolute magnitude of the change.',
          clarification: `Say "${display(Math.abs(pp), 'percentage points')}" or a "${display(Math.abs(rel), 'percent')} relative ${rel < 0 ? 'reduction' : 'increase'}" explicitly.`,
          computationIds: [ppComp.id, relComp.id],
          uncertainty: [
            {
              code: 'SAME_MEASURE_ASSUMED',
              message: 'Computed from the stated figures, assuming both describe the same measure.',
            },
          ],
        });
      }
    }
  }

  // 2. Other "from X to Y" changes between figures of the same dimension.
  const genericChange =
    /\bfrom\s+[$€£¥]?(\d[\d,]*(?:\.\d+)?)\b[^.;]{0,40}?\bto\s+[$€£¥]?(\d[\d,]*(?:\.\d+)?)\b/gi;
  while ((m = genericChange.exec(text)) !== null) {
    if (new RegExp(PERCENT, 'i').test(text.slice(m.index, m.index + m[0].length + 9))) continue;
    const aIndex = m.index + m[0].indexOf(m[1]!);
    const bIndex = m.index + m[0].lastIndexOf(m[2]!);
    const qa = quantityAt(aIndex);
    const qb = quantityAt(bIndex);
    if (!qa || !qb || qa.dimension === 'percent' || qb.dimension === 'percent') continue;
    // Shared policy (also used by the factual pathway): never compute across incompatible or
    // ambiguous quantities, and use converted canonical values.
    const comparability = comparableChangeAt(aIndex, bIndex);
    if (!comparability) continue;
    const startValue = comparability.startValue!;
    const endValue = comparability.endValue!;
    if (!(startValue > 0)) continue;
    const diff = endValue - startValue;
    const rel = (diff / startValue) * 100;
    const unit = comparability.unitLabel ?? '';
    const inputs = [
      {
        quantityId: qa.id,
        text: qa.text,
        value: startValue,
        provenance: 'SUBMITTED_TEXT' as const,
      },
      { quantityId: qb.id, text: qb.text, value: endValue, provenance: 'SUBMITTED_TEXT' as const },
    ];
    const assumptions = ['Both figures describe the same quantity and scope.'];
    if (qa.precisionUnstated || qb.precisionUnstated) {
      assumptions.push(
        'At least one figure is a round count whose precision the text does not state.',
      );
    }
    if (comparability.reason === 'SHARED_UNIT_ON_END_FIGURE') {
      assumptions.push('The unit written on the end figure is read as applying to both figures.');
    }
    if (comparability.reason === 'CONVERTED_UNITS') {
      assumptions.push('The figures were converted to a common unit before comparison.');
    }
    if (comparability.direction === 'INDETERMINATE') {
      assumptions.push('The figures are approximate or ranges; the direction is not established.');
    }
    computations.push(
      {
        id: `nc-${stableHash(['abs', aIndex, bIndex], 12)}`,
        method: 'ABSOLUTE_DIFFERENCE',
        inputs,
        result: round(diff, 6),
        unit: unit || 'units',
        displayResult: display(diff, unit),
        rounding: 'Computed exactly from the stated values (canonical units).',
        assumptions,
        explanation: `${qb.text} minus ${qa.text} is ${display(diff, unit)}.`,
      },
      {
        id: `nc-${stableHash(['relg', aIndex, bIndex], 12)}`,
        method: 'RELATIVE_CHANGE',
        inputs,
        result: round(rel, 6),
        unit: 'percent',
        displayResult: display(rel, 'percent'),
        rounding: 'Shown to at most two decimal places.',
        assumptions,
        explanation: `From ${qa.text} to ${qb.text} is a relative change of ${display(rel, 'percent')}.`,
      },
    );
  }

  // 3. Internal consistency (the existing deterministic pathway; factual, not framing).
  const integrity = checkStatementNumericalIntegrity(text);
  const d = integrity.directionalAssertion;
  // The factual pathway now applies the same shared compatibility policy, so an inconsistency is
  // only reported for figures that measure the same kind of quantity.
  if (d && d.startQuantity && d.endQuantity && !d.isConsistent && !d.incompatibleUnits) {
    computations.push({
      id: `nc-${stableHash(['ic', d.startQuantity.rawValue, d.endQuantity.rawValue], 12)}`,
      method: 'INTERNAL_CONSISTENCY',
      inputs: [
        {
          quantityId: 'statement-start',
          text: d.startQuantity.rawValue.slice(0, 200),
          value: d.startQuantity.canonicalValue,
          provenance: 'SUBMITTED_TEXT',
        },
        {
          quantityId: 'statement-end',
          text: d.endQuantity.rawValue.slice(0, 200),
          value: d.endQuantity.canonicalValue,
          provenance: 'SUBMITTED_TEXT',
        },
      ],
      result: d.absoluteDifference ?? d.endQuantity.canonicalValue - d.startQuantity.canonicalValue,
      unit: d.startQuantity.unit ?? 'units',
      displayResult: String(d.absoluteDifference ?? ''),
      rounding: 'Exact difference of the stated values after scale normalization.',
      assumptions: ['Both figures describe the same quantity.'],
      explanation: (
        d.inconsistencyExplanation ?? 'The stated direction does not match the stated figures.'
      ).slice(0, 600),
    });
  }

  // 4. Questions from deterministic patterns. None of these is a finding.
  const relativeOnly = new RegExp(
    String.raw`\b${CHANGE_VERB}\s+(?:by\s+)?${NUM}${PERCENT}(?!\s*-?\s*points?)|\b(doubled|tripled|halved|quadrupled)\b`,
    'gi',
  );
  const hasBase = /\bfrom\s+[$€£¥]?\d/i.test(text);
  if (!hasBase) {
    while ((m = relativeOnly.exec(text)) !== null) {
      items.push({
        category: 'ABSOLUTE_VS_RELATIVE',
        status: 'UNRESOLVED_QUESTION',
        basis: 'TEXT_PATTERN',
        span: { start: m.index, end: m.index + m[0].length, text: m[0] },
        explanation: `The statement reports a relative change ("${m[0].trim()}") without the starting value or the absolute change.`,
        computationIds: [],
        uncertainty: [
          {
            code: 'QUESTION_ONLY',
            message:
              'A relative change without its base can be accurate and still hard to interpret. This is a question for the reader, not a finding that context was omitted.',
          },
        ],
      });
      break;
    }
  }

  const currencyQs = quantities.filter((q) => q.dimension.startsWith('currency:'));
  const years = new Set(
    [...text.matchAll(/\b(19\d\d|20\d\d)\b/g)].map((x) => x[1]).filter((y): y is string => !!y),
  );
  if (
    currencyQs.length >= 2 &&
    years.size >= 2 &&
    !/\b(inflation[- ]adjusted|adjusted for inflation|in real terms|constant (?:dollars|prices|euros|pounds)|real (?:terms|value|wages|income|spending))\b/i.test(
      text,
    )
  ) {
    const q = currencyQs[0]!;
    items.push({
      category: 'NOMINAL_VS_REAL',
      status: 'UNRESOLVED_QUESTION',
      basis: 'TEXT_PATTERN',
      span: { start: q.start, end: q.end, text: q.text },
      explanation:
        'The statement compares money amounts across different years and does not say whether they are adjusted for inflation.',
      computationIds: [],
      uncertainty: [
        {
          code: 'QUESTION_ONLY',
          message:
            'Whether the figures are nominal or inflation-adjusted is not stated. This is not a finding.',
        },
      ],
    });
  }

  const causal =
    /\b(caused|causes|led to|leads to|resulted in|results in|because of|due to|drove|drives|is responsible for|was responsible for)\b/i.exec(
      text,
    );
  const trend = new RegExp(CHANGE_VERB, 'i').test(text) || quantities.length > 0;
  if (causal && trend) {
    items.push({
      category: 'CORRELATION_AS_CAUSATION',
      status: 'UNRESOLVED_QUESTION',
      basis: 'TEXT_PATTERN',
      span: { start: causal.index, end: causal.index + causal[0].length, text: causal[0] },
      explanation: `The statement asserts a cause ("${causal[0]}"). The investigation checks stated facts; it does not establish causation, and evidence of an association would not establish it either.`,
      computationIds: [],
      uncertainty: [
        {
          code: 'CAUSATION_NOT_EVALUATED',
          message:
            'Causal inference is not evaluated. This is a question, not a finding that the statement is misleading.',
        },
      ],
    });
  }

  return { quantities, computations: computations.slice(0, 30), items };
}
