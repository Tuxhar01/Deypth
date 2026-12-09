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
import { ScrollStorytelling } from '../src/components/ScrollStorytelling';
import { computeAdaptiveTraceLayout } from '../src/components/report/trace-layout';
import { humanizePipelineStage } from '../src/lib/status-labels';

describe('Phase 12A — Design System, Theme Tokens & Unified Product UI', () => {
  it('defines the exact light and dark Obsidian & Champagne palette tokens cleanly in editorial.css', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/app/editorial.css'), 'utf8');
    expect(css).toContain('#f7f5f0');
    expect(css).toContain('#ffffff');
    expect(css).toContain('#202126');
    expect(css).toContain('#80643e');
    expect(css).toContain('#0c0d10');
    expect(css).toContain('#16181d');
    expect(css).toContain('#c8ae86');
    expect(css).toContain('#f2eee7');
    expect(css).toContain('#83b9c6');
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
    expect(html).toContain('<svg');
    expect(html).toContain('var(--accent-primary)');
    expect(fs.existsSync(path.resolve(__dirname, '../public/brand/deypth-symbol-tight.png'))).toBe(
      true,
    );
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
    expect(css).toContain('--text-secondary: #62646c');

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

  it('Phase 12B: adapts Trace layout for narrow vs wide canvases, handles cycles safely, and renders SVG brand + Titanic scrollytelling', () => {
    const logoHtml = renderToString(React.createElement(DeypthLogo, { showTagline: true }));
    expect(logoHtml).toContain('<svg');
    expect(logoHtml).toContain('var(--accent-primary)');
    expect(logoHtml).toContain('Beyond what is said.');

    const storyHtml = renderToString(React.createElement(ScrollStorytelling));
    expect(storyHtml).toContain('Factual accuracy vs. misleading omission');
    expect(storyHtml).toContain('1,178 lifeboat places');
    expect(storyHtml).toContain('52.6% coverage');

    const fiveNodes = [
      {
        id: 'doc',
        type: 'DOCUMENT' as const,
        refId: 'doc',
        label: 'Doc',
        epistemic: 'DOCUMENT_ASSERTED' as const,
        attributes: {},
      },
      {
        id: 'c1',
        type: 'CLAIM' as const,
        refId: 'c1',
        label: 'Claim',
        epistemic: 'DOCUMENT_ASSERTED' as const,
        attributes: {},
      },
      {
        id: 'p1',
        type: 'PASSAGE' as const,
        refId: 'p1',
        label: 'Passage',
        epistemic: 'OBSERVED' as const,
        attributes: {},
      },
      {
        id: 's1',
        type: 'SNAPSHOT' as const,
        refId: 's1',
        label: 'Snapshot',
        epistemic: 'OBSERVED' as const,
        attributes: {},
      },
      {
        id: 'src1',
        type: 'SOURCE' as const,
        refId: 'src1',
        label: 'Source',
        epistemic: 'OBSERVED' as const,
        attributes: {},
      },
    ];
    const fiveEdges = [
      {
        id: 'e1',
        type: 'EXTRACTED_FROM' as const,
        from: 'doc',
        to: 'c1',
        epistemic: 'OBSERVED' as const,
        derivation: '',
        evidenceRefs: [],
        verification: 'STRUCTURAL' as const,
      },
      {
        id: 'e2',
        type: 'SUPPORTS' as const,
        from: 'c1',
        to: 'p1',
        epistemic: 'OBSERVED' as const,
        derivation: '',
        evidenceRefs: [],
        verification: 'VERIFIED_CONTAINMENT' as const,
      },
      {
        id: 'e3',
        type: 'CONTAINS' as const,
        from: 'p1',
        to: 's1',
        epistemic: 'OBSERVED' as const,
        derivation: '',
        evidenceRefs: [],
        verification: 'STRUCTURAL' as const,
      },
      {
        id: 'e4',
        type: 'DERIVED_FROM' as const,
        from: 's1',
        to: 'src1',
        epistemic: 'OBSERVED' as const,
        derivation: '',
        evidenceRefs: [],
        verification: 'STRUCTURAL' as const,
      },
    ];

    const narrow = computeAdaptiveTraceLayout(fiveNodes, fiveEdges, 560);
    expect(narrow.orientation).toBe('vertical');
    expect(narrow.positions.get('doc')!.y).toBeLessThan(narrow.positions.get('src1')!.y);

    const wide = computeAdaptiveTraceLayout(fiveNodes, fiveEdges, 1280);
    expect(wide.orientation).toBe('horizontal');
    expect(wide.positions.get('doc')!.x).toBeLessThan(wide.positions.get('src1')!.x);

    // Larger branching + cyclic fixture: verify unique non-overlapping coordinates
    const branchNodes = [
      ...fiveNodes,
      {
        id: 'c2',
        type: 'CLAIM' as const,
        refId: 'c2',
        label: 'Claim 2',
        epistemic: 'DOCUMENT_ASSERTED' as const,
        attributes: {},
      },
      {
        id: 'f1',
        type: 'LENS_FINDING' as const,
        refId: 'f1',
        label: 'Finding',
        epistemic: 'OBSERVED' as const,
        attributes: {},
      },
    ];
    const branchEdges = [
      ...fiveEdges,
      {
        id: 'e5',
        type: 'EXTRACTED_FROM' as const,
        from: 'doc',
        to: 'c2',
        epistemic: 'OBSERVED' as const,
        derivation: '',
        evidenceRefs: [],
        verification: 'STRUCTURAL' as const,
      },
      {
        id: 'e6',
        type: 'QUALIFIES' as const,
        from: 'f1',
        to: 'c1',
        epistemic: 'OBSERVED' as const,
        derivation: '',
        evidenceRefs: [],
        verification: 'STRUCTURAL' as const,
      },
      {
        id: 'e-cycle',
        type: 'QUALIFIES' as const,
        from: 'c1',
        to: 'f1',
        epistemic: 'OBSERVED' as const,
        derivation: '',
        evidenceRefs: [],
        verification: 'STRUCTURAL' as const,
      },
    ];
    const branchLayout = computeAdaptiveTraceLayout(branchNodes, branchEdges, 620);
    const coords = [...branchLayout.positions.values()].map((p) => `${p.x},${p.y}`);
    expect(new Set(coords).size).toBe(branchNodes.length);
  });
});
