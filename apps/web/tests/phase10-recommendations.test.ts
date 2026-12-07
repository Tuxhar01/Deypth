import { describe, expect, it } from 'vitest';
import type { LensAnalysis, LensFinding, ReviewClaim } from '@ghostwriter/core';
import type { InvestigationResponse } from '../src/lib/api-types';
import { assessmentsFor, recommendationsFor } from '../src/lib/review-recommendations';
import { reviewSummaryLines, type ReviewView } from '../src/lib/review-format';

const INV = '00000000-0000-4000-8000-0000000000a1';
const C1 = '00000000-0000-4000-8000-0000000000c1';
const S1 = '00000000-0000-4000-8000-0000000000d1';
const CIT = '00000000-0000-4000-8000-0000000000e1';

const claim: ReviewClaim = {
  id: 'rc-1',
  segmentIndex: 0,
  text: 'Unemployment fell to 4% in 2024.',
  span: {
    scopeStart: 0,
    scopeEnd: 32,
    quote: 'Unemployment fell to 4% in 2024.',
    quoteSha256: 'a'.repeat(64),
  },
  regions: [],
  modality: 'FACTUAL',
  priority: { score: 4, reasons: ['STATISTIC', 'NAMED_ENTITY_OR_DATE'] },
  selectable: true,
  suggestedForCheck: true,
};

function report(
  factualStatus: string,
  opts: { complete?: boolean; uncertainty?: Array<{ code: string; message: string }> } = {},
): InvestigationResponse {
  return {
    claims: [
      {
        id: C1,
        claimText: claim.text,
        factualStatus,
        framingStatus: 'UNDETERMINED',
        inputRegions: [{ blockId: 'blk-1' }],
        ...(opts.uncertainty ? { uncertaintyReasons: opts.uncertainty } : {}),
      },
    ],
    sources: [{ id: S1, url: 'https://stats.example.gov/a', title: 'Statistics office' }],
    citations: [
      {
        id: CIT,
        claimId: C1,
        sourceId: S1,
        sourceUrl: 'https://stats.example.gov/a',
        sourceTitle: 'Statistics office',
        quotation: 'Unemployment was 6% in 2024.',
        stance: factualStatus === 'FACTUALLY_ACCURATE' ? 'SUPPORTS' : 'CONTRADICTS',
        verdictRole: 'ESTABLISHED_VERDICT',
      },
    ],
    evidenceCoverage: { isComplete: opts.complete ?? true },
  } as unknown as InvestigationResponse;
}

const finding = (over: Partial<LensFinding>): LensFinding =>
  ({
    id: 'lf-0123456789abcdef',
    category: 'MISSING_DENOMINATOR',
    status: 'ESTABLISHED',
    basis: 'VERIFIED_FRAMING',
    epistemic: 'OBSERVED',
    claimIds: [C1],
    statementSpans: [],
    explanation: 'The figure lacks its base.',
    evidence: [],
    computationIds: [],
    uncertainty: [],
    ...over,
  }) as LensFinding;

const lens = (findings: LensFinding[] = []): LensAnalysis =>
  ({ findings, computations: [], quantities: [] }) as unknown as LensAnalysis;

const run = (r: InvestigationResponse, l = lens()) => {
  const a = assessmentsFor('rc-1', INV, { 'blk-1': 'rc-1' }, r, l);
  return recommendationsFor(claim, a, r, l, new Map());
};

describe('Editorial recommendations', () => {
  it('a contradicted claim gets an evidence-linked correction instruction, never invented wording', () => {
    const recs = run(report('FACTUALLY_INACCURATE'));
    expect(recs).toHaveLength(1);
    const r = recs[0]!;
    expect(r.kind).toBe('CORRECT_CONTRADICTED_ASSERTION');
    expect(r.passage.quote).toBe(claim.span!.quote);
    expect(r.investigationId).toBe(INV);
    expect(r.evidence.map((e) => e.evidenceId)).toEqual([CIT]);
    expect(r.suggestedWording).toBeUndefined();
    expect(r.state).toBe('PENDING');
    expect(r.id).toMatch(/^rr-[a-f0-9]{16}$/);
  });

  it('only claims located in the check block are assessed', () => {
    const r = report('FACTUALLY_INACCURATE');
    expect(assessmentsFor('rc-2', INV, { 'blk-1': 'rc-1' }, r, lens())).toHaveLength(0);
  });

  it('suggested wording comes only from an established, evidence-grounded Lens clarification', () => {
    const grounded = finding({
      clarification: 'Unemployment fell to 4% of the labour force in 2024.',
      evidence: [
        {
          sourceId: S1,
          citationId: CIT,
          quotation: 'Unemployment was 6% in 2024.',
          startOffset: 0,
          endOffset: 10,
          containmentVerified: true,
        },
      ],
    });
    const withEvidence = run(report('FACTUALLY_ACCURATE'), lens([grounded])).find(
      (x) => x.kind === 'ADD_QUALIFICATION_OR_CONTEXT',
    )!;
    expect(withEvidence.suggestedWording).toBe(grounded.clarification);
    expect(withEvidence.suggestionBasis).toBe('LENS_ESTABLISHED_CLARIFICATION');
    expect(withEvidence.lensFindingIds).toEqual([grounded.id]);
    // The same clarification without evidence is not used.
    const ungrounded = run(
      report('FACTUALLY_ACCURATE'),
      lens([finding({ clarification: 'Invented wording.' })]),
    ).find((x) => x.kind === 'ADD_QUALIFICATION_OR_CONTEXT')!;
    expect(ungrounded.suggestedWording).toBeUndefined();
    // An unresolved question is never a recommendation.
    const questions = run(
      report('FACTUALLY_ACCURATE'),
      lens([finding({ status: 'UNRESOLVED_QUESTION', clarification: 'x' })]),
    );
    expect(questions.map((x) => x.kind)).toEqual(['ADD_SUPPORTING_EVIDENCE']);
  });

  it('numerical findings ask for scope clarification, grounded only by a computation', () => {
    const recs = run(
      report('FACTUALLY_ACCURATE'),
      lens([finding({ basis: 'NUMERICAL_COMPUTATION', clarification: 'State the base.' })]),
    );
    const n = recs.find((x) => x.kind === 'CLARIFY_NUMERICAL_SCOPE')!;
    expect(n.suggestedWording).toBeUndefined();
  });

  it('unverifiable claims: reconsider only after a complete evaluation, otherwise investigate', () => {
    expect(run(report('UNVERIFIABLE'))[0]!.kind).toBe('RECONSIDER_UNSUPPORTED_CLAIM');
    expect(run(report('UNVERIFIABLE', { complete: false }))[0]!.kind).toBe(
      'INVESTIGATE_UNRESOLVED_ASSERTION',
    );
    const notEvaluated = run(
      report('UNVERIFIABLE', {
        uncertainty: [
          { code: 'EVIDENCE_NOT_EVALUATED_BUDGET', message: 'Not evaluated (budget).' },
        ],
      }),
    )[0]!;
    expect(notEvaluated.kind).toBe('INVESTIGATE_UNRESOLVED_ASSERTION');
    expect(notEvaluated.uncertainty).toContain('Not evaluated (budget).');
    const incomplete = run(report('FACTUALLY_INACCURATE', { complete: false }))[0]!;
    expect(incomplete.uncertainty.join(' ')).toMatch(/did not evaluate all of its evidence/);
  });

  it('conflicting evidence is an unresolved assertion, not a correction', () => {
    const recs = run(
      report('PARTIALLY_ACCURATE', {
        uncertainty: [{ code: 'CONFLICTING_EVIDENCE', message: 'Sources disagree.' }],
      }),
    );
    expect(recs[0]!.kind).toBe('INVESTIGATE_UNRESOLVED_ASSERTION');
  });

  it('the clipboard summary never calls the draft safe and keeps unchecked claims visible', () => {
    const recs = run(report('FACTUALLY_INACCURATE'));
    const view = {
      claims: [{ claim, selected: false, status: 'NOT_SELECTED', assessments: [] }],
      checks: [],
      recommendations: recs,
      counts: {
        extracted: 1,
        listed: 1,
        selected: 0,
        checked: 0,
        checkIncomplete: 0,
        awaitingCheck: 0,
        notSelected: 1,
        unlocated: 0,
      },
      checklist: [],
      coverageStatement:
        '0 of 1 listed claim(s) were checked. Checked claims passing does not make the draft accurate or ready to publish.',
    } as ReviewView;
    const text = reviewSummaryLines(
      { coverage: { charactersSelected: 32, segmentsTotal: 1, limitations: ['x'] } } as never,
      view,
    ).join('\n');
    expect(text).toContain('Extracted, not selected (unchecked)');
    expect(text).toContain(`Evidence [${CIT}]`);
    expect(text).not.toMatch(/\b(safe|publication-ready|verified draft)\b/i);
  });
});
