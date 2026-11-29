import { z } from 'zod';

/**
 * Normalized representation of an empirical or statistical quantity.
 */
export const NormalizedQuantitySchema = z.object({
  rawValue: z.string(),
  numericValue: z.number(),
  unit: z.string().optional(),
  scaleMultiplier: z.number().default(1),
  canonicalValue: z.number(),
  isApproximate: z.boolean().default(false),
  scope: z.string().optional(),
  timePeriod: z.string().optional(),
});

export type NormalizedQuantity = z.infer<typeof NormalizedQuantitySchema>;

/**
 * Directional assertion type.
 */
export const DirectionalTypeSchema = z.enum(['INCREASE', 'DECREASE', 'UNCHANGED', 'AMBIGUOUS']);
export type DirectionalType = z.infer<typeof DirectionalTypeSchema>;

/**
 * Result of evaluating directional consistency between numbers and text assertions.
 */
export const DirectionalAssertionSchema = z.object({
  hasDirectionalAssertion: z.boolean(),
  assertedDirection: DirectionalTypeSchema,
  actualDirection: DirectionalTypeSchema,
  startQuantity: NormalizedQuantitySchema.optional(),
  endQuantity: NormalizedQuantitySchema.optional(),
  absoluteDifference: z.number().optional(),
  percentageChange: z.number().optional(),
  isConsistent: z.boolean(),
  inconsistencyExplanation: z.string().optional(),
  isNegated: z.boolean().optional(),
  incompatibleUnits: z.boolean().optional(),
});

export type DirectionalAssertion = z.infer<typeof DirectionalAssertionSchema>;

/**
 * Result of evaluating ratio consistency between numbers and textual descriptions.
 */
export const RatioValidationResultSchema = z.object({
  numerator: z.number(),
  denominator: z.number(),
  computedRatio: z.number(),
  computedPercentage: z.number(),
  detectedFractionName: z.string().optional(),
  detectedFractionValue: z.number().optional(),
  isConsistent: z.boolean(),
  discrepancy: z.string().optional(),
  correctedNarrativeFraction: z.string().optional(),
});

export type RatioValidationResult = z.infer<typeof RatioValidationResultSchema>;

/**
 * Semantically verified ratio pair with explicit roles and units.
 */
export const SemanticRatioPairSchema = z.object({
  numerator: z.number(),
  denominator: z.number(),
  numeratorRole: z.string(),
  denominatorRole: z.string(),
  sourceText: z.string(),
  computedRatio: z.number(),
  computedPercentage: z.number(),
});

export type SemanticRatioPair = z.infer<typeof SemanticRatioPairSchema>;

/**
 * Overall numerical integrity evaluation of a claim or statement.
 */
export const NumericalIntegrityResultSchema = z.object({
  hasNumericalClaims: z.boolean(),
  isInternallyConsistent: z.boolean(),
  quantities: z.array(NormalizedQuantitySchema),
  directionalAssertion: DirectionalAssertionSchema.optional(),
  ratioValidations: z.array(RatioValidationResultSchema).default([]),
  findings: z.array(z.string()),
});

export type NumericalIntegrityResult = z.infer<typeof NumericalIntegrityResultSchema>;

// Explicit word scales
const WORD_SCALE_MULTIPLIERS: Record<string, number> = {
  trillion: 1e12,
  trillions: 1e12,
  billion: 1e9,
  billions: 1e9,
  million: 1e6,
  millions: 1e6,
  thousand: 1e3,
  thousands: 1e3,
  hundred: 100,
  hundreds: 100,
};

// Common fractional phrases and their approximate values
export const FRACTION_TERMS: Array<{ name: string; pattern: RegExp; value: number }> = [
  { name: 'one-tenth', pattern: /\b(one[- ]tenth|tenth\s+of|1\/10|10%)\b/i, value: 0.1 },
  { name: 'one-fifth', pattern: /\b(one[- ]fifth|fifth\s+of|1\/5|20%)\b/i, value: 0.2 },
  {
    name: 'one-fourth',
    pattern:
      /\b(one[- ]fourth|one[- ]quarter|three[- ]quarters?|(?:a\s+)?quarter\s+of|1\/4|25%)\b/i,
    value: 0.25,
  },
  {
    name: 'one-third',
    pattern: /\b(one[- ]third|two[- ]thirds?|(?:a\s+)?third\s+of|1\/3|33%)\b/i,
    value: 1 / 3,
  },
  { name: 'half', pattern: /\b(half|one[- ]half|1\/2|50%)\b/i, value: 0.5 },
  { name: 'two-thirds', pattern: /\b(two[- ]thirds|2\/3|66%|67%)\b/i, value: 2 / 3 },
  {
    name: 'three-fourths',
    pattern: /\b(three[- ]fourths|three[- ]quarters|3\/4|75%)\b/i,
    value: 0.75,
  },
];

export const INCREASE_REGEX =
  /\b(increased|increases|increasing|increase|grew|growing|growth|rose|rising|rise|climbed|surged)\b/i;
export const DECREASE_REGEX =
  /\b(decreased|decreases|decreasing|decrease|declined|declining|decline|dropped|dropping|drop|fell|falling|fall|shrank|shrinking)\b/i;
export const APPROX_REGEX =
  /\b(approximately|approx\.?|about|around|roughly|nearly|estimated|close to|~)\b/i;
export const NEGATION_REGEX =
  /\b(did not|does not|didn't|doesn't|not|never|no)\s+(?:significantly\s+|meaningfully\s+)?(decreased?|decreases|decreasing|increased?|increases|increasing|grew|grow|growing|rose|rising|rise|climbed|fell|falling|fall|dropped?|dropping|declined?|declining|decline|shrank|shrinking)\b/i;

/**
 * Extract numerical quantities with conservative scale and unit parsing.
 * Distinguishes meters (m) from millions, kelvin (K) from thousands, tonnes (t) from trillions.
 */
export function extractQuantities(text: string): NormalizedQuantity[] {
  const quantities: NormalizedQuantity[] = [];
  if (!text || text.trim().length === 0) return quantities;

  const numRegex =
    /(?:(approximately|approx\.?|about|around|roughly|nearly|estimated|close to|~)\s+)?([$€£¥])?\s*([-−–])?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s*(trillions?|billions?|millions?|thousands?|hundreds?|%|[BMK]\b|b\b|m\b|k\b))?(?:\s+([a-zA-Z]+(?:\s+[a-zA-Z]+)?))?/gi;

  let match: RegExpExecArray | null;
  while ((match = numRegex.exec(text)) !== null) {
    const fullMatch = match[0].trim();
    const approxPrefix = match[1];
    const currency = match[2];
    const negSign = match[3];
    const rawNumberStr = match[4]!.replace(/,/g, '');
    let num = parseFloat(rawNumberStr);
    if (isNaN(num)) continue;
    if (negSign) num = -num;

    const scaleStr = match[5]?.toLowerCase();
    const unitWord = match[6]?.trim().toLowerCase();

    let scaleMultiplier = 1;
    let unit: string | undefined;

    if (currency) {
      unit =
        currency === '$'
          ? 'USD'
          : currency === '€'
            ? 'EUR'
            : currency === '£'
              ? 'GBP'
              : currency === '¥'
                ? 'JPY'
                : currency;
      if (scaleStr) {
        if (scaleStr === 'b' || scaleStr.startsWith('billion')) scaleMultiplier = 1e9;
        else if (scaleStr === 'm' || scaleStr.startsWith('million')) scaleMultiplier = 1e6;
        else if (scaleStr === 'k' || scaleStr.startsWith('thousand')) scaleMultiplier = 1e3;
        else if (scaleStr.startsWith('trillion')) scaleMultiplier = 1e12;
      }
    } else if (scaleStr) {
      if (scaleStr === '%') {
        scaleMultiplier = 0.01;
        unit = 'percent';
      } else if (WORD_SCALE_MULTIPLIERS[scaleStr]) {
        scaleMultiplier = WORD_SCALE_MULTIPLIERS[scaleStr]!;
      } else if (scaleStr === 'b') {
        scaleMultiplier = 1e9;
      } else if (scaleStr === 'm') {
        const matchedPortion = match[0];
        const numPart = match[4]!;
        const numIndex = matchedPortion.indexOf(numPart);
        const afterNum = matchedPortion.slice(numIndex + numPart.length);
        if (/^\s+m\b/i.test(afterNum)) {
          // Whitespace before 'm' without currency -> metres!
          scaleMultiplier = 1;
          unit = 'meters';
        } else {
          // Attached e.g. 20m or 20M
          scaleMultiplier = 1e6;
        }
      } else if (scaleStr === 'k') {
        const matchedPortion = match[0];
        const numPart = match[4]!;
        const numIndex = matchedPortion.indexOf(numPart);
        const afterNum = matchedPortion.slice(numIndex + numPart.length);
        if (/^\s+k\b/i.test(afterNum)) {
          // Whitespace before 'K' without currency -> kelvin
          scaleMultiplier = 1;
          unit = 'kelvin';
        } else {
          scaleMultiplier = 1e3;
        }
      }
    }

    if (!unit && unitWord) {
      if (/^(meters?|metres?|m)\b/i.test(unitWord)) unit = 'meters';
      else if (/^(tonnes?|tons?|t)\b/i.test(unitWord)) unit = 'tonnes';
      else if (/^(kelvin|k)\b/i.test(unitWord)) unit = 'kelvin';
      else if (/^(people|persons|passengers|crew|individuals)\b/i.test(unitWord)) unit = 'people';
      else if (/^(beds?)\b/i.test(unitWord)) unit = 'beds';
      else if (/^(employees?|staff|workers?)\b/i.test(unitWord)) unit = 'employees';
      else if (/^(patients?)\b/i.test(unitWord)) unit = 'patients';
      else unit = unitWord;
    }

    const isApproximate = Boolean(approxPrefix) || APPROX_REGEX.test(fullMatch);

    // Try to detect year context (e.g. "in 2011" or "in 2023")
    const matchIndex = match.index;
    const surrounding = text.slice(
      Math.max(0, matchIndex - 30),
      Math.min(text.length, matchIndex + fullMatch.length + 30),
    );
    const yearMatch =
      surrounding.match(/\b(in|during|of|by)\s+(19\d\d|20\d\d)\b/i) ||
      surrounding.match(/\b(19\d\d|20\d\d)\b/);
    const timePeriod = yearMatch ? yearMatch[2] || yearMatch[1] : undefined;

    // Filter out historical years and era dates (e.g. 1177 BCE, 2011, 2023)
    if (
      (num >= 1000 && num <= 2100 && scaleMultiplier === 1 && !currency) ||
      /\b(bce|bc|ce|ad)\b/i.test(surrounding) ||
      (unitWord && /\b(bce|bc|ce|ad)\b/i.test(unitWord))
    ) {
      if (
        /\b(in|during|year|since|until|by|bce|bc|ce|ad)\b/i.test(surrounding) ||
        (unitWord && /\b(bce|bc|ce|ad)\b/i.test(unitWord))
      ) {
        continue;
      }
    }

    quantities.push({
      rawValue: fullMatch,
      numericValue: num,
      scaleMultiplier,
      canonicalValue: num * scaleMultiplier,
      unit,
      isApproximate,
      timePeriod,
    });
  }

  return quantities;
}

/**
 * Analyzes directional assertions (e.g. "$X decreased from $A to $B" or "$X increased from $A to $B").
 * Handles negations ("did not decrease"), unit compatibility, approximation uncertainty, and negative numbers.
 */
export function analyzeDirectionalAssertion(text: string): DirectionalAssertion | null {
  if (!text || text.trim().length === 0) return null;

  const hasIncrease = INCREASE_REGEX.test(text);
  const hasDecrease = DECREASE_REGEX.test(text);

  if (!hasIncrease && !hasDecrease) {
    return null;
  }

  const isNegated = NEGATION_REGEX.test(text);

  const rawAssertedDirection: DirectionalType =
    hasDecrease && !hasIncrease
      ? 'DECREASE'
      : hasIncrease && !hasDecrease
        ? 'INCREASE'
        : 'AMBIGUOUS';

  if (rawAssertedDirection === 'AMBIGUOUS') {
    return {
      hasDirectionalAssertion: true,
      assertedDirection: 'AMBIGUOUS',
      actualDirection: 'AMBIGUOUS',
      isConsistent: true,
      inconsistencyExplanation: 'Statement contains conflicting directional verbs.',
    };
  }

  // Look for patterns like "from [quantity] to [quantity]"
  const fromToRegex =
    /\bfrom\s+(?:(approximately|approx\.?|about|around|roughly|nearly|estimated|close to|~)\s+)?([$€£¥])?\s*([-−–])?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(trillions?|billions?|millions?|thousands?|hundreds?|%|[BMK]\b|b\b|m\b|k\b)?(?:\s+([a-zA-Z]+))?(?:\s+(?:in|during|of|by)?\s+\d{4})?\s+to\s+(?:(approximately|approx\.?|about|around|roughly|nearly|estimated|close to|~)\s+)?([$€£¥])?\s*([-−–])?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(trillions?|billions?|millions?|thousands?|hundreds?|%|[BMK]\b|b\b|m\b|k\b)?(?:\s+([a-zA-Z]+))?/i;

  const match = text.match(fromToRegex);
  if (!match) {
    return null;
  }

  const approx1 = Boolean(match[1]) || APPROX_REGEX.test(match[0]);
  const curr1 = match[2];
  const sign1 = match[3] ? -1 : 1;
  const rawNum1 = match[4]!.replace(/,/g, '');
  let scaleStr1 = match[5]?.toLowerCase();
  let unit1 = match[6]?.trim().toLowerCase();

  const approx2 = Boolean(match[7]) || APPROX_REGEX.test(match[0]);
  const curr2 = match[8];
  const sign2 = match[9] ? -1 : 1;
  const rawNum2 = match[10]!.replace(/,/g, '');
  let scaleStr2 = match[11]?.toLowerCase() || (curr1 && !match[11] ? scaleStr1 : undefined);
  let unit2 = match[12]?.trim().toLowerCase() || unit1;

  // Single-letter scale safety: lowercase 'm' or 'k' preceded by whitespace without currency is unit, not multiplier!
  if (!curr1 && scaleStr1 === 'm') {
    scaleStr1 = undefined;
    if (!unit1) unit1 = 'meters';
  }
  if (!curr1 && scaleStr1 === 'k') {
    scaleStr1 = undefined;
    if (!unit1) unit1 = 'kelvin';
  }
  if (!curr2 && scaleStr2 === 'm') {
    scaleStr2 = undefined;
    if (!unit2) unit2 = 'meters';
  }
  if (!curr2 && scaleStr2 === 'k') {
    scaleStr2 = undefined;
    if (!unit2) unit2 = 'kelvin';
  }

  const baseNum1 = parseFloat(rawNum1) * sign1;
  const baseNum2 = parseFloat(rawNum2) * sign2;
  if (isNaN(baseNum1) || isNaN(baseNum2)) return null;

  // Calendar year check: ONLY if neither is approximate, neither has comma, and both are 4-digit years with no units
  if (
    !approx1 &&
    !approx2 &&
    !match[4]!.includes(',') &&
    !match[10]!.includes(',') &&
    !curr1 &&
    !curr2 &&
    !scaleStr1 &&
    !scaleStr2 &&
    !unit1 &&
    !unit2
  ) {
    if (baseNum1 >= 1000 && baseNum1 <= 2100 && baseNum2 >= 1000 && baseNum2 <= 2100) {
      // Date range like "from 2011 to 2023", not a quantity transition!
      return null;
    }
  }

  // Currency compatibility check:
  if (curr1 && curr2 && curr1 !== curr2) {
    return {
      hasDirectionalAssertion: true,
      assertedDirection: rawAssertedDirection,
      actualDirection: 'AMBIGUOUS',
      isConsistent: true,
      incompatibleUnits: true,
      inconsistencyExplanation: `Cannot compare across incompatible currencies (${curr1} vs ${curr2}).`,
    };
  }

  // Unit compatibility check:
  if (unit1 && unit2 && unit1 !== unit2) {
    const isBothDistance =
      /^(meters?|metres?|m)$/.test(unit1) && /^(meters?|metres?|m)$/.test(unit2);
    if (!isBothDistance) {
      return {
        hasDirectionalAssertion: true,
        assertedDirection: rawAssertedDirection,
        actualDirection: 'AMBIGUOUS',
        isConsistent: true,
        incompatibleUnits: true,
        inconsistencyExplanation: `Cannot compare across incompatible units (${unit1} vs ${unit2}).`,
      };
    }
  }

  const resolveScale = (scale?: string, curr?: string, unit?: string) => {
    if (!scale) return 1;
    if (scale === '%') return 0.01;
    if (WORD_SCALE_MULTIPLIERS[scale]) return WORD_SCALE_MULTIPLIERS[scale]!;
    if (scale === 'b') return 1e9;
    if (scale === 'm') {
      if (!curr && (unit === 'meters' || unit === 'm' || unit === 'metres')) return 1;
      return 1e6;
    }
    if (scale === 'k') {
      if (!curr && (unit === 'kelvin' || unit === 'k')) return 1;
      return 1e3;
    }
    return 1;
  };

  const scale1 = resolveScale(scaleStr1, curr1, unit1);
  const scale2 = resolveScale(scaleStr2, curr2, unit2);

  const num1 = baseNum1 * scale1;
  const num2 = baseNum2 * scale2;

  const diff = num2 - num1;

  // Approximate tolerance check:
  const isBothApprox = approx1 && approx2;
  const isSmallDiff = num1 !== 0 && Math.abs(diff / num1) <= 0.02;

  let actualDirection: DirectionalType;
  if (isBothApprox && isSmallDiff) {
    actualDirection = 'AMBIGUOUS';
  } else {
    actualDirection = diff > 0 ? 'INCREASE' : diff < 0 ? 'DECREASE' : 'UNCHANGED';
  }

  let isConsistent: boolean;
  let explanation: string | undefined;

  if (isNegated) {
    if (rawAssertedDirection === 'DECREASE') {
      isConsistent =
        actualDirection === 'INCREASE' ||
        actualDirection === 'UNCHANGED' ||
        actualDirection === 'AMBIGUOUS';
      if (!isConsistent) {
        explanation = `Asserted non-decrease contradicts calculated DECREASE: Statement asserts quantity did not decrease, but values fell from ${formatNumber(num1)} to ${formatNumber(num2)}.`;
      }
    } else if (rawAssertedDirection === 'INCREASE') {
      isConsistent =
        actualDirection === 'DECREASE' ||
        actualDirection === 'UNCHANGED' ||
        actualDirection === 'AMBIGUOUS';
      if (!isConsistent) {
        explanation = `Asserted non-increase contradicts calculated INCREASE: Statement asserts quantity did not increase, but values rose from ${formatNumber(num1)} to ${formatNumber(num2)}.`;
      }
    } else {
      isConsistent = true;
    }
  } else {
    if (actualDirection === 'AMBIGUOUS') {
      isConsistent = true;
    } else {
      isConsistent = rawAssertedDirection === actualDirection;
      if (!isConsistent) {
        const pctChange = num1 !== 0 ? (diff / Math.abs(num1)) * 100 : undefined;
        explanation = `Asserted ${rawAssertedDirection} contradicts calculated ${actualDirection}: Statement asserts a ${rawAssertedDirection.toLowerCase()}, but numbers change from ${formatNumber(num1)} to ${formatNumber(num2)}, representing an actual ${actualDirection.toLowerCase()} of ${formatNumber(Math.abs(diff))}${pctChange !== undefined ? ` (${pctChange > 0 ? '+' : ''}${pctChange.toFixed(2)}%)` : ''}.`;
      }
    }
  }

  const pctChange = num1 !== 0 ? (diff / Math.abs(num1)) * 100 : undefined;

  return {
    hasDirectionalAssertion: true,
    assertedDirection: rawAssertedDirection,
    actualDirection,
    isNegated,
    startQuantity: {
      rawValue: match[4]! + (scaleStr1 ? ' ' + scaleStr1 : '') + (unit1 ? ' ' + unit1 : ''),
      numericValue: baseNum1,
      scaleMultiplier: scale1,
      canonicalValue: num1,
      unit: unit1 || (curr1 ? (curr1 === '$' ? 'USD' : curr1) : undefined),
      isApproximate: approx1,
    },
    endQuantity: {
      rawValue: match[10]! + (scaleStr2 ? ' ' + scaleStr2 : '') + (unit2 ? ' ' + unit2 : ''),
      numericValue: baseNum2,
      scaleMultiplier: scale2,
      canonicalValue: num2,
      unit: unit2 || (curr2 ? (curr2 === '$' ? 'USD' : curr2) : undefined),
      isApproximate: approx2,
    },
    absoluteDifference: diff,
    percentageChange: pctChange,
    isConsistent,
    inconsistencyExplanation: explanation,
  };
}

/**
 * Validates whether a textual narrative fraction (e.g. "one-third", "half") is consistent with
 * the actual ratio derived from verified evidence figures (e.g. 1,178 / 2,224 = ~52.6%).
 */
export function validateRatioAgainstNarrative(
  numerator: number,
  denominator: number,
  narrativeText: string,
): RatioValidationResult {
  if (denominator <= 0) {
    return {
      numerator,
      denominator,
      computedRatio: 0,
      computedPercentage: 0,
      isConsistent: false,
      discrepancy: `Cannot compute ratio with non-positive or zero denominator (${denominator}).`,
    };
  }

  const computedRatio = numerator / denominator;
  const computedPercentage = computedRatio * 100;

  // Find if narrative asserts a specific fraction term
  let detectedFraction: { name: string; value: number } | undefined;
  for (const term of FRACTION_TERMS) {
    if (term.pattern.test(narrativeText)) {
      detectedFraction = { name: term.name, value: term.value };
      break;
    }
  }

  if (!detectedFraction) {
    return {
      numerator,
      denominator,
      computedRatio,
      computedPercentage,
      isConsistent: true,
    };
  }

  // Allow a +/- 8% margin of tolerance for approximate natural language
  const delta = Math.abs(computedRatio - detectedFraction.value);
  const isConsistent = delta <= 0.08;

  let discrepancy: string | undefined;
  let correctedNarrativeFraction: string | undefined;

  if (!isConsistent) {
    const fractionPct = (detectedFraction.value * 100).toFixed(1);
    const actualPct = computedPercentage.toFixed(1);
    discrepancy = `Narrative asserts "${detectedFraction.name}" (~${fractionPct}%), but evidence ratio ${numerator.toLocaleString()} / ${denominator.toLocaleString()} is actually ${actualPct}%.`;

    // Suggest closest natural language fraction
    if (computedRatio >= 0.45 && computedRatio <= 0.55) {
      correctedNarrativeFraction = 'approximately half (~50%)';
    } else if (computedRatio >= 0.6 && computedRatio <= 0.7) {
      correctedNarrativeFraction = 'approximately two-thirds (~67%)';
    } else if (computedRatio >= 0.28 && computedRatio <= 0.38) {
      correctedNarrativeFraction = 'approximately one-third (~33%)';
    } else {
      correctedNarrativeFraction = `approximately ${actualPct}%`;
    }
  }

  return {
    numerator,
    denominator,
    computedRatio,
    computedPercentage,
    detectedFractionName: detectedFraction.name,
    detectedFractionValue: detectedFraction.value,
    isConsistent,
    discrepancy,
    correctedNarrativeFraction,
  };
}

/**
 * Extracts semantically valid part-to-whole ratio pairs from evidence texts.
 * Enforces:
 * - Explicit numerator and denominator roles (e.g. provision/capacity vs population aboard).
 * - Compatible entities and units (people/places vs persons aboard).
 * - Disambiguation between voyage occupancy vs theoretical vessel maximum capacity.
 * - Rejection of unrelated quantities (e.g. beds vs employees vs patients).
 */
export function extractSemanticRatioPairs(evidenceTexts: string[]): SemanticRatioPair[] {
  const pairs: SemanticRatioPair[] = [];

  for (const text of evidenceTexts) {
    if (!text || text.trim().length === 0) continue;

    // Pattern 1: Explicit capacity / places for population aboard:
    // e.g. "capacity of 1,178 people for the 2,224 persons aboard"
    // e.g. "capacity of 1,178 places for the 2,240 people aboard"
    const capacityRegex =
      /\b(?:capacity|places?|seats?|berths?|provision|accommodations?|space)\s+(?:of|for)?\s*([0-9,]+)\s*(?:people|persons|passengers|passengers and crew|places|seats|berths)?\s+(?:for|among|out of)\s+(?:the\s+)?([0-9,]+)\s*(?:people|persons|passengers|passengers and crew|individuals|souls|aboard|on board|onboard)/gi;

    let match: RegExpExecArray | null;
    while ((match = capacityRegex.exec(text)) !== null) {
      const num = parseFloat(match[1]!.replace(/,/g, ''));
      const den = parseFloat(match[2]!.replace(/,/g, ''));
      if (den > 0 && num > 0 && num <= den) {
        pairs.push({
          numerator: num,
          denominator: den,
          numeratorRole: 'available capacity / provision',
          denominatorRole: 'actual population aboard',
          sourceText: match[0],
          computedRatio: num / den,
          computedPercentage: (num / den) * 100,
        });
      }
    }

    // Pattern 2: Explicit part-to-whole prepositional binding:
    // e.g. "1,178 out of 2,240 passengers"
    // e.g. "1,178 of the 2,224 persons aboard"
    const partToWholeRegex =
      /\b([0-9,]+)\s+(?:out of|of the)\s+([0-9,]+)\s*(people|persons|passengers|crew|individuals|beds|seats|places)?(?:\s+(?:aboard|on board|onboard))?\b/gi;

    while ((match = partToWholeRegex.exec(text)) !== null) {
      const num = parseFloat(match[1]!.replace(/,/g, ''));
      const den = parseFloat(match[2]!.replace(/,/g, ''));
      const unit = match[3] || 'units';
      if (den > 0 && num > 0 && num <= den) {
        pairs.push({
          numerator: num,
          denominator: den,
          numeratorRole: `subset of ${unit}`,
          denominatorRole: `total ${unit}`,
          sourceText: match[0],
          computedRatio: num / den,
          computedPercentage: (num / den) * 100,
        });
      }
    }

    // Pattern 3: Sentence mentions lifeboat provision and people aboard in clauses:
    // If a sentence specifically mentions BOTH lifeboat/capacity AND passengers/people aboard,
    // ensure actual occupancy (people aboard) is bound rather than maximum vessel capacity.
    if (pairs.length === 0) {
      const hasLifeboatCapacity = /\b(?:lifeboats?|capacity|places?|space)\b/i.test(text);
      const hasPeopleAboard =
        /\b(?:aboard|on board|passengers and crew|persons aboard|people aboard)\b/i.test(text);

      if (hasLifeboatCapacity && hasPeopleAboard) {
        const quantities = extractQuantities(text);
        const maxCapMatch = text.match(
          /\b(?:maximum|certified|rated|ship)\s+(?:passenger\s+)?capacity\s+(?:of\s+)?([0-9,]+)/i,
        );
        const maxCapNum = maxCapMatch ? parseFloat(maxCapMatch[1]!.replace(/,/g, '')) : null;

        // Filter out maximum vessel capacity and require people/places units
        const eligibleQuantities = quantities.filter(
          (q) =>
            (maxCapNum === null || q.canonicalValue !== maxCapNum) &&
            q.canonicalValue >= 50 &&
            (q.unit === 'people' ||
              q.unit === 'persons' ||
              q.unit === 'passengers' ||
              q.unit === 'places' ||
              q.unit === 'seats' ||
              !q.unit),
        );

        const numbers = Array.from(new Set(eligibleQuantities.map((q) => q.canonicalValue))).sort(
          (a, b) => a - b,
        );

        if (numbers.length >= 2) {
          const num = numbers[0]!;
          const den = numbers[numbers.length - 1]!;
          if (num < den && den > 0 && num / den >= 0.08) {
            pairs.push({
              numerator: num,
              denominator: den,
              numeratorRole: 'lifeboat provision',
              denominatorRole: 'actual occupancy aboard',
              sourceText: text,
              computedRatio: num / den,
              computedPercentage: (num / den) * 100,
            });
          }
        }
      }
    }
  }

  return pairs;
}

export interface NarrativeRatioReconciliationResult {
  sanitizedNarrative: string;
  ratioFindings: string[];
  hasUnsupportedFraction: boolean;
  hasReconciledRatio: boolean;
  hasUnsupportedRange: boolean;
  detectedFractionName?: string;
  discrepancy?: string;
  reconciledRatioPair?: SemanticRatioPair;
}

/**
 * Reconciles textual narrative explanations with verified numerical evidence.
 * Conservatively verifies:
 * - Compatible entities and explicit roles before calculating any ratio.
 * - Rejects arbitrary pairing of unrelated quantities (e.g. beds vs employees vs patients).
 * - Avoids replacing maximum vessel capacity for actual occupancy.
 * - If no compatible pair exists in verified evidence, abstains from rewriting narrative.
 */
export function reconcileNarrativeRatios(
  narrativeText: string,
  evidenceTexts: string[],
): NarrativeRatioReconciliationResult {
  if (!narrativeText || narrativeText.trim().length === 0) {
    return {
      sanitizedNarrative: narrativeText,
      ratioFindings: [],
      hasUnsupportedFraction: false,
      hasReconciledRatio: false,
      hasUnsupportedRange: false,
    };
  }

  const validPairs = extractSemanticRatioPairs(evidenceTexts);
  let sanitizedNarrative = narrativeText;
  const ratioFindings: string[] = [];
  let hasUnsupportedFraction = false;
  let hasReconciledRatio = false;
  let hasUnsupportedRange = false;
  let detectedFractionName: string | undefined;
  let discrepancy: string | undefined;
  let reconciledRatioPair: SemanticRatioPair | undefined;

  // 1. Detect if narrative asserts a specific fraction term
  for (const term of FRACTION_TERMS) {
    if (term.pattern.test(sanitizedNarrative)) {
      detectedFractionName = term.name;
      break;
    }
  }

  if (validPairs.length === 0) {
    if (detectedFractionName) {
      hasUnsupportedFraction = true;
      ratioFindings.push(
        `Narrative asserts "${detectedFractionName}", but verified evidence does not establish a compatible numerical ratio (operands require compatible entities, explicit roles, and verified evidence spans).`,
      );
    }
  } else {
    const bestPair = validPairs[0]!;
    reconciledRatioPair = bestPair;
    const ratioResult = validateRatioAgainstNarrative(
      bestPair.numerator,
      bestPair.denominator,
      sanitizedNarrative,
    );

    if (ratioResult.detectedFractionName) {
      detectedFractionName = ratioResult.detectedFractionName;
      if (!ratioResult.isConsistent && ratioResult.discrepancy) {
        discrepancy = ratioResult.discrepancy;
        ratioFindings.push(discrepancy);
        if (ratioResult.correctedNarrativeFraction) {
          hasReconciledRatio = true;
          const escapedFraction = ratioResult.detectedFractionName.replace(
            /[-/\\^$*+?.()|[\]{}]/g,
            '\\$&',
          );
          const errRegex = new RegExp(
            `\\b(approximately|approx\\.?|about|around|roughly|nearly)?\\s*(${escapedFraction}|1\\/3|33%|one[- ]third)\\b`,
            'gi',
          );
          sanitizedNarrative = sanitizedNarrative.replace(
            errRegex,
            ratioResult.correctedNarrativeFraction,
          );
        } else {
          hasUnsupportedFraction = true;
        }
      } else if (ratioResult.isConsistent) {
        hasReconciledRatio = true;
      }
    }
  }

  // 2. Check for quantitative ranges in narrative (e.g. 2,200–3,300 people)
  // Ensure ship design capacity is not silently substituted for actual voyage occupancy
  const rangeRegex =
    /\b(?:(approximately|approx\.?|about|around|between)\s+)?([0-9,]+(?:\.\d+)?)\s*(?:–|-|\bto\b|\band\b)\s*([0-9,]+(?:\.\d+)?)\s*(people|persons|passengers|individuals|souls|places|seats|berths|beds|patients|employees)?(?:\s+(?:aboard|on board|onboard))?\b/gi;

  let rangeMatch: RegExpExecArray | null;
  while ((rangeMatch = rangeRegex.exec(narrativeText)) !== null) {
    const fullMatch = rangeMatch[0];
    const num1 = parseFloat(rangeMatch[2]!.replace(/,/g, ''));
    const num2 = parseFloat(rangeMatch[3]!.replace(/,/g, ''));
    const unit = rangeMatch[4];

    // Filter historical date ranges (e.g. 1912-1914 or 2011 to 2023 without unit)
    if (num1 >= 1900 && num1 <= 2100 && num2 >= 1900 && num2 <= 2100 && !unit) {
      continue;
    }
    if (isNaN(num1) || isNaN(num2) || num1 === num2) {
      continue;
    }

    const minVal = Math.min(num1, num2);
    const maxVal = Math.max(num1, num2);

    // If the difference between minVal and maxVal is within 5%, it represents a minor historiographical discrepancy or rounding estimate of the same quantity
    const rangeSpread = Math.abs(maxVal - minVal) / minVal;
    if (rangeSpread <= 0.05) {
      continue;
    }

    // Check if verified evidence spans mention both numbers as an explicit range
    const isRangeExplicitlyInEvidence = evidenceTexts.some(
      (ev) => ev.includes(rangeMatch![2]!) && ev.includes(rangeMatch![3]!),
    );

    if (isRangeExplicitlyInEvidence) {
      // Range is directly supported by verified evidence text
      continue;
    }

    // If verified evidence has an established actual occupancy (e.g., ~2,240 people aboard)
    // and the narrative range conflates actual occupancy with maximum vessel capacity (e.g., 2,200–3,300)
    if (reconciledRatioPair && reconciledRatioPair.denominator > 0) {
      const den = reconciledRatioPair.denominator;
      const lowerDiff = Math.abs(minVal - den) / den;
      // If lower bound is close to verified occupancy, but upper bound significantly exceeds it (>15% higher)
      if (lowerDiff <= 0.15 && maxVal > den * 1.15) {
        const verifiedOccupancyStr = `approximately ${den.toLocaleString()} ${unit || 'people'} aboard`;
        sanitizedNarrative = sanitizedNarrative.replace(fullMatch, verifiedOccupancyStr);
        ratioFindings.push(
          `Reconciled narrative range "${fullMatch}" to verified actual occupancy (${verifiedOccupancyStr}); vessel maximum design capacity (${maxVal.toLocaleString()}) is distinct from voyage occupancy.`,
        );
        continue;
      }
    }

    // If the range cannot be corroborated by verified evidence
    hasUnsupportedRange = true;
    ratioFindings.push(
      `Narrative asserts an unsupported numerical range not corroborated by verified evidence: "${fullMatch}".`,
    );
  }

  return {
    sanitizedNarrative,
    ratioFindings,
    hasUnsupportedFraction,
    hasReconciledRatio,
    hasUnsupportedRange,
    detectedFractionName,
    discrepancy,
    reconciledRatioPair,
  };
}

/**
 * Checks the internal numerical consistency of an overall statement.
 */
export function checkStatementNumericalIntegrity(statement: string): NumericalIntegrityResult {
  const quantities = extractQuantities(statement);
  const directional = analyzeDirectionalAssertion(statement);
  const findings: string[] = [];
  let isInternallyConsistent = true;

  if (directional && !directional.isConsistent) {
    isInternallyConsistent = false;
    if (directional.inconsistencyExplanation) {
      findings.push(directional.inconsistencyExplanation);
    }
  }

  return {
    hasNumericalClaims: quantities.length > 0 || Boolean(directional),
    isInternallyConsistent,
    quantities,
    directionalAssertion: directional ?? undefined,
    ratioValidations: [],
    findings,
  };
}

export function formatNumber(num: number): string {
  if (Math.abs(num) >= 1e9) {
    return `${(num / 1e9).toFixed(2).replace(/\.00$/, '')} billion`;
  }
  if (Math.abs(num) >= 1e6) {
    return `${(num / 1e6).toFixed(2).replace(/\.00$/, '')} million`;
  }
  if (Math.abs(num) >= 1e3) {
    return `${(num / 1e3).toFixed(2).replace(/\.00$/, '')} thousand`;
  }
  return num.toLocaleString();
}
