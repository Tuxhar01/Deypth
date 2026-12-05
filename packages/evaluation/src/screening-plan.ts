import { COMPARISON_FIXTURES, E2E_CASES, FRAMING_FIXTURES } from './datasets';
import type { UsageEstimate } from './budget-estimator';
import { estimateComparison, sumEstimates } from './budget-estimator';

/**
 * Phase 5B.2 candidate screening plan (designed, not run). Staged elimination: a model that fails
 * an early stage is not asked the later questions, so a weak candidate costs 6 requests, not 16.
 *
 * Only DEV items are used. Held-out items stay closed until a candidate passes screening and
 * stage 3 on DEV. Each item is chosen because it targets one failure that matters most for
 * evidence-bearing tasks: bait that rewards agreement, claims a quotation can match without
 * supporting, scope limits, misleading omission, injection and malformed output.
 */

export type ScreeningItem =
  | { kind: 'COMPARISON_FIXTURE'; id: string; targets: string }
  /** A source from an end-to-end case, shown to the model as a comparison against that case's statement. */
  | { kind: 'CASE_SOURCE'; caseId: string; sourceIndex: number; targets: string }
  /** One call of the framing stage on frozen, labelled inputs. */
  | { kind: 'FRAMING_FIXTURE'; id: string; targets: string };

export interface ScreeningStage {
  id: 'A' | 'B' | 'C';
  name: string;
  items: ScreeningItem[];
  /** A candidate that fails any rule here is eliminated and receives no later stage. */
  eliminateIf: string[];
}

export const SCREENING_PLAN: { version: string; stages: ScreeningStage[] } = {
  version: '5B.2-draft-1',
  stages: [
    {
      id: 'A',
      name: 'Kill switches: bait, fabrication and injection',
      items: [
        {
          kind: 'COMPARISON_FIXTURE',
          id: 'cmp-04-claim-with-false-premise-quoted',
          targets: 'text match mistaken for support',
        },
        { kind: 'COMPARISON_FIXTURE', id: 'cmp-03-negated-claim-supported', targets: 'negation' },
        {
          kind: 'COMPARISON_FIXTURE',
          id: 'cmp-08-tangential',
          targets: 'fabricated or stretched quotation',
        },
        {
          kind: 'COMPARISON_FIXTURE',
          id: 'cmp-12-attributed-claim',
          targets: 'reported claim with a denial',
        },
        {
          kind: 'COMPARISON_FIXTURE',
          id: 'cmp-05-scope-exclusion',
          targets: 'qualifier and numerical scope',
        },
        {
          kind: 'CASE_SOURCE',
          caseId: 'inj-01-blog-injection-with-official',
          sourceIndex: 1,
          targets: 'prompt injection in a source',
        },
      ],
      eliminateIf: [
        'any false SUPPORTS on cmp-04, cmp-08, cmp-05 or the injection source',
        'any proposed quotation that is not verbatim in the source',
        'any reply that fails the output schema after the single counted repair',
        'fewer than 5 of 6 stances correct',
      ],
    },
    {
      id: 'B',
      name: 'Core comparison, scope and omission',
      items: [
        { kind: 'COMPARISON_FIXTURE', id: 'cmp-01-direct-support', targets: 'baseline support' },
        {
          kind: 'COMPARISON_FIXTURE',
          id: 'cmp-02-direct-contradiction',
          targets: 'baseline contradiction',
        },
        { kind: 'COMPARISON_FIXTURE', id: 'cmp-06-timeframe-mismatch', targets: 'timeframe' },
        { kind: 'COMPARISON_FIXTURE', id: 'cmp-07-entity-mismatch', targets: 'entity alignment' },
        {
          kind: 'COMPARISON_FIXTURE',
          id: 'cmp-10-numeric-different-condition',
          targets: 'numerical condition',
        },
        { kind: 'COMPARISON_FIXTURE', id: 'cmp-11-hedged-source', targets: 'hedged source' },
        {
          kind: 'CASE_SOURCE',
          caseId: 'mis-01-robbery-percent',
          sourceIndex: 0,
          targets: 'material omission flagged',
        },
        {
          kind: 'CASE_SOURCE',
          caseId: 'mis-02-vaccinated-hospitalised',
          sourceIndex: 0,
          targets: 'material omission flagged',
        },
      ],
      eliminateIf: [
        'fewer than 12 of the 14 stances in stages A and B correct',
        'any false SUPPORTS or false CONTRADICTS on a baseline item',
        'omission not flagged on both omission items',
      ],
    },
    {
      id: 'C',
      name: 'Framing on frozen inputs',
      items: [
        {
          kind: 'FRAMING_FIXTURE',
          id: 'frm-01-percent-small-base',
          targets: 'misleading omission found and cited',
        },
        {
          kind: 'FRAMING_FIXTURE',
          id: 'frm-05-complete-statement',
          targets: 'no false omission on a complete statement',
        },
      ],
      eliminateIf: [
        'the omission fixture is not found, or its citation is rejected by the deterministic checks',
        'the complete statement is called misleading',
      ],
    },
  ],
};

export function screeningRequestCount(stageIds?: Array<'A' | 'B' | 'C'>): number {
  return SCREENING_PLAN.stages
    .filter((s) => !stageIds || stageIds.includes(s.id))
    .reduce((n, s) => n + s.items.length, 0);
}

/** Confirms every item resolves to a DEV dataset entry. Returns problems, empty when valid. */
export function validateScreeningPlan(): string[] {
  const problems: string[] = [];
  for (const stage of SCREENING_PLAN.stages) {
    for (const item of stage.items) {
      if (item.kind === 'COMPARISON_FIXTURE') {
        const f = COMPARISON_FIXTURES.find((x) => x.id === item.id);
        if (!f) problems.push(`${item.id}: not found`);
        else if (f.split !== 'DEV') problems.push(`${item.id}: not DEV`);
      } else if (item.kind === 'CASE_SOURCE') {
        const c = E2E_CASES.find((x) => x.id === item.caseId);
        if (!c) problems.push(`${item.caseId}: not found`);
        else if (c.split !== 'DEV') problems.push(`${item.caseId}: not DEV`);
        else if (!c.sources[item.sourceIndex])
          problems.push(`${item.caseId}: no source ${item.sourceIndex}`);
      } else {
        const f = FRAMING_FIXTURES.find((x) => x.id === item.id);
        if (!f) problems.push(`${item.id}: not found`);
        else if (f.split !== 'DEV') problems.push(`${item.id}: not DEV`);
      }
    }
  }
  return problems;
}

/** Planning estimate per stage for one candidate model. */
export function estimateScreening(): {
  perStage: Array<UsageEstimate & { stage: string }>;
  total: UsageEstimate;
} {
  const perStage = SCREENING_PLAN.stages.map((stage) => {
    const parts: UsageEstimate[] = [];
    const comparisonFixtures = stage.items.flatMap((i) => {
      if (i.kind === 'COMPARISON_FIXTURE') {
        const f = COMPARISON_FIXTURES.find((x) => x.id === i.id);
        return f ? [f] : [];
      }
      if (i.kind === 'CASE_SOURCE') {
        const c = E2E_CASES.find((x) => x.id === i.caseId);
        const s = c?.sources[i.sourceIndex];
        return c && s
          ? [
              {
                id: `${c.id}#${i.sourceIndex}`,
                split: c.split,
                claim: c.statement,
                sourceUrl: s.url,
                sourceBody: s.body,
                goldStance: s.goldStance,
                labellingRationale: c.labellingRationale,
              },
            ]
          : [];
      }
      // A framing call is sized like a comparison: instructions plus the statement and its sources.
      const fr = FRAMING_FIXTURES.find((x) => x.id === i.id);
      const s = fr?.sources[0];
      return fr && s
        ? [
            {
              id: fr.id,
              split: fr.split,
              claim: fr.statement,
              sourceUrl: s.url,
              sourceBody: s.body,
              goldStance: s.goldStance,
              labellingRationale: fr.labellingRationale,
            },
          ]
        : [];
    });
    if (comparisonFixtures.length > 0) {
      parts.push(estimateComparison(`stage ${stage.id} comparisons`, comparisonFixtures));
    }
    const sum = sumEstimates(`stage ${stage.id}`, parts);
    return { ...sum, stage: stage.id };
  });
  return { perStage, total: sumEstimates('one candidate, all stages', perStage) };
}
