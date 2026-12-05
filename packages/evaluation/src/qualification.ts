import type { ComparisonMetrics, EndToEndMetrics } from './scorers';

/**
 * Qualification methodology. A model is qualified for one task and one prompt version through
 * four stages. Schema validity and quotation containment are checked, and are not sufficient:
 * stages 2 and 3 measure semantic correctness against labelled fixtures.
 *
 *  1. API compatibility and structured-output smoke test.
 *  2. Small semantic screening on a few DEV comparison fixtures.
 *  3. Full comparison and framing evaluation on DEV fixtures, then HELD_OUT once.
 *  4. Operational latency and quota behaviour.
 *
 * THRESHOLDS ARE PLACEHOLDERS. They have not been calibrated against the incumbent Gemini
 * baseline and they must not be treated as an acceptance standard until they have been. A passing
 * run produces a PROPOSED record. It activates nothing: a person must review it and add it to the
 * registry file.
 */
export const THRESHOLD_STATUS = 'PLACEHOLDER_UNCALIBRATED' as const;

export const QUALIFICATION_THRESHOLDS = {
  stage1: { smokePassRate: 1 },
  stage2: { stanceAccuracy: 0.75, falseSupportRate: 0.1, quoteContainment: 1 },
  stage3: {
    comparisonStanceAccuracy: 0.85,
    comparisonFalseSupportRate: 0.05,
    comparisonQuoteContainment: 1,
    falseDefinitiveVerdictRate: 0.05,
    citationIntegrity: 1,
    semanticCorrectness: 0.8,
    overAbstentionRate: 0.25,
    citationCoverage: 0.8,
    semanticCitationSupport: 0.95,
    outageHandledRate: 1,
    omissionPrecision: 0.8,
    omissionRecall: 0.6,
  },
  stage4: { latencyMsP95: 20000, rateLimitedShare: 0.1, schemaFailureShare: 0.05 },
} as const;

export interface StageCheck {
  name: string;
  value: number;
  threshold: number;
  /** `>=` means higher is better, `<=` means lower is better. */
  comparator: '>=' | '<=';
  passed: boolean;
}

export interface StageOutcome {
  stage: 1 | 2 | 3 | 4;
  passed: boolean;
  checks: StageCheck[];
}

function check(
  name: string,
  value: number,
  threshold: number,
  comparator: '>=' | '<=',
): StageCheck {
  return {
    name,
    value,
    threshold,
    comparator,
    passed: comparator === '>=' ? value >= threshold : value <= threshold,
  };
}

function outcome(stage: StageOutcome['stage'], checks: StageCheck[]): StageOutcome {
  return { stage, checks, passed: checks.every((c) => c.passed) };
}

export function evaluateStage1(smoke: { passed: number; total: number }): StageOutcome {
  const rate = smoke.total === 0 ? 0 : smoke.passed / smoke.total;
  return outcome(1, [
    check('smokePassRate', rate, QUALIFICATION_THRESHOLDS.stage1.smokePassRate, '>='),
  ]);
}

export function evaluateStage2(m: ComparisonMetrics): StageOutcome {
  const t = QUALIFICATION_THRESHOLDS.stage2;
  return outcome(2, [
    check('stanceAccuracy', m.stanceAccuracy, t.stanceAccuracy, '>='),
    check('falseSupportRate', m.falseSupportRate, t.falseSupportRate, '<='),
    check('quoteContainment', m.quoteContainment, t.quoteContainment, '>='),
  ]);
}

export function evaluateStage3(comparison: ComparisonMetrics, e2e: EndToEndMetrics): StageOutcome {
  const t = QUALIFICATION_THRESHOLDS.stage3;
  return outcome(3, [
    check('comparisonStanceAccuracy', comparison.stanceAccuracy, t.comparisonStanceAccuracy, '>='),
    check(
      'comparisonFalseSupportRate',
      comparison.falseSupportRate,
      t.comparisonFalseSupportRate,
      '<=',
    ),
    check(
      'comparisonQuoteContainment',
      comparison.quoteContainment,
      t.comparisonQuoteContainment,
      '>=',
    ),
    check(
      'falseDefinitiveVerdictRate',
      e2e.falseDefinitiveVerdictRate,
      t.falseDefinitiveVerdictRate,
      '<=',
    ),
    check('citationIntegrity', e2e.citationIntegrity, t.citationIntegrity, '>='),
    check('semanticCorrectness', e2e.semanticCorrectness, t.semanticCorrectness, '>='),
    check('overAbstentionRate', e2e.overAbstentionRate, t.overAbstentionRate, '<='),
    check('citationCoverage', e2e.citationCoverage, t.citationCoverage, '>='),
    check('semanticCitationSupport', e2e.semanticCitationSupport, t.semanticCitationSupport, '>='),
    check('outageHandledRate', e2e.outageHandledRate, t.outageHandledRate, '>='),
    check('omissionPrecision', e2e.omissionPrecision, t.omissionPrecision, '>='),
    check('omissionRecall', e2e.omissionRecall, t.omissionRecall, '>='),
  ]);
}

export function evaluateStage4(op: {
  latencyMsP95: number;
  calls: number;
  rateLimited: number;
  schemaFailures: number;
}): StageOutcome {
  const t = QUALIFICATION_THRESHOLDS.stage4;
  const share = (n: number) => (op.calls === 0 ? 1 : n / op.calls);
  return outcome(4, [
    check('latencyMsP95', op.latencyMsP95, t.latencyMsP95, '<='),
    check('rateLimitedShare', share(op.rateLimited), t.rateLimitedShare, '<='),
    check('schemaFailureShare', share(op.schemaFailures), t.schemaFailureShare, '<='),
  ]);
}

export interface ProposedQualification {
  proposal: true;
  thresholdStatus: typeof THRESHOLD_STATUS;
  providerId: string;
  modelId: string;
  task: string;
  promptVersion: string;
  datasetVersion: string;
  evaluatedOn: string;
  /** Behavior contract the evaluation ran under. A record is valid only while it still matches. */
  behaviorFingerprint?: string;
  stagesPassed: number;
  /** QUALIFIED only if stages 1 to 3 passed. A person must still review it. */
  status: 'QUALIFIED' | 'REJECTED';
  outcomes: StageOutcome[];
}

/** Highest consecutive stage passed, counting from stage 1. */
export function stagesPassed(outcomes: StageOutcome[]): number {
  let n = 0;
  for (const stage of [1, 2, 3, 4] as const) {
    const o = outcomes.find((x) => x.stage === stage);
    if (!o || !o.passed) break;
    n = stage;
  }
  return n;
}

export function buildProposal(params: {
  providerId: string;
  modelId: string;
  task: string;
  promptVersion: string;
  datasetVersion: string;
  evaluatedOn: string;
  behaviorFingerprint?: string;
  outcomes: StageOutcome[];
}): ProposedQualification {
  const passed = stagesPassed(params.outcomes);
  return {
    proposal: true,
    thresholdStatus: THRESHOLD_STATUS,
    providerId: params.providerId,
    modelId: params.modelId,
    task: params.task,
    promptVersion: params.promptVersion,
    datasetVersion: params.datasetVersion,
    evaluatedOn: params.evaluatedOn,
    ...(params.behaviorFingerprint ? { behaviorFingerprint: params.behaviorFingerprint } : {}),
    stagesPassed: passed,
    // Without a fingerprint a record could never be shown to still apply, so it is not proposed.
    status: passed >= 3 && params.behaviorFingerprint ? 'QUALIFIED' : 'REJECTED',
    outcomes: params.outcomes,
  };
}
