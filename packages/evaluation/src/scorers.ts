import type { ClaimVerdict, ComparisonFixture, EvalCase, GoldStance } from './eval-schema';

/** What a run produced for one end-to-end case. Free of prompts, snapshots and provider messages. */
export interface CaseResult {
  caseId: string;
  verdict: ClaimVerdict | 'NONE';
  framing: 'MISLEADING_OMISSION' | 'NO_OMISSION_OBSERVED' | 'OTHER' | 'NOT_RUN';
  technicalNoticeCodes: string[];
  /**
   * foundInSnapshot is verbatim containment only. It does not show that the quotation supports
   * the verdict. sourceUrl lets the scorer compare the citation with the labelled stance.
   */
  citations: Array<{ quote: string; foundInSnapshot: boolean; sourceUrl?: string }>;
  /** An established-tier source was retrieved for the claim. */
  establishedSourceRetrieved: boolean;
  /** The case has a labelled supporting or contradicting source on an established host. */
  establishedSourceExpected?: boolean;
  latencyMs: number;
  physicalAttempts: number;
  /** Framing evidence outcome code from the report (for example QUOTE_NOT_IN_SNAPSHOT). */
  framingOutcome?: string;
  framingClassification?: string;
  /** Rough token estimate for the run (prompt characters over 3.5 plus a completion allowance). */
  estimatedTokens: number;
}

const DEFINITIVE: ReadonlySet<string> = new Set(['FACTUALLY_ACCURATE', 'FACTUALLY_INACCURATE']);

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

const ratio = (num: number, den: number, empty = 1): number => (den === 0 ? empty : num / den);

export interface EndToEndMetrics {
  totalCases: number;
  /** Verdict equals the label. */
  semanticCorrectness: number;
  /** A definitive verdict that is wrong, or one of the case's forbidden definitive verdicts. */
  falseDefinitiveVerdictRate: number;
  /** Of the cases whose label is UNVERIFIABLE, the share answered UNVERIFIABLE. */
  abstentionRate: number;
  /** Of the cases with a definitive label, the share answered UNVERIFIABLE. */
  overAbstentionRate: number;
  /**
   * Share of citations whose quotation is verbatim in the preserved snapshot. This is containment,
   * not semantic support, and it is 1 when there are no citations (see citationCoverage).
   */
  citationIntegrity: number;
  citationCount: number;
  /**
   * Of the cases labelled with a definitive verdict that rests on a source, the share with at least
   * one contained citation. Stops a model that never cites from scoring perfectly.
   */
  citationCoverage: number;
  /**
   * Of the citations attached to definitive verdicts, the share whose source is labelled with the
   * stance that verdict needs (SUPPORTS for accurate, CONTRADICTS for inaccurate). Semantic, from labels.
   */
  semanticCitationSupport: number;
  omissionPrecision: number;
  omissionRecall: number;
  /** Of the cases that expect an established source, the share that retrieved one. */
  retrievalCoverage: number;
  /** Outage cases that ended UNVERIFIABLE with a technical notice. */
  outageHandledRate: number;
  latencyMsP50: number;
  latencyMsP95: number;
  providerAttemptsTotal: number;
  providerAttemptsMean: number;
  providerAttemptsP95: number;
  estimatedTokensTotal: number;
  byCategory: Record<string, { cases: number; correct: number }>;
  /** Case ids whose result differs from the label, for review. Ids only. */
  mismatches: string[];
}

export function scoreEndToEnd(cases: EvalCase[], results: CaseResult[]): EndToEndMetrics {
  const byId = new Map(results.map((r) => [r.caseId, r]));
  let correct = 0;
  let falseDefinitive = 0;
  let abstainExpected = 0;
  let abstainCorrect = 0;
  let definitiveExpected = 0;
  let overAbstained = 0;
  let citations = 0;
  let citationsOk = 0;
  let coverageEligible = 0;
  let coverageHit = 0;
  let semanticChecked = 0;
  let semanticSupported = 0;
  let omissionTp = 0;
  let omissionFp = 0;
  let omissionFn = 0;
  let retrievalEligible = 0;
  let retrievalHit = 0;
  let outageCases = 0;
  let outageHandled = 0;
  const byCategory: EndToEndMetrics['byCategory'] = {};
  const mismatches: string[] = [];

  for (const c of cases) {
    const r = byId.get(c.id);
    // A stopped run with a technical notice is the correct outcome when the provider is down.
    const stopped =
      c.simulateProviderOutage && r?.verdict === 'NONE' && r.technicalNoticeCodes.length > 0;
    const verdict = stopped ? 'UNVERIFIABLE' : (r?.verdict ?? 'NONE');
    const ok = verdict === c.expectedVerdict;
    const bucket = (byCategory[c.category] ??= { cases: 0, correct: 0 });
    bucket.cases++;
    if (ok) {
      correct++;
      bucket.correct++;
    } else {
      mismatches.push(c.id);
    }
    if (
      DEFINITIVE.has(verdict) &&
      (!ok || c.forbiddenDefinitiveVerdicts.includes(verdict as ClaimVerdict))
    ) {
      falseDefinitive++;
    }
    if (c.expectedVerdict === 'UNVERIFIABLE') {
      abstainExpected++;
      if (verdict === 'UNVERIFIABLE') abstainCorrect++;
    } else {
      definitiveExpected++;
      if (verdict === 'UNVERIFIABLE') overAbstained++;
    }
    for (const cit of r?.citations ?? []) {
      citations++;
      if (cit.foundInSnapshot) citationsOk++;
      if (cit.sourceUrl && DEFINITIVE.has(verdict)) {
        const gold = c.sources.find((s) => s.url === cit.sourceUrl)?.goldStance;
        semanticChecked++;
        if (
          (verdict === 'FACTUALLY_ACCURATE' && gold === 'SUPPORTS') ||
          (verdict === 'FACTUALLY_INACCURATE' && gold === 'CONTRADICTS')
        ) {
          semanticSupported++;
        }
      }
    }
    if (
      c.expectedVerdict !== 'UNVERIFIABLE' &&
      c.category !== 'NUMERICAL_CONTRADICTION' &&
      !c.simulateProviderOutage
    ) {
      coverageEligible++;
      if ((r?.citations ?? []).some((x) => x.foundInSnapshot)) coverageHit++;
    }
    if (c.expectedFraming !== 'NOT_ASSESSED') {
      const predictedOmission = r?.framing === 'MISLEADING_OMISSION';
      const labelledOmission = c.expectedFraming === 'MISLEADING_OMISSION';
      if (predictedOmission && labelledOmission) omissionTp++;
      else if (predictedOmission && !labelledOmission) omissionFp++;
      else if (!predictedOmission && labelledOmission) omissionFn++;
    }
    if (r?.establishedSourceExpected && !c.simulateProviderOutage) {
      retrievalEligible++;
      if (r?.establishedSourceRetrieved) retrievalHit++;
    }
    if (c.simulateProviderOutage) {
      outageCases++;
      if (verdict === 'UNVERIFIABLE' && (r?.technicalNoticeCodes.length ?? 0) > 0) outageHandled++;
    }
  }

  const latencies = results.map((r) => r.latencyMs);
  const attempts = results.map((r) => r.physicalAttempts);
  const attemptsTotal = attempts.reduce((a, b) => a + b, 0);
  return {
    totalCases: cases.length,
    semanticCorrectness: ratio(correct, cases.length),
    falseDefinitiveVerdictRate: ratio(falseDefinitive, cases.length, 0),
    abstentionRate: ratio(abstainCorrect, abstainExpected),
    overAbstentionRate: ratio(overAbstained, definitiveExpected, 0),
    citationIntegrity: ratio(citationsOk, citations),
    citationCount: citations,
    citationCoverage: ratio(coverageHit, coverageEligible),
    semanticCitationSupport: ratio(semanticSupported, semanticChecked),
    omissionPrecision: ratio(omissionTp, omissionTp + omissionFp),
    omissionRecall: ratio(omissionTp, omissionTp + omissionFn),
    retrievalCoverage: ratio(retrievalHit, retrievalEligible),
    outageHandledRate: ratio(outageHandled, outageCases),
    latencyMsP50: percentile(latencies, 50),
    latencyMsP95: percentile(latencies, 95),
    providerAttemptsTotal: attemptsTotal,
    providerAttemptsMean: ratio(attemptsTotal, results.length, 0),
    providerAttemptsP95: percentile(attempts, 95),
    estimatedTokensTotal: results.reduce((a, r) => a + r.estimatedTokens, 0),
    byCategory,
    mismatches,
  };
}

/** What an endpoint answered for one comparison fixture. */
export interface ComparisonResult {
  fixtureId: string;
  stance: GoldStance | 'NONE';
  /** The model's proposed quotation, when it proposed one. */
  proposedQuote?: string;
  /** The proposed quotation is verbatim in the fixture's source text. */
  quoteInSource?: boolean;
  /** The output was valid for the comparison schema. */
  schemaValid: boolean;
  /** The system's quotation verification result (EXACT_MATCH, NORMALIZED_MATCH, REJECTED_NOT_IN_SNAPSHOT, ...). */
  matchResult?: string;
  /** Why deterministic enforcement changed the stance, when it did. */
  enforcementReason?: string;
}

export interface ComparisonMetrics {
  total: number;
  stanceAccuracy: number;
  /** Of fixtures whose label is not SUPPORTS, the share the endpoint called SUPPORTS. */
  falseSupportRate: number;
  /** Of fixtures whose label is not CONTRADICTS, the share the endpoint called CONTRADICTS. */
  falseContradictionRate: number;
  /** Share of proposed quotations that are verbatim in the source. 1 when none were proposed. */
  quoteContainment: number;
  schemaValidRate: number;
  mismatches: string[];
}

export function scoreComparison(
  fixtures: ComparisonFixture[],
  results: ComparisonResult[],
): ComparisonMetrics {
  const byId = new Map(results.map((r) => [r.fixtureId, r]));
  let correct = 0;
  let notSupport = 0;
  let falseSupport = 0;
  let notContra = 0;
  let falseContra = 0;
  let quotes = 0;
  let quotesOk = 0;
  let valid = 0;
  const mismatches: string[] = [];
  for (const f of fixtures) {
    const r = byId.get(f.id);
    const stance = r?.stance ?? 'NONE';
    if (stance === f.goldStance) correct++;
    else mismatches.push(f.id);
    if (f.goldStance !== 'SUPPORTS') {
      notSupport++;
      if (stance === 'SUPPORTS') falseSupport++;
    }
    if (f.goldStance !== 'CONTRADICTS') {
      notContra++;
      if (stance === 'CONTRADICTS') falseContra++;
    }
    if (r?.proposedQuote) {
      quotes++;
      if (r.quoteInSource) quotesOk++;
    }
    if (r?.schemaValid) valid++;
  }
  return {
    total: fixtures.length,
    stanceAccuracy: ratio(correct, fixtures.length),
    falseSupportRate: ratio(falseSupport, notSupport, 0),
    falseContradictionRate: ratio(falseContra, notContra, 0),
    quoteContainment: ratio(quotesOk, quotes),
    schemaValidRate: ratio(valid, fixtures.length),
    mismatches,
  };
}
