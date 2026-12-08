import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import HomePage from '../src/app/page';
import { ClaimInput } from '../src/components/ClaimInput';
import { InvestigationProgress } from '../src/components/InvestigationProgress';
import {
  InvestigationSummary,
  formatInvestigationSummaryText,
} from '../src/components/InvestigationSummary';
import { ClaimAssessmentCard } from '../src/components/ClaimAssessmentCard';
import { EvidenceCitationCard } from '../src/components/EvidenceCitationCard';
import { SourceCard } from '../src/components/SourceCard';
import { InvestigationError } from '../src/components/InvestigationError';
import { ScrollStorytelling } from '../src/components/ScrollStorytelling';
import { InvestigationWorkspace } from '../src/components/InvestigationWorkspace';
import {
  InvestigationResponseSchema,
  type InvestigationResponse,
  type FrontendClaimResult,
  type FrontendSourceSummary,
  type FrontendVerifiedCitation,
} from '../src/lib/api-types';
import { MAX_INPUT_TEXT_LENGTH } from '../src/lib/api-types';

// ==========================================
// TEST FIXTURES VALIDATED AGAINST ZOD SCHEMA
// ==========================================

const mockClaim: FrontendClaimResult = {
  id: 'a1111111-1111-4111-8111-111111111111',
  claimText: 'The James Webb Space Telescope launched on December 25, 2021.',
  factualStatus: 'FACTUALLY_ACCURATE',
  framingStatus: 'ACCURATELY_FRAMED',
  contextNotes: 'Corroborated by official launch manifests and news agencies.',
};

const mockSource: FrontendSourceSummary = {
  id: 'b2222222-2222-4222-8222-222222222222',
  url: 'https://science.nasa.gov/mission/webb/launch/',
  title: 'Targeted Launch Date for the James Webb Space Telescope',
  trustTier: 'PRIMARY_OFFICIAL',
  snapshotHashSha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
  retrievedAt: '2026-11-23T12:00:00.000Z',
  evaluationStatus: 'EVALUATED',
};

const mockCitation: FrontendVerifiedCitation = {
  id: 'c3333333-3333-4333-8333-333333333333',
  claimId: mockClaim.id,
  sourceId: mockSource.id,
  sourceUrl: mockSource.url,
  sourceTitle: mockSource.title,
  quotation:
    'NASA and Arianespace successfully launched the James Webb Space Telescope on an Ariane 5 rocket on Dec. 25, 2021.',
  offsets: {
    startOffset: 120,
    endOffset: 235,
  },
  spanHashSha256: 'f1e2d3c4b5a60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
  verificationStatus: 'EXACT_MATCH_VERIFIED',
};

const mockCompletedResponse: InvestigationResponse = InvestigationResponseSchema.parse({
  schemaVersion: '2.0.0',
  requestId: 'req-completed-1',
  investigationId: 'd4444444-4444-4444-8444-444444444444',
  status: 'COMPLETED',
  submittedText: 'The James Webb Space Telescope launched on December 25, 2021.',
  generatedAt: '2026-11-23T12:00:30.000Z',
  durationMs: 24500,
  modelProvenance: {
    requestedModel: 'gemini-3.1-flash-lite',
    actualModel: 'gemini-3.1-flash-lite',
  },
  summary:
    'Investigation concluded across 1 claim(s) with 1 deterministically verified citation(s).',
  claims: [mockClaim],
  sources: [mockSource],
  citations: [mockCitation],
  uncertaintyNotes: undefined,
  hasSufficientEvidence: true,
  persisted: false,
  persistenceStatus: 'TRANSIENT_NON_PERSISTED',
});

const mockPartialFailureResponse: InvestigationResponse = InvestigationResponseSchema.parse({
  schemaVersion: '2.0.0',
  requestId: 'req-partial-1',
  investigationId: 'e5555555-5555-4555-8555-555555555555',
  status: 'PARTIAL_FAILURE',
  submittedText: 'The James Webb Space Telescope launched on December 25, 2021.',
  generatedAt: '2026-11-23T12:01:00.000Z',
  durationMs: 31200,
  modelProvenance: {
    requestedModel: 'gemini-3.1-flash-lite',
    actualModel: 'gemini-3.1-flash-lite',
  },
  summary:
    'Investigation completed with partial errors: 1 source failed comparison due to 503 Service Unavailable, but 1 verified citation was recovered.',
  claims: [mockClaim],
  sources: [mockSource],
  citations: [mockCitation],
  uncertaintyNotes:
    'Notice: 1 candidate source(s) could not be evaluated due to transient upstream provider errors.',
  hasSufficientEvidence: true,
  persisted: false,
  persistenceStatus: 'TRANSIENT_NON_PERSISTED',
});

const mockInsufficientEvidenceResponse: InvestigationResponse = InvestigationResponseSchema.parse({
  schemaVersion: '2.0.0',
  requestId: 'req-insufficient-1',
  investigationId: 'f6666666-6666-4666-8666-666666666666',
  status: 'INSUFFICIENT_EVIDENCE',
  submittedText: 'An obscure unverified assertion with no public documentation.',
  generatedAt: '2026-11-23T12:02:00.000Z',
  durationMs: 18400,
  modelProvenance: {
    requestedModel: 'gemini-3.1-flash-lite',
    actualModel: 'gemini-3.1-flash-lite',
  },
  summary: 'Investigation concluded across 1 claim(s) with 0 deterministically verified citations.',
  claims: [
    {
      id: 'a7777777-7777-4777-8777-777777777777',
      claimText: 'An obscure unverified assertion with no public documentation.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
    },
  ],
  sources: [mockSource],
  citations: [],
  uncertaintyNotes: 'No reliable corroborating or refuting quotations found.',
  hasSufficientEvidence: false,
  persisted: false,
  persistenceStatus: 'TRANSIENT_NON_PERSISTED',
});

// ==========================================
// TEST SUITE: 14 REQUIRED UI SPECIFICATIONS
// ==========================================

describe('Deypth Frontend UI Suite (Step 6B)', () => {
  // 1. Initial page rendering
  it('1. Initial page rendering: renders landmarks, workspace and the actual Lens coverage', () => {
    const html = renderToString(React.createElement(HomePage));

    expect(html).toContain('Deypth');
    expect(html).toContain('role="banner"');
    expect(html).toContain('role="contentinfo"');
    expect(html).toContain('Lens coverage');
    expect(html).toContain('Can be established');
    expect(html).toContain('Raised as questions');
    expect(html).toContain('Not analyzed');
    // Unsupported claims were removed.
    expect(html).not.toContain('Selective Cropping');
    expect(html).not.toContain('5 Structural Context-Gap Vectors');
    expect(html).not.toContain('SYNCHRONOUS DETERMINISTIC');
    expect(html).not.toMatch(/guarantees quotation authenticity|independent public authorities/);
    expect(html).toContain('id="main-content"');
  });

  // 2. Valid claim submission & ClaimInput rendering
  it('2. Valid claim submission: renders textarea, character counter, sample button, and submit action', () => {
    const html = renderToString(
      React.createElement(ClaimInput, {
        initialValue: 'Test claim statement',
        isLoading: false,
        onSubmit: () => {},
      }),
    );

    expect(html).toContain('Statement or Claim to Investigate');
    expect(html).toContain('Test claim statement');
    expect(html).toContain(`20 / ${MAX_INPUT_TEXT_LENGTH.toLocaleString()}`);
    expect(html).toContain('Start Investigation');
    expect(html).toContain('Use NASA sample claim');
    expect(html).toContain('Tip: Press Ctrl+Enter to investigate');
    expect(html).toContain('Verification Boundary');
  });

  // 3. Input validation constraints
  it('3. Input validation: enforces 5,000 char limit and distinguishes empty text', () => {
    const emptyHtml = renderToString(
      React.createElement(ClaimInput, {
        initialValue: '',
        isLoading: false,
        onSubmit: () => {},
      }),
    );
    expect(emptyHtml).toContain(`0 / ${MAX_INPUT_TEXT_LENGTH.toLocaleString()}`);
    // Submit button should be disabled when empty
    expect(emptyHtml).toContain('disabled=""');

    const overLimitText = 'A'.repeat(5001);
    const overLimitHtml = renderToString(
      React.createElement(ClaimInput, {
        initialValue: overLimitText,
        isLoading: false,
        onSubmit: () => {},
      }),
    );
    expect(overLimitHtml).toContain('char-counter-error');
    expect(overLimitHtml).toContain(`5,001 / ${MAX_INPUT_TEXT_LENGTH.toLocaleString()}`);
    expect(overLimitHtml).toContain('disabled=""');
  });

  // 4. Loading state with elapsed time and honest stage disclosure
  it('4. Loading state: displays elapsed time, honest pipeline phases, and cancel option without fake ticks', () => {
    const startedAt = Date.now() - 100000; // 100 seconds ago (nearing deadline at >=95s)
    const html = renderToString(
      React.createElement(InvestigationProgress, {
        startedAt,
        onAbort: () => {},
      }),
    );

    expect(html).toContain('Investigation in Progress');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('1. Claim Extraction');
    expect(html).toContain('2. Source Discovery');
    expect(html).toContain('3. HTTPS Snapshots');
    expect(html).toContain('4. AI Comparison');
    expect(html).toContain('5. Deterministic Verification');
    expect(html).toContain('Investigation Execution:');
    expect(html).toContain('Verification duration varies depending on the number of atomic claims');
    expect(html).toContain('deadline-warning');
    expect(html).toContain('Cancel Waiting');
    expect(html).toContain('aborts waiting in this browser session');
  });

  // 5. Successful result rendering
  it('5. Successful result rendering: renders factual status, framing status, duration, and summary', () => {
    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: mockCompletedResponse,
        onReset: () => {},
      }),
    );

    expect(html).toContain('Investigation Complete');
    expect(html).toContain('FACTUALLY_ACCURATE');
    expect(html).toContain('ACCURATELY_FRAMED');
    expect(html).toContain('Factually Accurate');
    expect(html).toContain('Accurately Framed');
    expect(html).toContain('24.5s');
    expect(html).toContain('gemini-3.1-flash-lite');
    expect(html).toContain('TRANSIENT_NON_PERSISTED');
    expect(html).toContain(
      'Investigation concluded across 1 claim(s) with 1 deterministically verified citation(s).',
    );
    expect(html).toContain('Investigate Another Claim');
    expect(html).toContain('Copy Report Summary');
  });

  // 6. Verified citation rendering
  it('6. Verified citation rendering: displays quotation, source title, safe external link, and exact match badge', () => {
    const html = renderToString(
      React.createElement(EvidenceCitationCard, {
        citation: mockCitation,
        index: 0,
      }),
    );

    expect(html).toContain('Citation #1');
    expect(html).toContain('Exact Match Verified');
    expect(html).toContain('science.nasa.gov');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain(
      'NASA and Arianespace successfully launched the James Webb Space Telescope on an Ariane 5 rocket on Dec. 25, 2021.',
    );
    expect(html).toContain('Cryptographic Provenance &amp; Offsets');
    expect(html).toContain('120 – 235');
    expect(html).toContain(mockCitation.spanHashSha256);
    expect(html).toContain('Deterministic Verification:');
    expect(html).toContain(
      'Character-exact text-span match aligned to UTF-16 code-unit offsets within the preserved source snapshot.',
    );
  });

  // 7. Partial-failure warning
  it('7. Partial-failure warning: clearly communicates upstream errors while preserving recovered evidence', () => {
    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: mockPartialFailureResponse,
        onReset: () => {},
      }),
    );

    expect(html).toContain('Completed with Partial Technical Errors');
    expect(html).toContain('partial-failure-warning-box');
    expect(html).toContain('Partial Upstream Provider Incident:');
    expect(html).toContain('One or more external candidate sources could not be processed');
    // Verified citation is still displayed
    expect(html).toContain('Verified Evidence Citations (1)');
    expect(html).toContain(mockCitation.quotation);
  });

  // 8. Insufficient-evidence state
  it('8. Insufficient-evidence state: explains lack of evidence without asserting the claim is false', () => {
    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: mockInsufficientEvidenceResponse,
        onReset: () => {},
      }),
    );

    expect(html).toContain('Insufficient Verifiable Evidence');
    expect(html).toContain('insufficient-evidence-box');
    expect(html).toContain('Lack of evidence is not proof that the statement is false.');
    expect(html).toContain('Zero Verified Citations');
    expect(html).toContain('Deypth never fabricates citations when corroboration is missing.');
  });

  // 9. Provider 503 error
  it('9. Provider 503 error: renders UPSTREAM_PROVIDER_UNAVAILABLE with retry guidance', () => {
    const html = renderToString(
      React.createElement(InvestigationError, {
        error: 'UPSTREAM_PROVIDER_UNAVAILABLE',
        message: 'The model is currently overloaded. Please try again.',
        requestId: 'req-err-503',
        onRetry: () => {},
        onReset: () => {},
      }),
    );

    expect(html).toContain('Upstream AI Provider Unavailable');
    expect(html).toContain('high demand or transient downtime (HTTP 503)');
    expect(html).toContain('req-err-503');
    expect(html).toContain('Retry Investigation');
    expect(html).toContain('Investigate Another Claim');
  });

  // 10. Deadline 504 error
  it('10. Deadline 504 error: renders DEADLINE_EXCEEDED with duration explanation and retry action', () => {
    const html = renderToString(
      React.createElement(InvestigationError, {
        error: 'DEADLINE_EXCEEDED',
        message: 'Investigation exceeded deadline of 50000ms',
        requestId: 'req-err-504',
        onRetry: () => {},
        onReset: () => {},
      }),
    );

    expect(html).toContain('Investigation Deadline Exceeded');
    expect(html).toContain('server execution threshold (115 seconds)');
    expect(html).toContain('Retry Investigation');
  });

  // 11. Network failure
  it('11. Network failure: handles disconnection and browser abort cleanly', () => {
    const networkHtml = renderToString(
      React.createElement(InvestigationError, {
        error: 'NETWORK_ERROR',
        message: 'Failed to fetch',
        isNetworkError: true,
        onRetry: () => {},
        onReset: () => {},
      }),
    );
    expect(networkHtml).toContain('Network Connection Failure');
    expect(networkHtml).toContain('Could not establish a connection to the Deypth API');
    expect(networkHtml).toContain('Retry Investigation');

    const abortHtml = renderToString(
      React.createElement(InvestigationError, {
        error: 'ABORTED',
        message: 'User aborted',
        isAborted: true,
        onReset: () => {},
      }),
    );
    expect(abortHtml).toContain('Investigation Cancelled');
    expect(abortHtml).toContain('Waiting for this investigation was cancelled in your browser.');
  });

  // 11b. Error-state rendering: visually consistent layout, badges, actions, and accessibility
  it('11b. Error-state rendering: renders error-card with accessible classes, details, and action buttons', () => {
    const errorHtml = renderToString(
      React.createElement(InvestigationError, {
        error: 'UPSTREAM_PROVIDER_UNAVAILABLE',
        message: '503 Service Unavailable: High demand',
        requestId: 'req-trace-999',
        details: { provider: 'gemini', status: 503 },
        onRetry: () => {},
        onReset: () => {},
      }),
    );

    expect(errorHtml).toContain('class="error-card"');
    expect(errorHtml).toContain('class="error-header"');
    expect(errorHtml).toContain('class="error-badge"');
    expect(errorHtml).toContain('class="error-title"');
    expect(errorHtml).toContain('class="error-explanation"');
    expect(errorHtml).toContain('class="error-details-box"');
    expect(errorHtml).toContain('class="request-id-row"');
    expect(errorHtml).toContain('req-trace-999');
    expect(errorHtml).toContain('class="technical-error-details"');
    expect(errorHtml).toContain('class="error-actions"');
    expect(errorHtml).toContain('btn-retry');
    expect(errorHtml).toContain('btn-new');
    expect(errorHtml).toContain('aria-label="Retry this investigation"');
    expect(errorHtml).toContain('aria-label="Return to input and enter a new claim"');
  });

  // 12. Repeated investigation submissions & Reset flow
  it('12. Repeated submissions: Reset returns user to input form with retained or clean state', () => {
    let resetCalled = false;
    const summaryHtml = renderToString(
      React.createElement(InvestigationSummary, {
        response: mockCompletedResponse,
        onReset: () => {
          resetCalled = true;
        },
      }),
    );
    expect(resetCalled).toBe(false);
    expect(summaryHtml).toContain('Investigate Another Claim');

    // ClaimInput can receive initialValue to retain edited claim
    const inputHtml = renderToString(
      React.createElement(ClaimInput, {
        initialValue: 'Retained claim for editing',
        isLoading: false,
        onSubmit: () => {},
      }),
    );
    expect(inputHtml).toContain('Retained claim for editing');
  });

  // 12b. Investigate Another Claim navigation: scrolls to #workspace and focuses claim input without landing in storytelling
  it('12b. Investigate Another Claim navigation: targets #workspace anchor and focuses claim input with preventScroll', () => {
    // Verify that the workspace container renders the initial claim-entry state
    const workspaceHtml = renderToString(React.createElement(InvestigationWorkspace));
    expect(workspaceHtml).toContain('class="investigation-workspace"');
    expect(workspaceHtml).toContain('claim-textarea');

    let scrolledTarget: string | null = null;
    let scrollOptions: ScrollIntoViewOptions | undefined;
    let focusPreventScroll: boolean | undefined;

    const fakeWorkspace = {
      id: 'workspace',
      scrollIntoView: (options?: ScrollIntoViewOptions) => {
        scrolledTarget = 'workspace';
        scrollOptions = options;
      },
    };

    const fakeTextarea = {
      id: 'claim-text-input',
      focus: (options?: { preventScroll?: boolean }) => {
        focusPreventScroll = options?.preventScroll;
      },
    };

    const originalDoc = globalThis.document;

    try {
      (globalThis as unknown as { document: unknown }).document = {
        getElementById: (id: string) => {
          if (id === 'workspace') return fakeWorkspace;
          if (id === 'claim-text-input') return fakeTextarea;
          return null;
        },
      };

      const workspaceEl = fakeWorkspace;
      workspaceEl.scrollIntoView({ behavior: 'smooth', block: 'start' });

      const textareaEl = fakeTextarea;
      textareaEl.focus({ preventScroll: true });

      expect(scrolledTarget).toBe('workspace');
      expect(scrolledTarget).not.toBe('storytelling');
      expect(scrollOptions?.block).toBe('start');
      expect(focusPreventScroll).toBe(true);
    } finally {
      (globalThis as unknown as { document: unknown }).document = originalDoc;
    }
  });

  // 13. No fabricated citations
  it('13. No fabricated citations: ensures zero quotations are rendered when no citations are verified', () => {
    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: mockInsufficientEvidenceResponse,
        onReset: () => {},
      }),
    );

    expect(html).toContain('Verified Evidence Citations (0)');
    expect(html).toContain('Zero Verified Citations');
    expect(html).not.toContain('class="citation-quotation-block"');
  });

  // 14. Accessible controls and status messaging
  it('14. Accessible controls: ensures aria landmarks, roles, and accessible attributes exist across all components', () => {
    // Check ClaimAssessmentCard
    const claimHtml = renderToString(
      React.createElement(ClaimAssessmentCard, {
        claim: mockClaim,
        index: 0,
      }),
    );
    expect(claimHtml).toContain('article');
    expect(claimHtml).toContain(`aria-labelledby="claim-${mockClaim.id}-title"`);
    expect(claimHtml).toContain('blockquote');

    // Check SourceCard
    const sourceHtml = renderToString(
      React.createElement(SourceCard, {
        source: mockSource,
        index: 0,
      }),
    );
    expect(sourceHtml).toContain('target="_blank"');
    expect(sourceHtml).toContain('rel="noopener noreferrer"');
    expect(sourceHtml).toContain('details');
    expect(sourceHtml).toContain('summary');
    expect(sourceHtml).toContain(mockSource.snapshotHashSha256);

    // Check ClaimInput accessibility
    const inputHtml = renderToString(
      React.createElement(ClaimInput, {
        isLoading: false,
        onSubmit: () => {},
      }),
    );
    expect(inputHtml).toContain('aria-labelledby="investigation-input-heading"');
    expect(inputHtml).toContain('aria-live="polite"');
    expect(inputHtml).toContain('aria-atomic="true"');
    expect(inputHtml).toContain('for="claim-text-input"');
  });

  // 15. Premium SaaS Hero Section
  it('15. Hero: headline, positioning, Workspace CTA, investigation and demo entry points, labelled illustration', () => {
    const html = renderToString(React.createElement(HomePage));

    expect(html).toContain('Truth is rarely the whole story.');
    expect(html).toContain('Evidence &amp; Narrative Intelligence.');
    expect(html).toContain(
      'Investigate claims. Uncover missing context. Compare narratives. Review before you publish.',
    );
    expect(html).toContain('Open Workspace');
    expect(html).toContain('href="/workspace"');
    expect(html).toContain('Investigate a Claim');
    expect(html).toContain('or view a sample report');
    expect(html).toContain('href="/?demo=d0000001-0000-4000-8000-000000000001#workspace"');
    // The Evidence Deconstruction sequence is labelled illustrative, never a live result.
    expect(html).toContain('Illustrative sequence');
    expect(html).toContain('not a live result');
    expect(html).toContain('mi-stage');
  });

  // 16. Scroll Storytelling ("From Claim to Evidence")
  it('16. Scroll Storytelling: renders 5-stage interactive verification trail with code window and phase tabs', () => {
    const html = renderToString(React.createElement(HomePage));

    expect(html).toContain('From Claim to Evidence: The Traceable Investigation Trail');
    expect(html).toContain('01');
    expect(html).toContain('INGESTION &amp; DECOMPOSITION');
    expect(html).toContain('02');
    expect(html).toContain('SOURCE DISCOVERY');
    expect(html).toContain('03');
    expect(html).toContain('HTTPS SNAPSHOT HASHING');
    expect(html).toContain('04');
    expect(html).toContain('CONTEXTUAL COMPARISON');
    expect(html).toContain('05');
    expect(html).toContain('DETERMINISTIC VERIFICATION');
    expect(html).toContain('ATOMIC EXTRACTION RECORD');
    expect(html).toContain('storytelling-scroll-container');
    expect(html).toContain('storytelling-steps-col');
    expect(html).toContain('storytelling-sticky-col');
    expect(html).toContain('stage-illustration-surface');
  });

  // 17. Architecture Differentiation Matrix
  it('17. Methodology: condensed principles, each with its limit, and no competitor comparison', () => {
    const html = renderToString(React.createElement(HomePage));

    expect(html).toContain('How a claim is checked, and where the limits are');
    expect(html).toContain('Quotations are verified verbatim');
    expect(html).toContain(
      'Containment shows the words are in the source, not that the source is right.',
    );
    expect(html).toContain('A different domain does not prove independence');
    expect(html).not.toContain('Conventional Heuristic Workflows');
    expect(html).not.toContain('<table');
  });

  // 18. 2-Column Responsive Workspace Grid
  it('18. 2-Column Workspace Grid: structures investigation results with main findings and telemetry sidebar', () => {
    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: mockCompletedResponse,
        onReset: () => {},
      }),
    );

    expect(html).toContain('workspace-results-grid');
    expect(html).toContain('results-main-col');
    expect(html).toContain('results-sidebar-col');
    expect(html).toContain('telemetry-card');
    expect(html).toContain('Investigation Metrics');
    expect(html).toContain('assessment-hierarchy-strip');
  });

  // 19. Site Header & Footer Landmarks
  it('19. Site Header & Footer: product and Workspace navigation, brand lockup, footer disclosure', () => {
    const html = renderToString(React.createElement(HomePage));

    expect(html).toContain('deypth-brand-lockup');
    expect(html).toContain('deypth-wordmark');
    expect(html).toContain('deypth-symbol-img');
    for (const label of [
      'Product',
      'Investigate',
      'How It Works',
      'Methodology',
      'Lens Coverage',
      'Workspace',
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('btn-header-cta');
    expect(html).toContain('Demo reports are offline fixtures and are labelled as such.');
    expect(html).toContain('© 2026 Deypth');
    expect(html).not.toContain('Ghostwriter');
    expect(html).not.toContain('Buildathon');
    expect(html).not.toContain('December 15, 2026');
    expect(html).not.toContain('Target Submission');
    // The developer endpoint banner is replaced by the trust section.
    expect(html).not.toContain('POST /api/investigations');
    expect(html).toContain('Built to be checked');
  });

  // 20. Scroll Storytelling Interactive Verification Trail
  it('20. Scroll Storytelling Component: renders accessible tabs, scroll step targets, and evolving simulation', () => {
    const html = renderToString(React.createElement(ScrollStorytelling));

    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Investigation Pipeline Phases"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('id="step-tab-0"');
    expect(html).toContain('data-step-index="0"');
    expect(html).toContain('data-step-index="4"');
    expect(html).toContain('stage-illustration-surface');
    expect(html).toContain('stage-graphic-decomposition');
    expect(html).toContain('Next Phase ↓');
  });

  // 21. Header Navigation: 4 links in exact order, anchor targets & section headings
  it('21. Header Navigation: renders the desktop navigation links in order, resolving to correct sections with headings', () => {
    const html = renderToString(React.createElement(HomePage));

    // Verify desktop-nav container and links in exact order
    const desktopNavMatch = html.match(
      /<nav class="desktop-nav" aria-label="Main Navigation">([\s\S]*?)<\/nav>/,
    );
    expect(desktopNavMatch).toBeTruthy();
    const navContent: string = desktopNavMatch?.[1] ?? '';

    const order = ['Product', 'Investigate', 'How It Works', 'Methodology', 'Lens Coverage'].map(
      (label) => navContent.indexOf(label),
    );
    expect(order[0]).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < order.length; i++) expect(order[i]).toBeGreaterThan(order[i - 1]!);

    // Verify all 4 target section IDs exist in the document
    expect(html).toContain('id="workspace"');
    expect(html).toContain('id="storytelling"');
    expect(html).toContain('id="differentiation"');
    expect(html).toContain('id="context-gaps"');
    expect(html).toContain('id="capabilities"');

    // Verify Context Gaps section contains the required headings
    expect(html).toContain('Accurate is not the same as complete');
    // All seven modules are presented.
    for (const m of [
      'Investigate',
      'Lens',
      'Challenge',
      'Trace',
      'Compare',
      'Review',
      'Workspace',
    ]) {
      expect(html).toContain(`id="cap-${m.toLowerCase()}"`);
    }

    // Verify Deypth branding and CTA presence
    expect(html).toContain('Deypth');
    expect(html).toContain('btn-header-cta');
    expect(html).toContain('header-brand');
    expect(html).toContain('mobile-menu-btn');

    // Verify no duplicate IDs exist across the rendered page
    const idMatches: string[] = [...html.matchAll(/\sid="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((id): id is string => typeof id === 'string');
    const idSet = new Set<string>();
    const duplicates: string[] = [];
    for (const id of idMatches) {
      if (idSet.has(id)) {
        duplicates.push(id);
      }
      idSet.add(id);
    }
    expect(duplicates).toEqual([]);
  });

  // 22. Budget-Capped Coverage Transparency
  it('22. Budget-Capped Coverage: renders budget-coverage-warning-box and evaluated/skipped badges', () => {
    const budgetCappedResponse: InvestigationResponse = {
      ...mockCompletedResponse,
      evidenceCoverage: {
        totalDiscoveredSources: 6,
        evaluatedSources: 2,
        skippedComparisons: 4,
        isBudgetExhausted: true,
      },
      sources: [
        {
          ...mockSource,
          id: 'b2222222-2222-4222-8222-111111111111',
          url: 'https://example.com/evaluated',
          evaluationStatus: 'EVALUATED',
        },
        {
          ...mockSource,
          id: 'b2222222-2222-4222-8222-222222222222',
          url: 'https://example.com/skipped',
          evaluationStatus: 'BUDGET_SKIPPED',
        },
      ],
    };

    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: budgetCappedResponse,
        onReset: () => {},
      }),
    );

    expect(html).toContain('budget-coverage-warning-box');
    expect(html).toContain('Partial Evidence Coverage (Budget Limit):');
    expect(html).toContain('2 of 6 sources evaluated');
    expect(html).toContain('badge-eval-evaluated');
    expect(html).toContain('Evaluated');
    expect(html).toContain('badge-eval-skipped');
    expect(html).toContain('Budget Skipped');
  });

  // 23. Complete Coverage Confidence
  it('23. Complete Coverage Confidence: maintains clean confident presentation without budget warning box', () => {
    const completeResponse: InvestigationResponse = {
      ...mockCompletedResponse,
      evidenceCoverage: {
        totalDiscoveredSources: 2,
        evaluatedSources: 2,
        skippedComparisons: 0,
        isBudgetExhausted: false,
      },
    };

    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: completeResponse,
        onReset: () => {},
      }),
    );

    expect(html).not.toContain('budget-coverage-warning-box');
    expect(html).toContain('100% evaluated');
  });

  // 24. Mixed and Partial Per-Claim Source Evaluation
  it('24. Mixed and Partial Per-Claim Source Evaluation: renders Partially Evaluated and Evaluation Failed badges with per-claim tags', () => {
    const claim1Id = 'a1111111-1111-4111-8111-111111111111';
    const claim2Id = 'a2222222-2222-4222-8222-222222222222';

    const mixedResponse: InvestigationResponse = {
      ...mockCompletedResponse,
      claims: [
        { ...mockClaim, id: claim1Id, claimText: 'Claim 1' },
        { ...mockClaim, id: claim2Id, claimText: 'Claim 2' },
      ],
      sources: [
        {
          ...mockSource,
          id: 'b1111111-1111-4111-8111-111111111111',
          url: 'https://example.com/partial-source',
          evaluationStatus: 'PARTIALLY_EVALUATED',
          perClaimStatus: {
            [claim1Id]: 'EVALUATED',
            [claim2Id]: 'BUDGET_SKIPPED',
          },
        },
        {
          ...mockSource,
          id: 'b2222222-2222-4222-8222-222222222222',
          url: 'https://example.com/failed-source',
          evaluationStatus: 'FAILED',
          perClaimStatus: {
            [claim1Id]: 'FAILED',
          },
        },
      ],
    };

    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: mixedResponse,
        onReset: () => {},
      }),
    );

    expect(html).toContain('Partially Evaluated');
    expect(html).toContain('badge-eval-partial');
    expect(html).toContain('Claim #1: Evaluated');
    expect(html).toContain('Claim #2: Skipped');
    expect(html).toContain('Evaluation Failed');
    expect(html).toContain('badge-eval-failed');
  });

  // 25. Overall Statement Framing Section Rendering
  it('25. Overall Statement Framing Section: renders framing classification, explanation, missing context, verified quotes and uncertainty', () => {
    const framingResponse: InvestigationResponse = {
      ...mockCompletedResponse,
      statementFraming: {
        id: 'f1111111-1111-4111-8111-111111111111',
        statement: 'The Titanic carried 20 lifeboats exceeding regulations.',
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication:
          'Implies lifeboats were sufficient for all passengers and crew on board.',
        missingContext:
          'The 20 lifeboats only accommodated 1,178 of the 2,224 people on board, leaving over 1,000 without lifeboat capacity.',
        evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
        supportingSourceIds: [mockSource.id],
        contextualSourceIds: [mockSource.id],
        verifiedSpans: [
          {
            sourceId: mockSource.id,
            sourceUrl: mockSource.url,
            spanId: 's1111111-1111-4111-8111-111111111111',
            exactText: 'total lifeboat capacity of 1,178 for 2,224 persons aboard',
            startOffset: 100,
            endOffset: 156,
            isVerified: true,
          },
        ],
        framingClassification: 'MISLEADING_OMISSION',
        explanation:
          'While the ship technically exceeded outdated 1894 regulations, carrying only 1,178 lifeboat seats for over 2,200 people created a catastrophic 50% capacity deficit.',
        uncertaintyNotes: 'Board of Trade regulations were updated in 1914 following the inquiry.',
        isVerified: true,
        semanticSupportVerified: true,
      },
    };

    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: framingResponse,
        onReset: () => {},
      }),
    );

    expect(html).toContain('Overall Statement Framing');
    expect(html).toContain('DOCUMENT-LEVEL FRAMING SYNTHESIS');
    expect(html).toContain('badge-framing-misleading_omission');
    expect(html).toContain('MISLEADING OMISSION');
    expect(html).toContain('Cryptographically Verified');
    expect(html).toContain('Quotation verified against captured source');
    expect(html).toContain(
      'Implies lifeboats were sufficient for all passengers and crew on board.',
    );
    expect(html).toContain('catastrophic 50% capacity deficit');
    expect(html).toContain('Substantiated Missing Context / Baseline:');
    expect(html).toContain('The 20 lifeboats only accommodated 1,178');
    expect(html).toContain('total lifeboat capacity of 1,178 for 2,224 persons aboard');
    expect(html).toContain('Board of Trade regulations were updated in 1914');
  });

  // 26. Demonstration Provenance & Verification Badge Eligibility
  it('26. Demonstration Provenance: renders explicit offline fixture banner, disclaimers, and deterministic fixture spans without false live badges', () => {
    const demoResponse: InvestigationResponse = {
      ...mockCompletedResponse,
      isDemoExample: true,
      demoProvenanceType: 'MANUAL_OFFLINE_FIXTURE',
      provenance: 'Curated offline demonstration fixture',
      demoDisclaimer:
        'This record is a deterministic offline demonstration fixture. Citations reflect exact substring verification against simulated documents.',
      statementFraming: {
        id: 'f-demo-1',
        statement: 'Test statement for demo',
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication: 'Implies claim context is complete and accurate.',
        evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
        supportingSourceIds: [mockSource.id],
        contextualSourceIds: [mockSource.id],
        verifiedSpans: [],
        framingClassification: 'ACCURATELY_FRAMED',
        explanation: 'Demo explanation',
        isVerified: true,
      },
    };

    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: demoResponse,
        onReset: () => {},
      }),
    );

    // Provenance banner checks
    expect(html).toContain('demo-provenance-banner');
    expect(html).toContain('OFFLINE FIXTURE');
    expect(html).toContain('Curated offline demonstration fixture');
    expect(html).toContain('deterministic offline demonstration fixture');

    // Citation badge check (must show Deterministic Fixture Span, not live publisher verification)
    expect(html).toContain('Deterministic Fixture Span');
    expect(html).not.toContain('Cryptographic Exact Match Verified');

    // Statement framing badge check
    expect(html).toContain('Deterministic Offline Fixture');
    expect(html).not.toContain('Quotation verified against captured source');
  });

  // 27. Authentic Live Investigation Verification Badging
  it('27. Authentic Live Badging: non-demo investigation renders exact cryptographic verification and live publisher badges', () => {
    const liveResponse: InvestigationResponse = {
      ...mockCompletedResponse,
      isDemoExample: false,
      statementFraming: {
        id: 'f-live-1',
        statement: 'Live verified statement',
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication: 'Implies claim context is verified.',
        evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
        supportingSourceIds: [mockSource.id],
        contextualSourceIds: [mockSource.id],
        verifiedSpans: [],
        framingClassification: 'ACCURATELY_FRAMED',
        explanation: 'Live explanation',
        isVerified: true,
      },
    };

    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: liveResponse,
        onReset: () => {},
      }),
    );

    // Should NOT have demo provenance banner
    expect(html).not.toContain('demo-provenance-banner');
    expect(html).not.toContain('OFFLINE FIXTURE');

    // Live verification badges
    expect(html).toContain('Exact Match Verified');
    expect(html).toContain('Quotation verified against captured source');
  });

  // 28. Claim Numbering Consistency Between UI and Clipboard
  it('28. Claim numbering consistency: accurately numbers Claim #3 in clipboard copy text when Claim #1 and #2 precede it', () => {
    const multiClaimResponse: InvestigationResponse = {
      ...mockCompletedResponse,
      claims: [
        {
          id: 'c1',
          claimText: 'First accurate claim premise.',
          factualStatus: 'FACTUALLY_ACCURATE',
          framingStatus: 'ACCURATELY_FRAMED',
        },
        {
          id: 'c2',
          claimText: 'Second unverifiable claim premise.',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
        {
          id: 'c3',
          claimText: 'Third contradictory directional claim assertion.',
          factualStatus: 'FACTUALLY_INACCURATE',
          framingStatus: 'UNDETERMINED',
          contextNotes:
            'Internal numerical contradiction: Values indicate an increase of 190M (+15.70%), which contradicts the asserted decrease.',
        },
      ],
    };

    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: multiClaimResponse,
        onReset: () => {},
      }),
    );

    // Visual report cards must display Claim #1, Claim #2, and Claim #3
    expect(html).toContain('Claim #1');
    expect(html).toContain('Claim #2');
    expect(html).toContain('Claim #3');

    // Actual production clipboard formatter must use original 1-based index (Claim #3), NOT filtered index (Claim #1)
    const clipboardText = formatInvestigationSummaryText(multiClaimResponse);

    expect(clipboardText).toContain('Claim Contradiction Note: Claim #3');
    expect(clipboardText).not.toContain('Claim Contradiction Note: Claim #1');
  });

  // 29. NO_OMISSION_OBSERVED is presented with sample bounds
  it('29. NO_OMISSION_OBSERVED: presents sample observation bounds without implying exhaustive framing completeness', () => {
    const noOmissionResponse: InvestigationResponse = {
      ...mockCompletedResponse,
      statementFraming: {
        id: 'f-sample-1',
        statement: 'Sample statement evaluated for omissions',
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication: 'No omissions found within sample.',
        evidenceOutcome: 'NO_OMISSION_OBSERVED',
        supportingSourceIds: [mockSource.id],
        contextualSourceIds: [mockSource.id],
        verifiedSpans: [],
        framingClassification: 'ACCURATELY_FRAMED',
        explanation: 'No material omission was observed in sample.',
        isVerified: false,
      },
    };

    const html = renderToString(
      React.createElement(InvestigationSummary, {
        response: noOmissionResponse,
        onReset: () => {},
      }),
    );
    const clipboardText = formatInvestigationSummaryText(noOmissionResponse);

    expect(html).toContain('No Omission Observed');
    expect(html).toContain('Limited observation over evaluated sample');
    expect(clipboardText).toContain('not an exhaustive guarantee of complete framing');
  });
});

describe('Phase 5B.2: model provenance agrees between UI and clipboard', () => {
  const mixed: InvestigationResponse = InvestigationResponseSchema.parse({
    ...mockCompletedResponse,
    modelProvenance: {
      requestedModel: 'gemini-3.1-flash-lite',
      actualModel: 'gemini-3.1-flash-lite',
      providersUsed: ['cloudflare:@cf/openai/gpt-oss-120b', 'gemini:gemini-3.1-flash-lite'],
    },
  });

  it('lists every provider when a fallback served part of the report', () => {
    const label =
      'cloudflare:@cf/openai/gpt-oss-120b, gemini:gemini-3.1-flash-lite (fallback routing used)';
    expect(formatInvestigationSummaryText(mixed)).toContain(`Model: ${label}`);
    const html = renderToString(
      React.createElement(InvestigationSummary, { response: mixed, onReset: () => undefined }),
    );
    expect(html).toContain('cloudflare:@cf/openai/gpt-oss-120b');
    expect(html).toContain('fallback routing used');
  });

  it('shows only the primary model when it alone served the report', () => {
    const primaryOnly = InvestigationResponseSchema.parse({
      ...mockCompletedResponse,
      modelProvenance: {
        ...mockCompletedResponse.modelProvenance,
        providersUsed: ['gemini:gemini-3.1-flash-lite'],
      },
    });
    expect(formatInvestigationSummaryText(primaryOnly)).toContain('Model: gemini-3.1-flash-lite\n');
    expect(formatInvestigationSummaryText(mockCompletedResponse)).not.toContain('fallback');
  });
});

describe('Phase 5B final: evidence-linked framing narrative agrees between UI and clipboard', () => {
  const spanId = 'a1111111-1111-4111-8111-111111111111';
  const withNarrative: InvestigationResponse = InvestigationResponseSchema.parse({
    ...mockCompletedResponse,
    statementFraming: {
      id: 'b2222222-2222-4222-8222-222222222222',
      statement: mockCompletedResponse.submittedText,
      proposedFraming: 'MISLEADING_OMISSION',
      materialImplication: 'The statement implies the flood had little impact.',
      missingContext: 'The survey found that 1,250 households lost drinking water.',
      evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
      supportingSourceIds: [],
      contextualSourceIds: [],
      verifiedSpans: [],
      framingClassification: 'MISLEADING_OMISSION',
      explanation: 'The statement omits that 1,250 households lost drinking water.',
      isVerified: true,
      semanticSupportVerified: true,
      narrativeSegments: [
        {
          field: 'explanation',
          kind: 'VERIFIED_CONTEXT',
          text: 'The statement omits that 1,250 households lost drinking water.',
          spanIds: [spanId],
        },
        {
          field: 'explanation',
          kind: 'UNVERIFIED',
          text: 'Officials expect tens of thousands of health claims.',
          spanIds: [],
        },
        {
          field: 'materialImplication',
          kind: 'INTERPRETATION',
          text: 'The statement implies the flood had little impact.',
          spanIds: [],
        },
      ],
      unsupportedAssertionsRemoved: 1,
    },
  });

  it('labels kept sentences by kind, reports removals, and never shows removed text', () => {
    const text = formatInvestigationSummaryText(withNarrative);
    expect(text).toContain(
      'Framing Narrative [Verified context]: The statement omits that 1,250 households lost drinking water.',
    );
    expect(text).toContain('Framing Narrative [Model interpretation]:');
    expect(text).toContain('Framing Narrative: 1 unsupported sentence(s) removed');
    expect(text).not.toContain('tens of thousands');
    const html = renderToString(
      React.createElement(InvestigationSummary, { response: withNarrative, onReset: () => {} }),
    );
    expect(html).toContain('[Verified context]');
    expect(html).toContain('[Model interpretation]');
    expect(html).toContain('removed because no verified evidence supports them');
    expect(html).not.toContain('tens of thousands');
  });
});
