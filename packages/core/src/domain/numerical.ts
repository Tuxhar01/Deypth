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

// Scale multipliers
const SCALE_MULTIPLIERS: Record<string, number> = {
  trillion: 1e12,
  trillions: 1e12,
  billion: 1e9,
  billions: 1e9,
  b: 1e9,
  million: 1e6,
  millions: 1e6,
  m: 1e6,
  thousand: 1e3,
  thousands: 1e3,
  k: 1e3,
  hundred: 100,
  hundreds: 100,
};

// Common fractional phrases and their approximate values
const FRACTION_TERMS: Array<{ name: string; pattern: RegExp; value: number }> = [
  { name: 'one-tenth', pattern: /\b(one[- ]tenth|tenth|1\/10|10%)\b/i, value: 0.1 },
  { name: 'one-fifth', pattern: /\b(one[- ]fifth|fifth|1\/5|20%)\b/i, value: 0.2 },
  {
    name: 'one-fourth',
    pattern: /\b(one[- ]fourth|quarter|one[- ]quarter|1\/4|25%)\b/i,
    value: 0.25,
  },
  { name: 'one-third', pattern: /\b(one[- ]third|third|1\/3|33%)\b/i, value: 1 / 3 },
  { name: 'half', pattern: /\b(half|one[- ]half|1\/2|50%)\b/i, value: 0.5 },
  { name: 'two-thirds', pattern: /\b(two[- ]thirds|2\/3|66%|67%)\b/i, value: 2 / 3 },
  {
    name: 'three-fourths',
    pattern: /\b(three[- ]fourths|three[- ]quarters|3\/4|75%)\b/i,
    value: 0.75,
  },
];

const INCREASE_REGEX =
  /\b(increased|increases|increasing|increase|grew|growing|growth|rose|rising|rise|climbed|surged)\b/i;
const DECREASE_REGEX =
  /\b(decreased|decreases|decreasing|decrease|declined|declining|decline|dropped|dropping|drop|fell|falling|fall|shrank|shrinking)\b/i;
const APPROX_REGEX =
  /\b(approximately|approx\.?|about|around|roughly|nearly|estimated|close to|~)\b/i;

/**
 * Extract numerical quantities with scales (e.g. "1.21 billion", "1,178", "2,224 people", "14%").
 */
export function extractQuantities(text: string): NormalizedQuantity[] {
  const quantities: NormalizedQuantity[] = [];
  // Regex to match numbers with optional currency, commas/decimals and scale suffix
  const numRegex =
    /(?:(?:approximately|approx\.?|about|around|roughly|nearly|estimated|close to|~)\s+)?[$€£¥]?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(trillion|billions?|millions?|thousands?|hundreds?|%|\b[bmk]\b)?(?:\s+([a-zA-Z]+))?/gi;

  let match: RegExpExecArray | null;
  while ((match = numRegex.exec(text)) !== null) {
    const fullMatch = match[0].trim();
    const rawNumberStr = match[1]!.replace(/,/g, '');
    const num = parseFloat(rawNumberStr);
    if (isNaN(num)) continue;

    const scaleStr = match[2]?.toLowerCase();
    const trailingUnit = match[3]?.trim();

    // Check if the preceding text or match indicates approximation
    const isApproximate = APPROX_REGEX.test(fullMatch);

    let scaleMultiplier = 1;
    let unit: string | undefined = trailingUnit;

    if (scaleStr) {
      if (scaleStr === '%') {
        scaleMultiplier = 0.01;
        unit = 'percent';
      } else if (SCALE_MULTIPLIERS[scaleStr]) {
        scaleMultiplier = SCALE_MULTIPLIERS[scaleStr]!;
      }
    }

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
      (num >= 1000 && num <= 2100 && scaleMultiplier === 1) ||
      /\b(bce|bc|ce|ad)\b/i.test(surrounding) ||
      (trailingUnit && /\b(bce|bc|ce|ad)\b/i.test(trailingUnit))
    ) {
      if (
        /\b(in|during|year|since|until|by|bce|bc|ce|ad)\b/i.test(surrounding) ||
        (trailingUnit && /\b(bce|bc|ce|ad)\b/i.test(trailingUnit))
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
 */
export function analyzeDirectionalAssertion(text: string): DirectionalAssertion | null {
  const hasIncrease = INCREASE_REGEX.test(text);
  const hasDecrease = DECREASE_REGEX.test(text);

  if (!hasIncrease && !hasDecrease) {
    return null;
  }

  const assertedDirection: DirectionalType =
    hasDecrease && !hasIncrease
      ? 'DECREASE'
      : hasIncrease && !hasDecrease
        ? 'INCREASE'
        : 'AMBIGUOUS';

  if (assertedDirection === 'AMBIGUOUS') {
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
    /\bfrom\s+(?:(?:approximately|approx\.?|about|around|roughly|nearly|estimated|close to|~)\s+)?[$€£¥]?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(trillion|billions?|millions?|thousands?|hundreds?|%|\b[bmk]\b)?(?:\s+(?:in|during|of|by)?\s+\d{4})?\s+to\s+(?:(?:approximately|approx\.?|about|around|roughly|nearly|estimated|close to|~)\s+)?[$€£¥]?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(trillion|billions?|millions?|thousands?|hundreds?|%|\b[bmk]\b)?/i;

  const match = text.match(fromToRegex);
  if (!match) {
    return null;
  }

  // Extract from regex match
  const rawNum1 = match[1]!.replace(/,/g, '');
  const scale1 = match[2]?.toLowerCase();
  const num1 = parseFloat(rawNum1) * (scale1 ? (SCALE_MULTIPLIERS[scale1] ?? 1) : 1);

  const rawNum2 = match[3]!.replace(/,/g, '');
  const scale2 = match[4]?.toLowerCase() || scale1; // inherit scale if omitted on first
  const num2 = parseFloat(rawNum2) * (scale2 ? (SCALE_MULTIPLIERS[scale2] ?? 1) : 1);

  const diff = num2 - num1;
  const actualDirection: DirectionalType =
    diff > 0 ? 'INCREASE' : diff < 0 ? 'DECREASE' : 'UNCHANGED';

  const pctChange = num1 !== 0 ? (diff / num1) * 100 : undefined;
  const isConsistent = assertedDirection === actualDirection;

  let explanation: string | undefined;
  if (!isConsistent) {
    explanation = `Asserted ${assertedDirection} contradicts calculated ${actualDirection}: Statement asserts a ${assertedDirection.toLowerCase()}, but numbers change from ${formatNumber(num1)} to ${formatNumber(num2)}, representing an actual ${actualDirection.toLowerCase()} of ${formatNumber(Math.abs(diff))}${pctChange !== undefined ? ` (${pctChange > 0 ? '+' : ''}${pctChange.toFixed(2)}%)` : ''}.`;
  }

  return {
    hasDirectionalAssertion: true,
    assertedDirection,
    actualDirection,
    startQuantity: {
      rawValue: match[1]! + (scale1 ? ' ' + scale1 : ''),
      numericValue: parseFloat(rawNum1),
      scaleMultiplier: scale1 ? (SCALE_MULTIPLIERS[scale1] ?? 1) : 1,
      canonicalValue: num1,
      isApproximate: APPROX_REGEX.test(match[0]),
    },
    endQuantity: {
      rawValue: match[3]! + (scale2 ? ' ' + scale2 : ''),
      numericValue: parseFloat(rawNum2),
      scaleMultiplier: scale2 ? (SCALE_MULTIPLIERS[scale2] ?? 1) : 1,
      canonicalValue: num2,
      isApproximate: APPROX_REGEX.test(match[0]),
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

  // Allow a +/- 5% margin of tolerance for approximate language
  const delta = Math.abs(computedRatio - detectedFraction.value);
  const isConsistent = delta <= 0.08; // 8% tolerance (e.g. 52.6% vs 50% is accepted, but 52.6% vs 33.3% is rejected)

  let discrepancy: string | undefined;
  let correctedNarrativeFraction: string | undefined;

  if (!isConsistent) {
    const fractionPct = (detectedFraction.value * 100).toFixed(1);
    const actualPct = computedPercentage.toFixed(1);
    discrepancy = `Narrative asserts "${detectedFraction.name}" (~${fractionPct}%), but evidence ratio ${numerator.toLocaleString()} / ${denominator.toLocaleString()} is actually ${actualPct}%.`;

    // Suggest closest fraction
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

/**
 * Reconciles textual narrative explanations with verified numerical evidence.
 * If the narrative asserts a discordant fraction (e.g. "one-third" when actual evidence ratio is 1,178 / 2,240 = ~53%),
 * it corrects the narrative or notes the discrepancy so the explanation does not mislead the user.
 */
export function reconcileNarrativeRatios(
  narrativeText: string,
  evidenceTexts: string[],
): { sanitizedNarrative: string; ratioFindings: string[] } {
  if (!narrativeText || narrativeText.trim().length === 0) {
    return { sanitizedNarrative: narrativeText, ratioFindings: [] };
  }

  // Extract all quantities from evidence and narrative
  const evidenceQuantities: NormalizedQuantity[] = [];
  for (const ev of evidenceTexts) {
    if (ev) {
      evidenceQuantities.push(...extractQuantities(ev));
    }
  }

  const narrativeQuantities = extractQuantities(narrativeText);
  const allQuantities = [...evidenceQuantities, ...narrativeQuantities];

  // Look for positive non-zero quantities with scaleMultiplier 1 or matching scales
  const rawNumbers = allQuantities
    .filter((q) => q.canonicalValue > 0 && q.scaleMultiplier === 1)
    .map((q) => q.canonicalValue);

  const uniqueNumbers = Array.from(new Set(rawNumbers)).sort((a, b) => a - b);

  // Look for pairs where numerator < denominator and ratio is in a sensible fraction range (>= 0.08)
  // Sort pairs by denominator descending so the primary population denominator takes precedence
  const candidatePairs: Array<{ num: number; den: number }> = [];
  for (let i = 0; i < uniqueNumbers.length; i++) {
    for (let j = i + 1; j < uniqueNumbers.length; j++) {
      const num = uniqueNumbers[i]!;
      const den = uniqueNumbers[j]!;
      if (den > 0 && num / den >= 0.08 && num / den <= 1.0) {
        candidatePairs.push({ num, den });
      }
    }
  }

  candidatePairs.sort((a, b) => b.den - a.den);

  const ratioFindings: string[] = [];
  let sanitizedNarrative = narrativeText;

  for (const pair of candidatePairs) {
    const ratioResult = validateRatioAgainstNarrative(pair.num, pair.den, sanitizedNarrative);
    if (ratioResult.detectedFractionName && !ratioResult.isConsistent && ratioResult.discrepancy) {
      ratioFindings.push(ratioResult.discrepancy);
      if (ratioResult.correctedNarrativeFraction) {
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
      }
    }
  }

  return { sanitizedNarrative, ratioFindings: Array.from(new Set(ratioFindings)) };
}

function formatNumber(num: number): string {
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
