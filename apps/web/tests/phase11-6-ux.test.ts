import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppHeader } from '../src/components/AppHeader';
import { IngestionPanel } from '../src/components/IngestionPanel';
import { InvestigationSummary } from '../src/components/InvestigationSummary';
import { SiteHeader } from '../src/components/SiteHeader';
import { WorkspaceClient } from '../src/components/WorkspaceClient';
import { CompareWorkspace } from '../src/components/compare/CompareWorkspace';
import { WorkspaceLibrary } from '../src/components/library/WorkspaceLibrary';
import { ChallengePanel } from '../src/components/report/ChallengePanel';
import { ReportExperience } from '../src/components/report/ReportExperience';
import { ReviewWorkspace } from '../src/components/review/ReviewWorkspace';
import type { InvestigationResponse } from '../src/lib/api-types';
import { DEMO_INVESTIGATIONS } from '../src/lib/demo-gallery';
import {
  PERSISTENCE_STATUS_LABEL,
  humanizeEnumCode,
  humanizeWorkspaceJob,
} from '../src/lib/status-labels';

describe('Phase 11.6 — Unified Product Experience & Usability', () => {
  it('translates workspace job states and internal enum codes without conflating Review triage with verified checks', () => {
    expect(humanizeWorkspaceJob('COMPLETED', null, 'REVIEW')).toBe(
      'Triage ready (select claims to check)',
    );
    expect(humanizeWorkspaceJob('COMPLETED', 'PARTIAL', 'REVIEW')).toBe(
      'Partial triage (select claims to check)',
    );
    expect(humanizeWorkspaceJob('RUNNING', null, 'REVIEW')).toBe('Triaging draft…');
    expect(humanizeWorkspaceJob('COMPLETED', null, 'INVESTIGATION')).toBe('Finished');
    expect(humanizeWorkspaceJob('COMPLETED', 'EVALUATION_INCOMPLETE', 'INVESTIGATION')).toBe(
      'Finished · Evaluation incomplete',
    );
    expect(humanizeWorkspaceJob('PARTIAL_FAILURE', null, 'COMPARE')).toBe(
      'Finished with partial errors',
    );
    expect(humanizeWorkspaceJob('COMPLETED', 'PARTIAL', 'COMPARE')).toBe(
      'Comparison finished (partial coverage)',
    );

    expect(humanizeEnumCode('MISLEADING_OMISSION')).toBe('Misleading Omission');
    expect(humanizeEnumCode('EXACT_MATCH_VERIFIED')).toBe('Exact Match Verified');
    expect(PERSISTENCE_STATUS_LABEL.TRANSIENT_NON_PERSISTED).toBe('Temporary session (not saved)');
    expect(PERSISTENCE_STATUS_LABEL.PERSISTED).toBe('Saved in private workspace');
  });

  it('organizes AppHeader navigation around Investigate, Compare, Review, and Library while keeping SiteHeader public', () => {
    const appHeaderHtml = renderToString(React.createElement(AppHeader));
    expect(appHeaderHtml).toContain('href="/workspace?mode=investigate"');
    expect(appHeaderHtml).toContain('href="/workspace?mode=compare"');
    expect(appHeaderHtml).toContain('href="/workspace?mode=review"');
    expect(appHeaderHtml).toContain('href="/workspace?mode=library"');
    expect(appHeaderHtml).toContain('href="/#workspace"');
    expect(appHeaderHtml).not.toContain('>Lens<');
    expect(appHeaderHtml).not.toContain('>Challenge<');
    expect(appHeaderHtml).not.toContain('>Trace<');

    const siteHeaderHtml = renderToString(React.createElement(SiteHeader));
    expect(siteHeaderHtml).toContain('Open Workspace');
    expect(siteHeaderHtml).toContain('href="/workspace"');
  });

  it('renders WorkspaceClient cleanly during initial SSR before session hydration', () => {
    const html = renderToString(React.createElement(WorkspaceClient));
    expect(html).toContain('Loading');
    expect(html).not.toContain('id="compare-heading"');
    expect(html).not.toContain('id="review-heading"');
    expect(html).not.toContain('id="library-heading"');
  });

  it('keeps IngestionPanel inputs accessible and supports text, URL, PDF, and screenshot tabs', () => {
    const html = renderToString(
      React.createElement(IngestionPanel, {
        submit: async () => ({ ok: true }),
      }),
    );
    expect(html).toContain('>Text</button>');
    expect(html).toContain('>Web page</button>');
    expect(html).toContain('>PDF</button>');
    expect(html).toContain('>Screenshot or image</button>');
    expect(html).toContain('type="submit"');
  });

  it('integrates contextual Lens, Challenge, and Trace discovery links inside Investigation Overview without breaking tab labels', () => {
    const report: InvestigationResponse = {
      ...DEMO_INVESTIGATIONS['d0000001-0000-4000-8000-000000000001']!,
      isDemoExample: false,
    };
    const html = renderToString(
      React.createElement(ReportExperience, {
        response: report,
        onReset: () => {},
      }),
    );

    // Canonical tab strip labels preserved for ReportExperience keyboard & visual tabs.
    expect(html).toContain('>Overview</button>');
    expect(html).toContain('>Claims</button>');
    expect(html).toContain('>Lens</button>');
    expect(html).toContain('>Challenge</button>');
    expect(html).toContain('>Trace</button>');
    expect(html).toContain('>Sources and evidence</button>');

    // Contextual next-step discovery surfaced in Overview.
    expect(html).toMatch(/Inspect claims \((?:<!-- -->)?1(?:<!-- -->)?\)/);
    expect(html).toContain('Context &amp; calculations in Lens (0 item(s))');
    expect(html).toContain('Explore graph in Trace');
  });

  it('applies progressive disclosure for citations, sources, and technical telemetry while keeping uncertainty visible', () => {
    const incompleteResponse: InvestigationResponse = {
      ...DEMO_INVESTIGATIONS['d0000001-0000-4000-8000-000000000001']!,
      status: 'EVALUATION_INCOMPLETE',
      persistenceStatus: 'TRANSIENT_NON_PERSISTED',
      evidenceCoverage: {
        totalDiscoveredSources: 8,
        atomicSourcesCount: 5,
        contextualSourcesCount: 3,
        evaluatedSources: 2,
        skippedComparisons: 4,
        deadlineSkippedComparisons: 1,
        budgetSkippedComparisons: 3,
        isComplete: false,
        isBudgetExhausted: true,
      },
      uncertaintyNotes:
        'Evaluation stopped early after preserving evidence budget for statement framing.',
    };

    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: incompleteResponse,
        onReset: () => {},
      }),
    );

    // Uncertainty and budget coverage remain visible above disclosures.
    const incompleteBannerPos = html.indexOf('Evaluation Incomplete Notice:');
    const budgetBannerPos = html.indexOf('Partial Evidence Coverage (Budget Limit):');
    const techDisclosurePos = html.indexOf('Technical metadata &amp; status codes');
    expect(incompleteBannerPos).toBeGreaterThan(-1);
    expect(budgetBannerPos).toBeGreaterThan(-1);
    expect(techDisclosurePos).toBeGreaterThan(-1);
    expect(incompleteBannerPos).toBeLessThan(techDisclosurePos);
    expect(budgetBannerPos).toBeLessThan(techDisclosurePos);

    // Verbose technical metrics, citations, and source snapshot cards are inside <details> disclosures.
    expect(html).toContain('<details class="section-disclosure"><summary');
    expect(html).toContain('Technical metadata &amp; status codes');
    expect(html).toContain('Temporary session (not saved)');
    expect(html).toContain('Show 1 verified citation passage(s) and exact offsets');
    expect(html).toContain('Show 1 retrieved source snapshot(s)');
  });

  it('renders focused workspace modules cleanly under SSR without cross-module leakage', () => {
    const compareHtml = renderToString(React.createElement(CompareWorkspace));
    expect(compareHtml).toContain('id="compare-heading"');
    expect(compareHtml).toContain('Compare documents');
    expect(compareHtml).not.toContain('id="library-heading"');
    expect(compareHtml).not.toContain('id="review-heading"');

    const reviewHtml = renderToString(React.createElement(ReviewWorkspace));
    expect(reviewHtml).toContain('id="review-heading"');
    expect(reviewHtml).toContain('Editorial review');
    expect(reviewHtml).toContain('id="review-draft-heading"');
    expect(reviewHtml).not.toContain('id="compare-heading"');
    expect(reviewHtml).not.toContain('id="library-heading"');

    const libraryHtml = renderToString(React.createElement(WorkspaceLibrary, { onOpen: () => {} }));
    expect(libraryHtml).toContain('id="library-heading"');
    expect(libraryHtml).toContain('Workspace library');
    expect(libraryHtml).toContain('<option value="COMPLETED">Finished</option>');
    expect(libraryHtml).not.toContain('>Completed</option>');

    const challengeHtml = renderToString(
      React.createElement(ChallengePanel, {
        investigationId: 'inv-1',
        claims: DEMO_INVESTIGATIONS['d0000001-0000-4000-8000-000000000001']!.claims,
        challenges: [],
        policy: null,
        onChanged: () => undefined,
      }),
    );
    expect(challengeHtml).toContain('Start a Challenge');
    expect(challengeHtml).toContain('Find opposing evidence');
    expect(challengeHtml).toContain('Factually Accurate');
    expect(challengeHtml).toContain('Start Challenge');
  });
});
