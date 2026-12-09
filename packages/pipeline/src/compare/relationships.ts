import {
  assessChangeComparability,
  assessNumericCompatibility,
  extractStatedQuantities,
  findStatedChanges,
  type CrossDocRelationType,
  type EpistemicClass,
  type NumericalComparison,
  type ScopeComparison,
  type ScopeDimension,
  type UncertaintyNote,
} from '@ghostwriter/core';
import {
  compareScopes,
  containment,
  hasQualifierWording,
  jaccard,
  oneSidedDimensions,
  unstatedDimensions,
  type ClaimFeatures,
} from './features';

/**
 * Deterministic cross-document relationship classification for one candidate pair.
 *
 * Order: modality and attribution, then stated scope differences, then numbers (through the
 * shared numerical compatibility policy), then wording. A contradiction requires both claims to
 * be factual and unattributed, a shared subject (entity, metric or near-identical wording), no
 * stated scope difference, and no period, place, population or definition stated by only one
 * side. Two numbers that differ are never enough on their own, and similar wording is never
 * enough for agreement. Anything that needs interpretation is UNRESOLVED.
 */

export interface RelatableClaim {
  id: string;
  /** The wording the features were read from (original document wording when located). */
  text: string;
  features: ClaimFeatures;
  lowConfidenceOcr: boolean;
  /** Optional level-change claim wordings from the same document for baseline context. */
  documentChanges?: string[] | undefined;
}

export interface PairClassification {
  type: CrossDocRelationType;
  derivation:
    | 'DETERMINISTIC_NUMERICAL'
    | 'DETERMINISTIC_SCOPE'
    | 'DETERMINISTIC_LEXICAL'
    | 'DETERMINISTIC_MODALITY'
    | 'NOT_ADJUDICATED';
  epistemic: EpistemicClass;
  explanation: string;
  uncertainty: UncertaintyNote[];
  scopeComparison: ScopeComparison;
  numerical?: NumericalComparison;
  /** True when only semantic interpretation could resolve the pair. */
  needsAdjudication: boolean;
  /** For QUALIFICATION and ADDITIONAL_CONTEXT: which claim adds the qualification or context. */
  addedBy?: 'A' | 'B';
}

const CONTEXT_DIMS: ScopeDimension[] = ['TIME_PERIOD', 'GEOGRAPHY', 'POPULATION'];
const ONE_SIDED_BLOCKING: ScopeDimension[] = [
  'TIME_PERIOD',
  'GEOGRAPHY',
  'POPULATION',
  'DEFINITION',
];
const DIM_LABEL: Record<ScopeDimension, string> = {
  ENTITY: 'subject',
  PREDICATE: 'direction',
  METRIC: 'metric',
  UNIT: 'unit',
  POPULATION: 'population',
  GEOGRAPHY: 'place',
  TIME_PERIOD: 'period',
  DEFINITION: 'definition or measurement method',
  CONDITIONS: 'conditions',
  MODALITY: 'modality',
  ATTRIBUTION: 'attribution',
};

const fmt = (n: number) =>
  Math.abs(n) >= 100 ? String(Math.round(n)) : String(Math.round(n * 100) / 100);

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

interface RelativeStatement {
  direction: 'UP' | 'DOWN';
  value: number;
  decimals: number;
  points: boolean;
  text: string;
}

const REL_UP = 'rose|rise|risen|increased|increase|grew|grown|climbed|jumped|surged|up|gained';
const REL_DOWN =
  'fell|fall|fallen|decreased|decrease|declined|decline|dropped|drop|down|shrank|cut|slipped|dipped';

/** "fell by 20%", "down 2 percentage points", "a 20% relative reduction", "a 2-percentage-point reduction". */
export function relativeStatement(text: string): RelativeStatement | null {
  const unit = String.raw`[\s-]*(%|[\s-]?percent(?:age[\s-]+points?)?\b|[\s-]?per[\s-]?cent\b|[\s-]?points?\b)`;
  const verbFirst = new RegExp(
    String.raw`\b(${REL_UP}|${REL_DOWN})\s+(?:by\s+)?(?:about\s+|around\s+|nearly\s+)?(\d+(?:\.(\d+))?)${unit}`,
    'i',
  );
  const nounAfter = new RegExp(
    String.raw`\b(?:an?\s+)?(\d+(?:\.(\d+))?)${unit}[\s-]+(?:(?:relative|absolute)\s+)?(increase|rise|growth|gain|jump|decrease|decline|drop|fall|reduction|cut)\b`,
    'i',
  );
  let m = verbFirst.exec(text);
  if (m) {
    const up = new RegExp(`^(${REL_UP})$`, 'i').test(m[1]!);
    return {
      direction: up ? 'UP' : 'DOWN',
      value: Number(m[2]),
      decimals: m[3]?.length ?? 0,
      points: /point/i.test(m[4]!),
      text: m[0],
    };
  }
  m = nounAfter.exec(text);
  if (m) {
    const up = /^(increase|rise|growth|gain|jump)$/i.test(m[4]!);
    return {
      direction: up ? 'UP' : 'DOWN',
      value: Number(m[1]),
      decimals: m[2]?.length ?? 0,
      points: /point/i.test(m[3]!),
      text: m[0],
    };
  }
  return null;
}

interface StatedLevelChange {
  startValue: number;
  endValue: number;
  unit: string;
  direction: 'UP' | 'DOWN' | 'SAME';
  text: string;
  startYear?: number;
}

function levelChange(text: string): StatedLevelChange | null {
  for (const change of findStatedChanges(text)) {
    const c = assessChangeComparability(change);
    if (!c.comparable || c.direction === 'INDETERMINATE') continue;
    if (c.startValue === undefined || c.endValue === undefined) continue;
    const startYear = change.from.quantity.year;
    return {
      startValue: c.startValue,
      endValue: c.endValue,
      unit: c.unitLabel ?? '',
      direction: c.direction === 'INCREASE' ? 'UP' : c.direction === 'DECREASE' ? 'DOWN' : 'SAME',
      text: text.slice(change.from.start, change.to.end),
      ...(startYear !== undefined ? { startYear } : {}),
    };
  }
  return null;
}

function contextStatus(
  scope: ScopeComparison,
  compatible: boolean,
): { status: NumericalComparison['status']; unstated: ScopeDimension[] } {
  const unstated = CONTEXT_DIMS.filter((d) => scope[d] !== 'MATCH');
  if (compatible) {
    return {
      status: unstated.length === 0 ? 'ESTABLISHED_COMPATIBLE' : 'CONDITIONALLY_COMPATIBLE',
      unstated,
    };
  }
  return {
    status: unstated.length === 0 ? 'INCONSISTENT' : 'CONDITIONALLY_INCONSISTENT',
    unstated,
  };
}

/**
 * Numerical comparison through the shared policy: a level change against a relative change,
 * two level changes, or stated figures (`assessNumericCompatibility`). Returns null when the
 * claims state no comparable figures.
 */
export function compareNumbers(
  a: RelatableClaim,
  b: RelatableClaim,
  scope: ScopeComparison,
): NumericalComparison | null {
  // Rates are compared only over the same denominator ("per 100,000" against "per 1,000" are
  // different quantities, and the denominator is not itself a compared figure).
  const basis = (t: string) => /\bper\s+(\d[\d,]*(?:\.\d+)?)\b/i.exec(t)?.[1]?.replace(/,/g, '');
  const ba = basis(a.text);
  const bb = basis(b.text);
  if ((ba || bb) && ba !== bb) {
    return {
      status: 'INDETERMINATE',
      method: 'POINT_COMPARISON',
      operands: [
        {
          claimId: a.id,
          text: a.text.slice(0, 200),
          value: Number(ba ?? 0),
          unit: 'rate denominator',
        },
      ],
      formula: 'not computed',
      result: 'Different or unstated rate denominators.',
      assumptions: [],
      reason:
        ba && bb
          ? `The rates use different denominators (per ${ba} and per ${bb}); they are different quantities.`
          : 'Only one claim states a rate denominator.',
    };
  }
  const ca = levelChange(a.text);
  const cb = levelChange(b.text);
  const ra = ca ? null : relativeStatement(a.text);
  const rb = cb ? null : relativeStatement(b.text);

  const assumptionsFor = (unstated: ScopeDimension[]) => {
    const out = ['Both figures describe the same metric and measurement method.'];
    if (unstated.length > 0) {
      out.push(
        `Neither document establishes a shared ${unstated.map((d) => DIM_LABEL[d]).join(', ')}; the result assumes it.`,
      );
    }
    return out;
  };

  // A level change against a relative change ("from 10% to 8%" against "fell by 20%").
  const pairs: Array<[StatedLevelChange, RelativeStatement, RelatableClaim, RelatableClaim]> = [];
  if (ca && rb) pairs.push([ca, rb, a, b]);
  if (cb && ra) pairs.push([cb, ra, b, a]);
  for (const [lc, rel, levelClaim, relClaim] of pairs) {
    if (lc.startValue === 0) return null;
    const relative = ((lc.endValue - lc.startValue) / Math.abs(lc.startValue)) * 100;
    const points = lc.endValue - lc.startValue;
    const percentLevels = lc.unit === 'percent';
    const tol = rel.decimals > 0 ? 0.5 * Math.pow(10, -rel.decimals) : 0.5;
    const operands: NumericalComparison['operands'] = [
      {
        claimId: levelClaim.id,
        text: lc.text.slice(0, 200),
        value: lc.startValue,
        unit: lc.unit || 'units',
      },
      {
        claimId: levelClaim.id,
        text: lc.text.slice(0, 200),
        value: lc.endValue,
        unit: lc.unit || 'units',
      },
      {
        claimId: relClaim.id,
        text: rel.text.slice(0, 200),
        value: rel.value,
        unit: rel.points ? 'percentage points' : 'percent',
      },
    ];
    if (lc.direction !== 'SAME' && lc.direction !== rel.direction) {
      const { status, unstated } = contextStatus(scope, false);
      return {
        status,
        method: 'DIRECTION',
        operands,
        formula: 'sign(end − start) compared with the stated direction',
        result: `One document states a ${lc.direction === 'UP' ? 'rise' : 'fall'}; the other states a ${rel.direction === 'UP' ? 'rise' : 'fall'}.`,
        assumptions: assumptionsFor(unstated),
        reason: 'The stated directions are opposite.',
      };
    }
    if (rel.points) {
      if (!percentLevels) {
        return {
          status: 'INDETERMINATE',
          method: 'PERCENTAGE_POINT_CHANGE',
          operands,
          formula: 'end − start',
          result: 'Percentage points need two percentages.',
          assumptions: [],
          reason:
            'A change in percentage points cannot be compared with levels that are not percentages.',
        };
      }
      const ok = Math.abs(Math.abs(points) - rel.value) <= tol;
      const { status, unstated } = contextStatus(scope, ok);
      return {
        status,
        method: 'PERCENTAGE_POINT_CHANGE',
        operands,
        formula: 'end − start (percentage points)',
        result: `${fmt(points)} percentage points against ${fmt(rel.value)} stated`,
        assumptions: assumptionsFor(unstated),
        reason: ok
          ? 'The stated point change equals the difference of the stated levels.'
          : 'The stated point change differs from the difference of the stated levels.',
      };
    }
    const relOk = Math.abs(Math.abs(relative) - rel.value) <= tol;
    const ppOk = percentLevels && Math.abs(Math.abs(points) - rel.value) <= tol;
    if (!relOk && ppOk) {
      return {
        status: 'INDETERMINATE',
        method: 'RELATIVE_CHANGE',
        operands,
        formula: '(end − start) / start × 100',
        result: `relative change ${fmt(relative)}%; absolute change ${fmt(points)} percentage points; stated ${fmt(rel.value)}%`,
        assumptions: [],
        reason:
          'The stated percent equals the change in percentage points, not the relative change. Percent and percentage points are distinct, so the wording is ambiguous.',
      };
    }
    const { status, unstated } = contextStatus(scope, relOk);
    return {
      status,
      method: 'RELATIVE_CHANGE',
      operands,
      formula: '(end − start) / start × 100',
      result: `${fmt(relative)}% computed against ${fmt(rel.value)}% stated`,
      assumptions: [
        ...assumptionsFor(unstated),
        `The stated ${fmt(rel.value)}% is read at the precision it is written (±${tol}).`,
      ],
      reason: relOk
        ? 'The stated relative change equals the change between the stated levels.'
        : 'The stated relative change differs from the change between the stated levels.',
    };
  }

  // Two level changes.
  if (ca && cb) {
    if (ca.unit !== cb.unit) {
      return {
        status: 'INDETERMINATE',
        method: 'POINT_COMPARISON',
        operands: [
          {
            claimId: a.id,
            text: ca.text.slice(0, 200),
            value: ca.endValue,
            unit: ca.unit || 'units',
          },
          {
            claimId: b.id,
            text: cb.text.slice(0, 200),
            value: cb.endValue,
            unit: cb.unit || 'units',
          },
        ],
        formula: 'not computed',
        result: 'Different units or quantities.',
        assumptions: [],
        reason: 'The two changes are stated in different units or kinds of quantity.',
      };
    }
    const dirA = a.features.direction ?? (ca.direction !== 'SAME' ? ca.direction : null);
    const dirB = b.features.direction ?? (cb.direction !== 'SAME' ? cb.direction : null);
    const oppositeStatedDirection = dirA !== null && dirB !== null && dirA !== dirB;
    const same = ca.startValue === cb.startValue && ca.endValue === cb.endValue;
    const { status, unstated } = contextStatus(scope, same && !oppositeStatedDirection);
    const operands: NumericalComparison['operands'] = [
      {
        claimId: a.id,
        text: ca.text.slice(0, 200),
        value: ca.startValue,
        unit: ca.unit || 'units',
      },
      {
        claimId: a.id,
        text: ca.text.slice(0, 200),
        value: ca.endValue,
        unit: ca.unit || 'units',
      },
      {
        claimId: b.id,
        text: cb.text.slice(0, 200),
        value: cb.startValue,
        unit: cb.unit || 'units',
      },
      {
        claimId: b.id,
        text: cb.text.slice(0, 200),
        value: cb.endValue,
        unit: cb.unit || 'units',
      },
    ];
    if (oppositeStatedDirection) {
      const internalMismatch =
        (a.features.direction !== null &&
          ca.direction !== 'SAME' &&
          a.features.direction !== ca.direction) ||
        (b.features.direction !== null &&
          cb.direction !== 'SAME' &&
          b.features.direction !== cb.direction);
      return {
        status,
        method: 'DIRECTION',
        operands,
        formula: 'stated directional predicate and start/end values compared',
        result: `One document asserts a ${dirA === 'UP' ? 'rise' : 'fall'}; the other asserts a ${dirB === 'UP' ? 'rise' : 'fall'}.`,
        assumptions: assumptionsFor(unstated),
        reason: internalMismatch
          ? 'The documents assert opposite directions for the change, and at least one document states a direction verb that contradicts its own start and end figures.'
          : 'The documents assert opposite directions for the change.',
      };
    }
    return {
      status,
      method: ca.direction !== cb.direction ? 'DIRECTION' : 'POINT_COMPARISON',
      operands,
      formula: 'start and end values compared as stated',
      result: same ? 'Same start and end values.' : 'The start or end values differ.',
      assumptions: assumptionsFor(unstated),
      reason: same
        ? 'Both documents state the same change.'
        : 'The documents state different values for the change.',
    };
  }
  // Two relative/point-change statements (e.g., "20% reduction" vs "2 percentage point reduction").
  if (ra && rb) {
    const operands: NumericalComparison['operands'] = [
      {
        claimId: a.id,
        text: ra.text.slice(0, 200),
        value: ra.value,
        unit: ra.points ? 'percentage points' : 'percent',
      },
      {
        claimId: b.id,
        text: rb.text.slice(0, 200),
        value: rb.value,
        unit: rb.points ? 'percentage points' : 'percent',
      },
    ];
    if (ra.direction !== rb.direction) {
      const { status, unstated } = contextStatus(scope, false);
      return {
        status,
        method: 'DIRECTION',
        operands,
        formula: 'direction of stated changes compared',
        result: `One document asserts a ${ra.direction === 'UP' ? 'rise' : 'fall'}; the other asserts a ${rb.direction === 'UP' ? 'rise' : 'fall'}.`,
        assumptions: assumptionsFor(unstated),
        reason: 'The stated directions are opposite.',
      };
    }
    if (ra.points !== rb.points) {
      const relStmt = ra.points ? rb : ra;
      const ppStmt = ra.points ? ra : rb;
      const relTol = relStmt.decimals > 0 ? 0.5 * Math.pow(10, -relStmt.decimals) : 0.5;
      const ppTol = ppStmt.decimals > 0 ? 0.5 * Math.pow(10, -ppStmt.decimals) : 0.5;
      const candidateBases = [...(a.documentChanges ?? []), ...(b.documentChanges ?? [])]
        .map((t) => levelChange(t))
        .filter(
          (lc): lc is StatedLevelChange =>
            lc !== null && lc.unit === 'percent' && lc.startValue !== 0,
        );
      const matchingBase = candidateBases.find((lc) => {
        if (lc.direction !== 'SAME' && lc.direction !== relStmt.direction) return false;
        const rel = Math.abs(((lc.endValue - lc.startValue) / Math.abs(lc.startValue)) * 100);
        const pp = Math.abs(lc.endValue - lc.startValue);
        return Math.abs(rel - relStmt.value) <= relTol && Math.abs(pp - ppStmt.value) <= ppTol;
      });
      if (matchingBase) {
        const { status, unstated } = contextStatus(scope, true);
        return {
          status,
          method: 'RELATIVE_CHANGE',
          operands,
          formula: '(end − start) / start × 100 vs end − start (percentage points)',
          result: `${fmt(relStmt.value)}% relative change equals ${fmt(ppStmt.value)} percentage points from baseline ${fmt(matchingBase.startValue)}% to ${fmt(matchingBase.endValue)}%`,
          assumptions: assumptionsFor(unstated),
          reason:
            'Under the stated baseline and endpoint, the relative percentage change and percentage-point change are mathematically equivalent.',
        };
      }
      return {
        status: 'INDETERMINATE',
        method: 'RELATIVE_CHANGE',
        operands,
        formula: 'not computed',
        result: 'No shared baseline and endpoint.',
        assumptions: [],
        reason:
          'Relative percentage change and percentage-point change cannot be equated without a shared baseline and endpoint.',
      };
    }
  }
  if (ca || cb || ra || rb) {
    // A change on one side only against a static endpoint level: never compare as interchangeable.
    return null;
  }

  // Stated figures, through the shared claim-versus-evidence policy.
  const result = assessNumericCompatibility(a.text, b.text);
  if (result.verdict === 'NOT_COMPARED') return null;
  const finding = result.findings[0];
  const qa = extractStatedQuantities(a.text).find((q) => q.text === finding?.claim);
  const qb = extractStatedQuantities(b.text).find((q) => q.text === finding?.evidence);
  const operands: NumericalComparison['operands'] = [
    {
      claimId: a.id,
      text: (finding?.claim ?? '').slice(0, 200) || '—',
      value: qa?.value ?? 0,
      unit: qa ? (qa.noun ?? qa.dimension) : 'units',
    },
    ...(finding?.evidence
      ? [
          {
            claimId: b.id,
            text: finding.evidence.slice(0, 200),
            value: qb?.value ?? 0,
            unit: qb ? (qb.noun ?? qb.dimension) : 'units',
          },
        ]
      : []),
  ];
  if (result.verdict === 'INDETERMINATE') {
    return {
      status: 'INDETERMINATE',
      method: 'POINT_COMPARISON',
      operands,
      formula: 'stated intervals compared (shared numerical policy)',
      result: 'No conclusion.',
      assumptions: [],
      reason: result.reason.slice(0, 400),
    };
  }
  const ok = result.verdict === 'COMPATIBLE';
  const { status, unstated } = contextStatus(scope, ok);
  return {
    status,
    method: 'POINT_COMPARISON',
    operands,
    formula: 'stated intervals compared at their written precision (shared numerical policy)',
    result: ok
      ? 'The figures agree at their stated precision.'
      : 'The figures are disjoint at their stated precision.',
    assumptions: assumptionsFor(unstated),
    reason: result.reason.slice(0, 400),
  };
}

// ---------------------------------------------------------------------------
// Pair classification
// ---------------------------------------------------------------------------

const DEFINITIVE: ReadonlySet<CrossDocRelationType> = new Set([
  'EQUIVALENT',
  'COMPATIBLE',
  'DIRECT_CONTRADICTION',
  'NUMERICAL_INCONSISTENCY',
]);

function unresolved(
  scopeComparison: ScopeComparison,
  explanation: string,
  uncertainty: UncertaintyNote[],
  needsAdjudication: boolean,
  numerical?: NumericalComparison,
): PairClassification {
  return {
    type: 'UNRESOLVED',
    derivation: 'NOT_ADJUDICATED',
    epistemic: 'UNRESOLVED',
    explanation,
    uncertainty,
    scopeComparison,
    needsAdjudication,
    ...(numerical ? { numerical } : {}),
  };
}

export function classifyPair(a: RelatableClaim, b: RelatableClaim): PairClassification {
  const result = classifyPairInner(a, b);
  if ((a.lowConfidenceOcr || b.lowConfidenceOcr) && DEFINITIVE.has(result.type)) {
    return unresolved(
      result.scopeComparison,
      'At least one claim comes from text recognized with low OCR confidence that was not corrected; no definitive relationship is drawn.',
      [
        {
          code: 'INPUT_EXTRACTION_UNCERTAIN',
          message:
            'Recognized wording may differ from the document. Correct the text and run the comparison again.',
        },
        ...result.uncertainty,
      ].slice(0, 8),
      false,
      result.numerical,
    );
  }
  return result;
}

function classifyPairInner(a: RelatableClaim, b: RelatableClaim): PairClassification {
  const fa = a.features;
  const fb = b.features;
  const scope = compareScopes(fa.scope, fb.scope);
  const j = jaccard(fa.tokens, fb.tokens);

  // 1. Modality and attribution.
  const modalities = new Set([fa.modality, fb.modality]);
  if (modalities.size === 2 && modalities.has('FACTUAL') && modalities.has('CONDITIONAL')) {
    // A conditional restatement of a factual claim ("60%" against "60% if postal votes are
    // excluded") qualifies it rather than asserting something else.
    const [fact, cond] = fa.modality === 'FACTUAL' ? [fa, fb] : [fb, fa];
    if (containment(fact.tokens, cond.tokens) >= 0.8) {
      return {
        type: 'QUALIFICATION',
        derivation: 'DETERMINISTIC_MODALITY',
        epistemic: 'OBSERVED',
        explanation: `One claim states the assertion under a condition (${cond.scope.CONDITIONS ?? 'a stated condition'}); the other states it without that condition. Whether the condition is material is not assessed.`,
        uncertainty: [],
        scopeComparison: scope,
        needsAdjudication: false,
        addedBy: fa.modality === 'CONDITIONAL' ? 'A' : 'B',
      };
    }
  }
  if (fa.modality !== fb.modality || scope.ATTRIBUTION === 'DIFFERENT') {
    if (fa.modality === 'ATTRIBUTED' || fb.modality === 'ATTRIBUTED') {
      return {
        type: 'DIFFERENT_ATTRIBUTION',
        derivation: 'DETERMINISTIC_MODALITY',
        epistemic: 'OBSERVED',
        explanation:
          fa.modality === 'ATTRIBUTED' && fb.modality === 'ATTRIBUTED'
            ? `The documents attribute the statement to different speakers (${fa.attribution ?? 'unnamed'}; ${fb.attribution ?? 'unnamed'}).`
            : 'One document reports what someone said; the other asserts it directly. Reporting a claim is not endorsing it.',
        uncertainty: [
          {
            code: 'ATTRIBUTION_NOT_ENDORSEMENT',
            message:
              'An attributed statement is compared as a report of a claim, not as the publication’s own assertion.',
          },
        ],
        scopeComparison: scope,
        needsAdjudication: false,
      };
    }
    return {
      type: 'DIFFERENT_MODALITY',
      derivation: 'DETERMINISTIC_MODALITY',
      epistemic: 'OBSERVED',
      explanation: `The claims have different modality (${fa.modality.toLowerCase()} and ${fb.modality.toLowerCase()}). A prediction, opinion, hypothetical or conditional claim is not compared as an established fact.`,
      uncertainty: [],
      scopeComparison: scope,
      needsAdjudication: false,
    };
  }
  const factual = fa.modality === 'FACTUAL';

  // 2. Stated scope differences.
  const numerical = compareNumbers(a, b, scope);
  // A change stated in percent or points against stated levels carries different unit labels by
  // construction; the numerical comparison handles that.
  const changeComparison =
    numerical !== null &&
    (numerical.method === 'RELATIVE_CHANGE' ||
      numerical.method === 'PERCENTAGE_POINT_CHANGE' ||
      numerical.method === 'DIRECTION');
  const differing = (Object.keys(scope) as ScopeDimension[]).filter(
    (d) =>
      scope[d] === 'DIFFERENT' &&
      d !== 'PREDICATE' &&
      d !== 'MODALITY' &&
      d !== 'ATTRIBUTION' &&
      !(d === 'UNIT' && changeComparison),
  );
  if (differing.length > 0) {
    const type: CrossDocRelationType = differing.includes('TIME_PERIOD')
      ? 'TEMPORAL_DIFFERENCE'
      : differing.includes('DEFINITION')
        ? 'DEFINITION_DIFFERENCE'
        : 'SCOPE_DIFFERENCE';
    const scopedNumbers: NumericalComparison | undefined = numerical
      ? {
          ...numerical,
          status: 'INDETERMINATE',
          reason: `Not a contradiction: the claims state a different ${differing.map((d) => DIM_LABEL[d]).join(', ')}.`,
        }
      : undefined;
    return {
      type,
      derivation: 'DETERMINISTIC_SCOPE',
      epistemic: 'OBSERVED',
      explanation: `The claims state a different ${differing.map((d) => DIM_LABEL[d]).join(', ')} (${differing
        .map((d) => `${fa.scope[d]} / ${fb.scope[d]}`)
        .join('; ')
        .slice(0, 300)}). Differences in what is measured are not contradictions.`,
      uncertainty: [],
      scopeComparison: scope,
      needsAdjudication: false,
      ...(scopedNumbers ? { numerical: scopedNumbers } : {}),
    };
  }

  const oneSided = oneSidedDimensions(fa.scope, fb.scope, ONE_SIDED_BLOCKING);
  const unstated = unstatedDimensions(fa.scope, fb.scope, CONTEXT_DIMS);
  const anchored = scope.ENTITY === 'MATCH' || scope.METRIC === 'MATCH' || j >= 0.8;
  const scopeNotes: UncertaintyNote[] = [];
  if (oneSided.length > 0) {
    scopeNotes.push({
      code: 'SCOPE_ONE_SIDED',
      message: `Only one claim states a ${oneSided.map((d) => DIM_LABEL[d]).join(', ')}; whether both describe the same one is not established.`,
    });
  }
  if (unstated.length > 0) {
    scopeNotes.push({
      code: 'SCOPE_UNSTATED',
      message: `Neither claim states a ${unstated.map((d) => DIM_LABEL[d]).join(', ')}.`,
    });
  }

  // Explicit opposing change directions override same-figure compatibility when both state factual changes on compatible scope.
  if (fa.direction && fb.direction && fa.direction !== fb.direction && fa.negated === fb.negated) {
    if (factual && anchored && oneSided.length === 0) {
      return {
        type: 'DIRECT_CONTRADICTION',
        derivation: numerical ? 'DETERMINISTIC_NUMERICAL' : 'DETERMINISTIC_LEXICAL',
        epistemic: numerical ? 'COMPUTED' : 'OBSERVED',
        explanation:
          numerical?.method === 'DIRECTION'
            ? numerical.reason
            : `One document states an increase and the other a decrease of the same ${scope.METRIC === 'MATCH' ? 'metric' : 'subject'}.`,
        uncertainty: [
          ...scopeNotes,
          {
            code: 'NOT_EXTERNALLY_VERIFIED',
            message: 'Which document is correct is not established by the comparison.',
          },
        ],
        scopeComparison: scope,
        ...(numerical ? { numerical } : {}),
        needsAdjudication: false,
      };
    }
    return unresolved(
      scope,
      'The claims state opposite directions, but matching scope is not established.',
      scopeNotes,
      false,
      numerical ?? undefined,
    );
  }

  // 3. Numbers.
  if (numerical) {
    if (
      numerical.status === 'ESTABLISHED_COMPATIBLE' ||
      numerical.status === 'CONDITIONALLY_COMPATIBLE'
    ) {
      if (fa.negated !== fb.negated) {
        if (factual && anchored && oneSided.length === 0) {
          return {
            type: 'DIRECT_CONTRADICTION',
            derivation: 'DETERMINISTIC_LEXICAL',
            epistemic: 'OBSERVED',
            explanation: 'Both claims refer to the same figure, and one of them negates it.',
            uncertainty: [
              ...scopeNotes,
              {
                code: 'NOT_EXTERNALLY_VERIFIED',
                message: 'Which document is correct is not established by the comparison.',
              },
            ],
            scopeComparison: scope,
            numerical,
            needsAdjudication: false,
          };
        }
        return unresolved(
          scope,
          'One claim negates the stated figure, but matching factual scope is not established.',
          scopeNotes,
          false,
          numerical,
        );
      }
      if (oneSided.length > 0 || !anchored) {
        return unresolved(
          scope,
          'The figures agree arithmetically, but matching scope is not established.',
          scopeNotes,
          false,
          { ...numerical, status: 'INDETERMINATE' },
        );
      }
      // The same figure in nearly the same words is equivalent; the same quantity presented
      // differently (a relative change against levels, a rounded figure) is compatible.
      const equivalent =
        numerical.method === 'POINT_COMPARISON' &&
        numerical.status === 'ESTABLISHED_COMPATIBLE' &&
        j >= 0.9 &&
        fa.negated === fb.negated;
      return {
        type: equivalent ? 'EQUIVALENT' : 'COMPATIBLE',
        derivation: 'DETERMINISTIC_NUMERICAL',
        epistemic: 'COMPUTED',
        explanation:
          numerical.status === 'ESTABLISHED_COMPATIBLE'
            ? `The stated figures are numerically compatible: ${numerical.reason}`
            : `The stated figures are numerically compatible if both describe the same ${unstated.map((d) => DIM_LABEL[d]).join(', ')}: ${numerical.reason}`,
        uncertainty: scopeNotes,
        scopeComparison: scope,
        numerical,
        needsAdjudication: false,
      };
    }
    if (numerical.status === 'INCONSISTENT' || numerical.status === 'CONDITIONALLY_INCONSISTENT') {
      if (!factual) {
        return unresolved(
          scope,
          'The figures differ, but neither claim is a factual assertion; no factual contradiction is drawn.',
          [
            {
              code: 'NON_FACTUAL_MODALITY',
              message: `Both claims are ${fa.modality.toLowerCase()}.`,
            },
          ],
          false,
          { ...numerical, status: 'INDETERMINATE' },
        );
      }
      if (oneSided.length > 0 || !anchored) {
        return unresolved(
          scope,
          'The figures differ, but the claims are not established to describe the same thing.',
          scopeNotes.length > 0
            ? scopeNotes
            : [
                {
                  code: 'SUBJECT_NOT_ESTABLISHED',
                  message: 'No shared subject or metric is stated.',
                },
              ],
          false,
          { ...numerical, status: 'INDETERMINATE' },
        );
      }
      return {
        type: 'NUMERICAL_INCONSISTENCY',
        derivation: 'DETERMINISTIC_NUMERICAL',
        epistemic: 'COMPUTED',
        explanation:
          numerical.status === 'INCONSISTENT'
            ? `The stated figures are inconsistent: ${numerical.reason}`
            : `The stated figures are inconsistent if both describe the same ${unstated.map((d) => DIM_LABEL[d]).join(', ')}: ${numerical.reason}`,
        uncertainty: [
          ...scopeNotes,
          {
            code: 'NOT_EXTERNALLY_VERIFIED',
            message:
              'Which figure is correct is not established by the comparison. Verify externally.',
          },
        ],
        scopeComparison: scope,
        numerical,
        needsAdjudication: false,
      };
    }
    return unresolved(
      scope,
      `The figures could not be compared: ${numerical.reason}`,
      scopeNotes,
      true,
      numerical,
    );
  }

  // 4. Direction without figures.
  if (scope.PREDICATE === 'DIFFERENT') {
    if (factual && anchored && oneSided.length === 0 && fa.negated === fb.negated) {
      return {
        type: 'DIRECT_CONTRADICTION',
        derivation: 'DETERMINISTIC_LEXICAL',
        epistemic: 'OBSERVED',
        explanation: `One document states an increase and the other a decrease of the same ${scope.METRIC === 'MATCH' ? 'metric' : 'subject'}.`,
        uncertainty: [
          ...scopeNotes,
          {
            code: 'NOT_EXTERNALLY_VERIFIED',
            message: 'Which document is correct is not established by the comparison.',
          },
        ],
        scopeComparison: scope,
        needsAdjudication: false,
      };
    }
    return unresolved(
      scope,
      'The claims state opposite directions, but matching scope is not established.',
      scopeNotes,
      false,
    );
  }

  // 5. Wording.
  if (j >= 0.8) {
    if (fa.negated !== fb.negated) {
      if (factual && oneSided.length === 0) {
        return {
          type: 'DIRECT_CONTRADICTION',
          derivation: 'DETERMINISTIC_LEXICAL',
          epistemic: 'OBSERVED',
          explanation: 'The claims use the same wording, and one of them negates it.',
          uncertainty: [
            ...scopeNotes,
            {
              code: 'NOT_EXTERNALLY_VERIFIED',
              message: 'Which document is correct is not established by the comparison.',
            },
          ],
          scopeComparison: scope,
          needsAdjudication: false,
        };
      }
      return unresolved(
        scope,
        'One claim negates the other’s wording, but they are not both factual or their scope differs.',
        scopeNotes,
        false,
      );
    }
    if (oneSided.length > 0) {
      return unresolved(
        scope,
        'The wording matches, but only one claim states part of its scope.',
        scopeNotes,
        true,
      );
    }
    return {
      type: 'EQUIVALENT',
      derivation: 'DETERMINISTIC_LEXICAL',
      epistemic: 'OBSERVED',
      explanation: 'The claims make the same assertion in nearly the same words.',
      uncertainty: [
        ...scopeNotes,
        {
          code: 'AGREEMENT_NOT_VERIFICATION',
          message: 'Documents agreeing does not establish that the claim is true.',
        },
      ],
      scopeComparison: scope,
      needsAdjudication: false,
    };
  }
  const cAB = containment(fa.tokens, fb.tokens);
  const cBA = containment(fb.tokens, fa.tokens);
  if (fa.negated === fb.negated && (cAB >= 0.8 || cBA >= 0.8)) {
    const addedBy: 'A' | 'B' = cAB >= cBA ? 'B' : 'A';
    const larger = addedBy === 'B' ? b : a;
    const smaller = addedBy === 'B' ? fa : fb;
    const extra = [...larger.features.tokens].filter((t) => !smaller.tokens.has(t)).length;
    if (extra >= 2) {
      const qualified =
        hasQualifierWording(larger.text) && !hasQualifierWording(addedBy === 'B' ? a.text : b.text);
      return {
        type: qualified ? 'QUALIFICATION' : 'ADDITIONAL_CONTEXT',
        derivation: 'DETERMINISTIC_LEXICAL',
        epistemic: 'OBSERVED',
        explanation: qualified
          ? 'One claim repeats the other’s assertion and adds a qualification. Whether the qualification is material is not assessed.'
          : 'One claim repeats the other’s assertion and adds further detail.',
        uncertainty: scopeNotes,
        scopeComparison: scope,
        needsAdjudication: false,
        addedBy,
      };
    }
  }
  return unresolved(
    scope,
    'The claims concern related content, but their relationship needs semantic interpretation.',
    scopeNotes,
    true,
  );
}
