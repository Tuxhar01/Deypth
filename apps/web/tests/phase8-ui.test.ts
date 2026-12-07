import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  buildTraceGraph,
  DEFAULT_CHALLENGE_LIMITS,
  LENS_CATEGORY_SUPPORT,
  lensCapabilities,
  type ChallengeResult,
  type LensAnalysis,
} from '@ghostwriter/core';
import { buildLensAnalysis } from '@ghostwriter/pipeline';
import { formatInvestigationSummaryText } from '../src/components/InvestigationSummary';
import { ChallengePanel, ChallengeResultView } from '../src/components/report/ChallengePanel';
import { LensPanel } from '../src/components/report/LensPanel';
import { ReportExperience } from '../src/components/report/ReportExperience';
import { TraceView } from '../src/components/report/TraceView';
import { challengeLines, lensCapabilityGroups, lensLines } from '../src/lib/analysis-format';
import { DEMO_INVESTIGATIONS } from '../src/lib/demo-gallery';
import type { InvestigationResponse } from '../src/lib/api-types';

const text = (html: string) => html.replace(/<!-- -->/g, '');
const demo = Object.values(DEMO_INVESTIGATIONS)[0]! as InvestigationResponse;

function lensFor(statement: string): LensAnalysis {
  return buildLensAnalysis({
    statement,
    claims: demo.claims,
    sources: demo.sources,
    ...(demo.statementFraming ? { statementFraming: demo.statementFraming } : {}),
  });
}

describe('Phase 8 report experience', () => {
  it('renders interconnected tabs over one report', () => {
    const html = text(
      renderToString(
        React.createElement(ReportExperience, { response: demo, onReset: () => undefined }),
      ),
    );
    for (const label of [
      'Overview',
      'Claims',
      'Lens',
      'Challenge',
      'Trace',
      'Sources and evidence',
    ]) {
      expect(html).toContain(`>${label}</button>`);
    }
    expect(html).toContain('role="tablist"');
    // The graph library is not part of the initial render.
    expect(html).not.toMatch(/react-flow/);
  });

  it('separates established findings from questions and never says nothing was omitted', () => {
    const lens = lensFor('Unemployment rose 2 percent, from 4% to 6%, because of the new policy.');
    const html = text(
      renderToString(React.createElement(LensPanel, { lens, sourceTitle: () => 'Source' })),
    );
    expect(html).toContain('Percentage versus percentage-point confusion');
    expect(html).toContain('Questions are prompts for the reader. They are not findings.');
    expect(html).toContain('Correlation presented as causation');
    const none = text(
      renderToString(React.createElement(LensPanel, { lens: null, sourceTitle: () => 'x' })),
    );
    expect(none).toContain('Lens is not available for this report');
  });

  it('discloses unsupported categories as not analyzed, in the UI and the clipboard alike', () => {
    const lens = lensFor('Unemployment rose 2 percent, from 4% to 6%, because of the new policy.');
    expect(lens.capabilities).toEqual(lensCapabilities());
    const html = text(
      renderToString(React.createElement(LensPanel, { lens, sourceTitle: () => 'Source' })),
    );
    const caps = html.slice(html.indexOf('data-testid="lens-capabilities"'));
    const groups = lensCapabilityGroups(lens);
    const notAnalyzed = groups.find((g) => g.key === 'notAnalyzed')!;
    const questionOnly = groups.find((g) => g.key === 'questionOnly')!;
    const establishable = groups.find((g) => g.key === 'establishable')!;
    expect(notAnalyzed.categories).toEqual([
      'Population or geographic scope mismatch',
      'Selective presentation of evidence',
      'Unsupported generalization',
      'Unrepresentative example',
      'Ambiguous definition or measurement',
    ]);
    expect(questionOnly.categories).toEqual([
      'Absolute versus relative change',
      'Nominal versus inflation-adjusted values',
      'Correlation presented as causation',
    ]);
    for (const g of groups) {
      expect(caps).toContain(g.heading);
      expect(caps).toContain(g.categories.join('; '));
    }
    // Every category appears in exactly one group.
    const all = groups.flatMap((g) => g.categories);
    expect(new Set(all).size).toBe(14);
    expect(establishable.categories).not.toContain('Ambiguous definition or measurement');

    const clip = formatInvestigationSummaryText({ ...demo, lens });
    expect(clip).toContain(
      `Lens Categories, ${notAnalyzed.heading}: ${notAnalyzed.categories.join('; ')}`,
    );
    for (const line of lensLines(lens)) expect(clip).toContain(line);

    // A Lens stored before capabilities were recorded falls back to the same groups.
    const legacy = { ...lens } as LensAnalysis;
    delete legacy.capabilities;
    expect(lensCapabilityGroups(legacy)).toEqual(groups);
  });

  it('the Lens builder never reports a finding or question in an unsupported category', () => {
    const statements = [
      'Unemployment rose 2 percent, from 4% to 6%, because of the new policy.',
      'Teacher pay rose from $40,000 in 2000 to $60,000 in 2024.',
      'Burglaries rose 40% last year.',
      demo.submittedText,
    ];
    for (const s of statements) {
      const lens = buildLensAnalysis({
        statement: s,
        claims: demo.claims,
        sources: demo.sources,
        ...(demo.statementFraming ? { statementFraming: demo.statementFraming } : {}),
        proposedGaps: (
          [
            'MISSING_QUALIFIERS',
            'OMITTED_TIME_PERIODS',
            'CHANGED_DENOMINATORS',
            'SELECTIVE_CROPPING',
            'MISSING_SURROUNDING_TEXT',
            'AMBIGUOUS_DEFINITION',
          ] as const
        ).map((category, i) => ({
          claimId: demo.claims[0]!.id,
          category,
          description: 'Proposed gap.',
          passage: {
            sourceId: demo.sources[0]!.id,
            spanId: `span-${i}`,
            exactText: 'Some verified text.',
            startOffset: 0,
            endOffset: 19,
            containmentVerified: true,
          },
        })),
      });
      for (const f of lens.findings) {
        expect(LENS_CATEGORY_SUPPORT[f.category], `${s} ${f.category}`).not.toBe('NOT_ANALYZED');
        if (f.status === 'ESTABLISHED') {
          expect(LENS_CATEGORY_SUPPORT[f.category], `${s} ${f.category}`).toBe('ESTABLISHABLE');
        }
      }
    }
  });

  it('Trace list view is keyboard-navigable and shows epistemic labels', () => {
    const graph = buildTraceGraph({ ...demo, lens: lensFor(demo.submittedText) });
    const html = text(
      renderToString(React.createElement(TraceView, { graph, submittedText: demo.submittedText })),
    );
    expect(html).toContain('aria-label="Evidence inspector"');
    expect(html).toContain('<button type="button"');
    expect(html).toContain('List view');
    expect(html).toContain('dashed lines are model judgements');
  });

  it('Challenge discloses its cost before it starts and is workspace-only', () => {
    const policy = {
      limits: DEFAULT_CHALLENGE_LIMITS,
      reservedModelRequests: 8,
      attemptsPerChallenge: { min: 1, max: 2 },
      dailyAttemptsUsed: 1,
      dailyAttemptLimit: 5,
      note: 'Counts against the same daily allowance.',
    };
    const html = text(
      renderToString(
        React.createElement(ChallengePanel, {
          investigationId: '11111111-1111-4111-8111-111111111111',
          claims: demo.claims,
          challenges: [],
          policy,
          onChanged: () => undefined,
        }),
      ),
    );
    expect(html).toContain('Cost before you start');
    expect(html).toContain('At most 4 searches in 2 rounds');
    expect(html).toContain('8 model requests reserved');
    const publicHtml = text(
      renderToString(
        React.createElement(ChallengePanel, {
          investigationId: null,
          claims: demo.claims,
          challenges: [],
          policy: null,
          onChanged: () => undefined,
        }),
      ),
    );
    expect(publicHtml).toContain(
      'Challenge is available for investigations saved in your private workspace',
    );
  });

  it('UI, clipboard and Challenge export keep the same distinctions', () => {
    const lens = lensFor('Unemployment rose 2 percent, from 4% to 6%.');
    const withLens = { ...demo, lens };
    const clip = formatInvestigationSummaryText(withLens);
    for (const line of lensLines(lens)) expect(clip).toContain(line);
    expect(clip).toContain('Lens Finding [Percentage versus percentage-point confusion; Computed]');

    const result = {
      version: 'challenge/1',
      challengeId: '30000000-0000-4000-8000-000000000001',
      parentInvestigationId: demo.investigationId,
      request: { claimId: demo.claims[0]!.id, mode: 'COUNTEREVIDENCE', target: 'CLAIM' },
      target: { claimId: demo.claims[0]!.id, claimText: demo.claims[0]!.claimText },
      originalAssessment: {
        factualStatus: 'FACTUALLY_ACCURATE',
        supportingSourceIds: [],
        contradictingSourceIds: [],
      },
      limits: DEFAULT_CHALLENGE_LIMITS,
      strategies: [],
      sources: [],
      passages: [],
      alternativeExplanations: [],
      dependenceSignals: [],
      outcome: 'CONFLICTING_ELIGIBLE_EVIDENCE',
      combinedPolicyOutcome: 'CONFLICTING',
      combinedPolicyReason: 'CONFLICTING_EVIDENCE',
      proposedAssessment: {
        factualStatus: 'UNVERIFIABLE',
        basis: 'Policy over all evidence.',
        establishingSourceIds: [],
      },
      unresolvedQuestions: [],
      uncertainty: [],
      coverage: {
        queriesRun: 2,
        roundsRun: 1,
        candidateUrls: 1,
        snapshotsReused: 0,
        snapshotsFetched: 1,
        comparisonsRun: 1,
        complete: true,
        limitations: [],
      },
      resources: {
        modelRequests: 1,
        searchRequests: 2,
        fetches: 1,
        reservedModelRequests: 8,
        durationMs: 5,
      },
      summary: 'Eligible evidence points both ways.',
      generatedAt: '2026-12-07T00:00:00.000Z',
    } as ChallengeResult;
    const html = text(
      renderToString(
        React.createElement(ChallengeResultView, { result, onClose: () => undefined }),
      ),
    );
    expect(html).toContain('Conflicting eligible evidence');
    expect(html).toContain('Original assessment (unchanged)');
    expect(html).toContain('Proposed assessment:');
    const lines = challengeLines(result).join('\n');
    expect(lines).toContain('Original Assessment (unchanged): FACTUALLY_ACCURATE');
    expect(lines).toContain(
      'Proposed Assessment (a proposal; the original result is unchanged): UNVERIFIABLE',
    );
  });
});
