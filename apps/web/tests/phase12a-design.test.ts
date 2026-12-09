import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import GlobalErrorPage from '../src/app/error';
import RootLayout, { metadata } from '../src/app/layout';
import NotFoundPage from '../src/app/not-found';
import WorkspaceLoading from '../src/app/workspace/loading';
import { AppHeader } from '../src/components/AppHeader';
import { DeypthLogo } from '../src/components/DeypthLogo';
import { SharedReportClient } from '../src/components/SharedReportClient';
import { SiteHeader } from '../src/components/SiteHeader';
import { ThemeToggle, resolveTheme } from '../src/components/ThemeToggle';
import { LensPanel } from '../src/components/report/LensPanel';
import { IngestionPanel } from '../src/components/IngestionPanel';
import { humanizePipelineStage } from '../src/lib/status-labels';

describe('Phase 12A — Design System, Theme Tokens & Unified Product UI', () => {
  it('defines the exact light and dark Editorial Ledger palette tokens cleanly in editorial.css', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/app/editorial.css'), 'utf8');
    expect(css).toContain('#f6f1e7');
    expect(css).toContain('#fffdf8');
    expect(css).toContain('#1f2421');
    expect(css).toContain('#1f4d3a');
    expect(css).toContain('#9a4e1f');
    expect(css).toContain('#121614');
    expect(css).toContain('#ece8df');
    expect(css).toContain('#5fae8a');
    expect(css).toContain('#e08a55');
    expect(css).toContain('--font-serif');
    expect(css).toContain('--font-sans');
    expect(css).toContain('--font-mono');
  });

  it('resolves theme preferences cleanly and embeds the synchronous zero-flash script in RootLayout', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');

    const toggleHtml = renderToString(React.createElement(ThemeToggle));
    expect(toggleHtml).toContain('theme-toggle-btn');
    expect(toggleHtml).toContain('data-theme-mode=');

    const layoutHtml = renderToString(
      React.createElement(RootLayout, { children: React.createElement('main', null, 'Body') }),
    );
    expect(layoutHtml).toContain('deypth_theme');
    expect(layoutHtml).toContain('prefers-color-scheme: dark');
    expect(String(metadata.title)).toContain('Beyond what is said.');
    expect(String(metadata.description)).toContain('Evidence & Narrative Intelligence Platform');

    const appHeader = renderToString(React.createElement(AppHeader, { current: 'workspace' }));
    const siteHeader = renderToString(React.createElement(SiteHeader));
    expect(appHeader).toContain('theme-toggle-btn');
    expect(siteHeader).toContain('theme-toggle-btn');
  });

  it('retains the existing Deypth logo mark and applies updated brand tagline', () => {
    const html = renderToString(React.createElement(DeypthLogo, { showTagline: true }));
    expect(html).toContain('deypth-brand-lockup');
    expect(html).toContain('deypth-symbol-img');
    expect(html).toContain('/brand/deypth-symbol-tight.png');
    expect(html).toContain('Beyond what is said.');
  });

  it('styles 404, error recovery, loading skeleton, and shared report shells cleanly', () => {
    const notFound = renderToString(React.createElement(NotFoundPage));
    expect(notFound).toContain('Page not found');
    expect(notFound).toContain('Open workspace');
    expect(notFound).toContain('auth-shell');

    const errorHtml = renderToString(
      React.createElement(GlobalErrorPage, {
        error: new Error('Temporary failure'),
        reset: () => {},
      }),
    );
    expect(errorHtml).toContain('Something went wrong');
    expect(errorHtml).toContain('Try again');
    expect(errorHtml).toContain('Temporary failure');

    const loadingHtml = renderToString(React.createElement(WorkspaceLoading));
    expect(loadingHtml).toContain('skeleton-stack');
    expect(loadingHtml).toContain('Loading workspace');

    const sharedHtml = renderToString(React.createElement(SharedReportClient));
    expect(sharedHtml).toContain('skeleton-stack');
    expect(sharedHtml).toContain('Loading shared report');
  });

  it('renders visually distinct Lens sections for findings, questions, computations, and capabilities', () => {
    const html = renderToString(
      React.createElement(LensPanel, {
        lens: {
          version: 'lens/1',
          status: 'COMPLETED',
          notice: 'Sample Lens analysis notice.',
          framing: {
            evaluated: true,
            verified: true,
            classification: 'MISLEADING_OMISSION',
            evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
          },
          findings: [
            {
              id: 'f-1',
              category: 'MISSING_DENOMINATOR',
              status: 'ESTABLISHED',
              epistemic: 'OBSERVED',
              basis: 'VERIFIED_FRAMING',
              explanation: 'Denominator was omitted.',
              claimIds: ['c-1'],
              statementSpans: [],
              computationIds: [],
              evidence: [
                {
                  sourceId: 's-1',
                  quotation: '1,178 capacity for 2,224 passengers',
                  startOffset: 0,
                  endOffset: 34,
                  containmentVerified: true,
                },
              ],
              uncertainty: [],
            },
            {
              id: 'q-1',
              category: 'ABSOLUTE_VS_RELATIVE',
              status: 'UNRESOLVED_QUESTION',
              epistemic: 'MODEL_INFERRED',
              basis: 'MODEL_PROPOSED_CONTEXT',
              explanation: 'Clarify baseline period?',
              claimIds: ['c-1'],
              statementSpans: [],
              computationIds: [],
              evidence: [],
              uncertainty: [],
            },
          ],
          computations: [],
          quantities: [],
          capabilities: {
            establishable: ['MISSING_DENOMINATOR'],
            questionOnly: ['ABSOLUTE_VS_RELATIVE'],
            notAnalyzed: ['UNREPRESENTATIVE_EXAMPLE'],
          },
          coverage: {
            contextualSourcesEvaluated: 1,
            eligibleContextualPassages: 1,
            modelProposedGapsConsidered: 1,
            limitations: [],
          },
        },
        sourceTitle: (id) => `Source ${id}`,
      }),
    );

    expect(html).toContain('lens-finding-card');
    expect(html).toContain('lens-question-card');
    expect(html).toContain('lens-capabilities-grid');
    expect(html).toContain('data-testid="lens-capabilities"');
    expect(html).toContain('Misleading Omission (Exact Quotation Match)');
    expect(html).not.toContain('CRYPTOGRAPHICALLY_VERIFIED');
  });

  it('Phase 12A.1: provides unified shell CSS, contrast overrides, plain-English stages, and welcoming composer', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/app/editorial.css'), 'utf8');
    expect(css).toContain('.ws-shell');
    expect(css).toContain('.ws-sidebar');
    expect(css).toContain('.ws-mobile-bar');
    expect(css).toContain('.composer-hero-box');
    expect(css).toContain('.summary-paragraph');
    expect(css).toContain('--text-secondary: #5b625d');

    expect(humanizePipelineStage('CLAIM_EXTRACTION')).toBe('Identifying claims');
    expect(humanizePipelineStage('CLAIM_SOURCE_COMPARISON')).toBe('Checking evidence');

    const composerHtml = renderToString(
      React.createElement(IngestionPanel, {
        submit: async () => ({ ok: true }),
      }),
    );
    expect(composerHtml).toContain('Look beyond the claim.');
    expect(composerHtml).toContain('Check the facts.');
    expect(composerHtml).toContain('Investigate');
  });
});
