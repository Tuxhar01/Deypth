import {
  extractStatedQuantities,
  type ClaimModality,
  type NormalizedScope,
  type ScopeComparison,
  type ScopeDimension,
  type StatedQuantity,
} from '@ghostwriter/core';

/**
 * Deterministic claim features for Compare: content tokens, entities, polarity, modality,
 * attribution, quantities and an explicit normalized scope. Every feature is read from the
 * claim's own wording; nothing is looked up. A dimension the claim does not state is `null`
 * (unknown) and is never treated as matching another claim's value.
 */

const STOP = new Set(
  (
    'a an the and or but of to in on at by for from with as is are was were be been being has have had ' +
    'it its this that these those there their they them he she his her we our you your i me my ' +
    'than then so such which who whom whose what when where while about into over under after before ' +
    'between during also only just very more most less least some any each every other another same ' +
    'per via up down out off again further once all both few own too can do does did done would could ' +
    'should may might must will shall not no nor never'
  ).split(' '),
);

const NEGATION_RE =
  /\b(not|no|never|none|neither|nor|without|cannot|can't|isn't|aren't|wasn't|weren't|doesn't|don't|didn't|hasn't|haven't|hadn't|won't|denied|denies|false)\b/i;

const UNIT_WORDS = new Set(
  (
    'km kilometre kilometres kilometer kilometers metre metres meter meters cm mm mile miles ft feet foot ' +
    'kg kilogram kilograms gram grams tonne tonnes ton tons lb lbs pound pounds litre litres liter liters ' +
    'hectare hectares percent per cent percentage point points pp thousand thousands million millions ' +
    'billion billions trillion trillions bn mn dollars dollar euros euro usd eur gbp yen rupees'
  ).split(' '),
);

/** Change verbs normalized to a direction token, so paraphrases share a predicate. */
const UP_RE =
  /^(rose|rise|rises|risen|rising|increase|increased|increases|increasing|grew|grow|grows|growing|grown|climb|climbed|climbs|jump|jumped|jumps|surge|surged|surges|soar|soared|gain|gained|gains|up|higher)$/;
const DOWN_RE =
  /^(fell|fall|falls|fallen|falling|decrease|decreased|decreases|decreasing|decline|declined|declines|declining|drop|dropped|drops|dropping|dip|dipped|shrank|shrink|shrinks|shrunk|cut|cuts|down|lower|plunge|plunged|slip|slipped|slid)$/;

function stem(word: string): string {
  if (UP_RE.test(word)) return '↑';
  if (DOWN_RE.test(word)) return '↓';
  let w = word;
  if (w.length > 5 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith('es') && !w.endsWith('ses')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  // "approve" and "approved" share a stem.
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
}

export function contentTokens(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .split(/[^\p{L}\p{N}'%.-]+/u)
    .map((w) => w.replace(/^[.'-]+|[.'-]+$/g, ''))
    .filter((w) => w.length > 0);
  const out: string[] = [];
  for (const w of words) {
    if (NEGATION_RE.test(w)) continue;
    if (STOP.has(w)) continue;
    // Units and scale words are compared by the numerical policy, not as words.
    if (UNIT_WORDS.has(w)) continue;
    // Figures are compared by the numerical policy, not as words.
    if (/\d/.test(w)) continue;
    if (w.length < 2) continue;
    out.push(stem(w));
  }
  return out;
}

const MONTHS =
  'january february march april may june july august september october november december'.split(
    ' ',
  );
const NON_ENTITY = new Set([
  ...MONTHS,
  'the',
  'a',
  'an',
  'in',
  'on',
  'according',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
]);

const GEOGRAPHY = new Set(
  (
    'europe asia africa america americas oceania antarctica eu usa us uk britain england scotland wales ireland ' +
    'france germany spain italy portugal netherlands belgium sweden norway denmark finland poland austria switzerland ' +
    'greece turkey russia ukraine china japan india pakistan bangladesh indonesia korea vietnam thailand philippines ' +
    'australia canada mexico brazil argentina chile colombia peru egypt nigeria kenya ethiopia israel iran iraq ' +
    'california texas florida london paris berlin tokyo delhi mumbai beijing shanghai sydney toronto'
  ).split(' '),
);

/** Capitalized word runs, normalized. Sentence-initial capitals count unless a common word. */
export function entities(text: string): string[] {
  const out = new Set<string>();
  const re = /\b([A-Z][\p{L}'’-]*(?:\s+(?:of|de|la|the)?\s*[A-Z][\p{L}'’-]*)*)\b/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    let raw = m[1]!.trim();
    const sentenceStart =
      m.index === 0 || /[.!?:]\s+$|^\s+$/.test(text.slice(Math.max(0, m.index - 3), m.index));
    if (sentenceStart) {
      // A capitalized first word is usually just capitalization ("Official figures show…").
      // Drop it unless it is a place or the run continues with more capitalized words.
      const words = raw.split(/\s+/);
      const first = words[0]!.toLowerCase().replace(/[’']s$/, '');
      const possessive = /[’']s$/.test(words[0]!);
      const common =
        COMMON_STARTERS.has(first) ||
        STOP.has(first) ||
        new RegExp(`^(?:${METRIC_SOURCE})$`, 'i').test(first);
      if (!GEOGRAPHY.has(first) && !possessive && common) {
        if (words.length === 1) continue;
        raw = words.slice(1).join(' ');
      }
    }
    const norm = raw.toLowerCase().replace(/[’']s$/, '');
    if (NON_ENTITY.has(norm) || STOP.has(norm) || norm.length < 2) continue;
    out.add(norm);
  }
  return [...out].sort();
}

const METRIC_SOURCE =
  'unemployment|employment|jobless|inflation|gdp|growth|population|deaths?|fatalities|cases|infections|revenue|profits?|sales|prices?|wages?|salar(?:y|ies)|income|debt|deficit|budget|spending|emissions|temperature|turnout|votes?|enrol(?:l)?ment|crime|burglar(?:y|ies)|robber(?:y|ies)|homicides?|arrests|exports?|imports?|output|production|height|length|weight|area|capacity|rate|share|poverty|birth|mortality|literacy|tax(?:es)?|rents?|subscribers|users|customers|passengers|visitors|students|patients|beds|employees|workers|staff';
const METRIC_WORDS = new RegExp(`\\b(${METRIC_SOURCE})\\b`, 'gi');

/** Common words that are capitalized only because they start a sentence. */
const COMMON_STARTERS = new Set(
  (
    'official officials figures data experts analysts researchers scientists most many several some ' +
    'new recent latest overall total annual monthly however meanwhile still yet critics supporters ' +
    'residents people government authorities police reports report studies study survey surveys ' +
    'last next first second third this that these those there here it its prices sales'
  ).split(' '),
);

const POPULATION_RE =
  /\b(?:among|for|of)\s+((?:all\s+)?(?:adults?|children|teenagers|youths?|young people|women|men|households|workers|employees|voters|residents|citizens|students|retirees|pensioners|men and women|people aged [\d–-]+(?:\s*(?:to|-)\s*\d+)?|aged [\d–-]+(?:\s*(?:to|-)\s*\d+)?))/i;
const AGE_RE = /\b(?:aged|ages)\s+(\d{1,3})\s*(?:to|-|–)\s*(\d{1,3})\b/i;

const DEFINITION_TERMS =
  /\b(seasonally adjusted|non-seasonally adjusted|u-?3|u-?6|broad(?:er)? measure|narrow(?:er)? measure|headline|core|nominal|real terms|inflation-adjusted|per capita|median|mean|average|official definition|claimant count|ilo definition|survey-based|registered|provisional|preliminary|revised|excess deaths|confirmed cases|reported cases)\b/gi;

const CONDITION_RE = /\b(if|unless|provided that|as long as|in the event that|only when)\b[^.;]*/i;

const PREDICTION_RE =
  /\b(will|shall|is expected to|are expected to|expected to|is projected to|projected to|forecasts?|forecasted|predicts?|predicted to|is likely to|are likely to|going to|set to)\b/i;
// Lower-case "may" only: the capitalized month ("in May") is not a modal verb.
const HYPOTHETICAL_RE = /\b(?:[Ww]ould|[Cc]ould|[Mm]ight|may)\b/;
const OPINION_RE =
  /\b(i think|i believe|in my view|in our view|we believe|should|ought to|best|worst|terrible|disgraceful|wonderful|outrageous|shameful|excellent|unacceptable)\b/i;
const ATTRIBUTION_RE =
  /\b(said|says|stated|states|claimed|claims|told|announced|argued|argues|alleged|alleges|insisted|insists|maintained|maintains|reported that|according to)\b/i;

const CONSEQUENCE_RE =
  /\b(led to|leads to|leading to|resulted in|results in|caused|causes|causing|due to|because of|forcing|forced|leaving|left|triggered|prompted|so that|as a result)\b/i;
const QUALIFIER_RE =
  /\b(only|except|excluding|apart from|other than|among|if|unless|when|but|although|though|provided|limited to|at least|up to|in some|partly|partially|mainly|mostly|largely|temporarily|provisional|preliminary)\b/i;

export function hasConsequenceWording(text: string): boolean {
  return CONSEQUENCE_RE.test(text);
}
export function hasQualifierWording(text: string): boolean {
  return QUALIFIER_RE.test(text);
}

function attributionSpeaker(text: string): string | undefined {
  const according =
    /\baccording to\s+((?:the\s+)?[\p{L}][\p{L}\s.'’-]{1,80}?)(?:[,.;]|$|\s+(?:the|a|an|unemployment|inflation)\b)/iu.exec(
      text,
    );
  if (according) return according[1]!.trim().replace(/\s+/g, ' ').slice(0, 200);
  const said =
    /((?:the\s+)?(?:[A-Z][\p{L}'’-]*\s+){0,4}(?:[A-Z][\p{L}'’-]*|minister|ministry|spokes(?:man|woman|person)|official|officials|agency|government|company|police|report|study|researchers|ceo|president|chair|secretary))\s+(?:said|says|stated|states|claimed|claims|told|announced|argued|argues|alleged|alleges|insisted|insists|maintained|maintains)\b/u.exec(
      text,
    );
  if (said) return said[1]!.trim().replace(/\s+/g, ' ').slice(0, 200);
  return undefined;
}

export function classifyModality(
  text: string,
  options: { ambiguous?: boolean; now?: Date } = {},
): { modality: ClaimModality; attribution?: string } {
  if (ATTRIBUTION_RE.test(text)) {
    const speaker = attributionSpeaker(text);
    return { modality: 'ATTRIBUTED', ...(speaker ? { attribution: speaker } : {}) };
  }
  if (options.ambiguous || OPINION_RE.test(text)) return { modality: 'OPINION' };
  if (PREDICTION_RE.test(text)) return { modality: 'PREDICTION' };
  const year = new Date(options.now ?? Date.now()).getUTCFullYear();
  const futureYear = [...text.matchAll(/\bby\s+(20\d\d)\b/g)].some((m) => Number(m[1]) > year);
  if (futureYear) return { modality: 'PREDICTION' };
  if (CONDITION_RE.test(text)) return { modality: 'CONDITIONAL' };
  if (HYPOTHETICAL_RE.test(text)) return { modality: 'HYPOTHETICAL' };
  return { modality: 'FACTUAL' };
}

export function isNegated(text: string): boolean {
  return NEGATION_RE.test(text);
}

function years(text: string): number[] {
  return [...text.matchAll(/\b(1[89]\d\d|20\d\d)\b/g)]
    .map((m) => Number(m[1]))
    .filter((y, i, all) => all.indexOf(y) === i)
    .sort((a, b) => a - b);
}

function timePeriod(text: string): string | null {
  const parts: string[] = [];
  const ys = years(text);
  if (ys.length > 0) parts.push(ys.join('–'));
  const quarter = /\b(q[1-4]|first quarter|second quarter|third quarter|fourth quarter)\b/i.exec(
    text,
  );
  if (quarter)
    parts.push(
      quarter[1]!
        .toLowerCase()
        .replace('first quarter', 'q1')
        .replace('second quarter', 'q2')
        .replace('third quarter', 'q3')
        .replace('fourth quarter', 'q4'),
    );
  const month = new RegExp(`\\b(${MONTHS.join('|')})\\b`, 'i').exec(text);
  if (month && ys.length > 0) parts.push(month[1]!.toLowerCase());
  const relative =
    /\b(last year|this year|last month|this month|last quarter|this quarter|past decade|last decade)\b/i.exec(
      text,
    );
  if (relative) parts.push(relative[1]!.toLowerCase());
  return parts.length > 0 ? parts.join(' ') : null;
}

export type AssertionKind = 'CHANGE_OVER_TIME' | 'POINT_IN_TIME' | 'GENERAL';

export interface ClaimFeatures {
  tokens: Set<string>;
  entities: string[];
  geography: string[];
  quantities: StatedQuantity[];
  years: number[];
  scope: NormalizedScope;
  modality: ClaimModality;
  attribution?: string;
  negated: boolean;
  direction: 'UP' | 'DOWN' | null;
  assertionKind: AssertionKind;
}

const CHANGE_RANGE_RE =
  /\b(?:from\s+[^.!?;]+\s+to\s+|between\s+(?:1[89]\d\d|20\d\d)\s+and\s+(?:1[89]\d\d|20\d\d)|compared\s+(?:with|to)\s+|year[- ]on[- ]year|month[- ]on[- ]month|annually|doubled|tripled|halved|quadrupled)\b/i;

const POINT_LEVEL_RE =
  /\b(?:in|as of|by|during|for)\s+(?:(?:1[89]\d\d|20\d\d)|Q[1-4]|FY\s*\d{2,4})\b|\b(?:stood\s+at|was|is|were|are|reached|totalled|totaled|recorded|reported)\b/i;

function classifyAssertionKind(
  text: string,
  direction: 'UP' | 'DOWN' | null,
  ys: number[],
): AssertionKind {
  if (direction !== null || CHANGE_RANGE_RE.test(text) || ys.length >= 2) {
    return 'CHANGE_OVER_TIME';
  }
  if (ys.length === 1 || POINT_LEVEL_RE.test(text)) {
    return 'POINT_IN_TIME';
  }
  return 'GENERAL';
}

export function claimFeatures(
  text: string,
  options: { ambiguous?: boolean; now?: Date } = {},
): ClaimFeatures {
  const tokens = new Set(contentTokens(text));
  const ents = entities(text);
  const geography = ents.filter((e) => e.split(/\s+/).some((w) => GEOGRAPHY.has(w)));
  const nonGeo = ents.filter((e) => !geography.includes(e));
  const quantities = extractStatedQuantities(text);
  const { modality, attribution } = classifyModality(text, options);
  const metrics = [
    ...new Set([...text.matchAll(METRIC_WORDS)].map((m) => stem(m[1]!.toLowerCase()))),
  ].sort();
  const units = [
    ...new Set(
      quantities.map((q) =>
        q.dimension === 'count' ? (q.noun ? `count:${q.noun}` : 'count') : q.dimension,
      ),
    ),
  ].sort();
  const pop = POPULATION_RE.exec(text);
  const age = AGE_RE.exec(text);
  const population = pop
    ? pop[1]!.toLowerCase().replace(/\s+/g, ' ')
    : age
      ? `aged ${age[1]}-${age[2]}`
      : null;
  const definitions = [
    ...new Set(
      [...text.matchAll(DEFINITION_TERMS)].map((m) => m[1]!.toLowerCase().replace('-', '')),
    ),
  ].sort();
  const condition = CONDITION_RE.exec(text)?.[0]?.trim().toLowerCase() ?? null;
  const dirUp = [...tokens].includes('↑');
  const dirDown = [...tokens].includes('↓');
  const direction = dirUp && !dirDown ? 'UP' : dirDown && !dirUp ? 'DOWN' : null;
  const ys = years(text);
  const assertionKind = classifyAssertionKind(text, direction, ys);
  const scope: NormalizedScope = {
    ENTITY: nonGeo.length > 0 ? nonGeo.join('; ').slice(0, 200) : null,
    PREDICATE: direction === 'UP' ? 'increase' : direction === 'DOWN' ? 'decrease' : null,
    METRIC: metrics.length > 0 ? metrics.join('; ').slice(0, 200) : null,
    UNIT: units.length > 0 ? units.join('; ').slice(0, 200) : null,
    POPULATION: population ? population.slice(0, 200) : null,
    GEOGRAPHY: geography.length > 0 ? geography.join('; ').slice(0, 200) : null,
    TIME_PERIOD: timePeriod(text),
    DEFINITION: definitions.length > 0 ? definitions.join('; ').slice(0, 200) : null,
    CONDITIONS: condition ? condition.slice(0, 200) : null,
    MODALITY: modality,
    ATTRIBUTION: attribution ?? (modality === 'ATTRIBUTED' ? 'unnamed source' : null),
  };
  return {
    tokens,
    entities: nonGeo,
    geography,
    quantities,
    years: ys,
    scope,
    modality,
    ...(attribution ? { attribution } : {}),
    negated: isNegated(text),
    direction,
    assertionKind,
  };
}

const split = (v: string | null | undefined) =>
  v ? new Set(v.split(/;\s*/).filter(Boolean)) : null;

/**
 * Compares two scopes. Set-valued dimensions match when they overlap and differ when both are
 * stated and disjoint. Population, time period and definition must be equal to match. A
 * dimension stated by only one claim, or by neither, is UNKNOWN.
 *
 * Conditions and attribution are different: their absence is observed in the wording (no
 * conditional clause, no named speaker), so two unconditional claims MATCH and an attributed
 * claim DIFFERS from an unattributed one.
 */
export function compareScopes(a: NormalizedScope, b: NormalizedScope): ScopeComparison {
  const out: ScopeComparison = {};
  const setDims: ScopeDimension[] = ['ENTITY', 'METRIC', 'UNIT', 'GEOGRAPHY'];
  for (const d of setDims) {
    const sa = split(a[d]);
    const sb = split(b[d]);
    if (!sa || !sb) out[d] = 'UNKNOWN';
    else if ([...sa].some((x) => sb.has(x))) out[d] = 'MATCH';
    else if (
      d === 'UNIT' &&
      ((sa.has('count') && [...sb].some((u) => u.startsWith('count:'))) ||
        (sb.has('count') && [...sa].some((u) => u.startsWith('count:'))))
    ) {
      // Bare "count" omits a counted noun rather than proving a different unit from "count:people".
      out[d] = 'UNKNOWN';
    } else out[d] = 'DIFFERENT';
  }
  for (const d of ['PREDICATE', 'POPULATION', 'TIME_PERIOD', 'DEFINITION'] as ScopeDimension[]) {
    const va = a[d] ?? null;
    const vb = b[d] ?? null;
    out[d] = va === null || vb === null ? 'UNKNOWN' : va === vb ? 'MATCH' : 'DIFFERENT';
  }
  out.CONDITIONS = (a.CONDITIONS ?? null) === (b.CONDITIONS ?? null) ? 'MATCH' : 'DIFFERENT';
  out.MODALITY = a.MODALITY === b.MODALITY ? 'MATCH' : 'DIFFERENT';
  out.ATTRIBUTION = (a.ATTRIBUTION ?? null) === (b.ATTRIBUTION ?? null) ? 'MATCH' : 'DIFFERENT';
  return out;
}

/** Dimensions stated by exactly one of the two claims (the other is silent about them). */
export function oneSidedDimensions(
  a: NormalizedScope,
  b: NormalizedScope,
  dims: ScopeDimension[],
): ScopeDimension[] {
  return dims.filter((d) => ((a[d] ?? null) === null) !== ((b[d] ?? null) === null));
}

/** Dimensions neither claim states. */
export function unstatedDimensions(
  a: NormalizedScope,
  b: NormalizedScope,
  dims: ScopeDimension[],
): ScopeDimension[] {
  return dims.filter((d) => (a[d] ?? null) === null && (b[d] ?? null) === null);
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Share of `a`'s tokens that also appear in `b`. */
export function containment(a: Set<string>, b: Set<string>): number {
  if (a.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / a.size;
}
