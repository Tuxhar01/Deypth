'use client';

import React, { useState } from 'react';

interface StoryStep {
  stepNumber: string;
  phaseTitle: string;
  heading: string;
  explanation: string;
  telemetryTag: string;
  badgeVariant: 'cyan' | 'periwinkle' | 'emerald' | 'amber' | 'coral';
  snippetTitle: string;
  snippetCode: string;
}

const STORY_STEPS: StoryStep[] = [
  {
    stepNumber: '01',
    phaseTitle: 'INGESTION & DECOMPOSITION',
    heading: 'Claims are broken down into falsifiable atomic assertions',
    explanation:
      'Circulating viral statements frequently blend fact with distortion. Ghostwriter extracts individual verifiable claims, stripping away rhetorical flourish and isolating dates, figures, and actor actions for independent evaluation.',
    telemetryTag: 'STAGE 1: CLAIM EXTRACTION',
    badgeVariant: 'periwinkle',
    snippetTitle: 'ATOMIC EXTRACTION RECORD',
    snippetCode: `{
  "rawInput": "The James Webb Space Telescope launched on December 25, 2021.",
  "extractedClaim": {
    "subject": "James Webb Space Telescope",
    "event": "Launch",
    "targetDate": "2021-12-25",
    "isFalsifiable": true
  }
}`,
  },
  {
    stepNumber: '02',
    phaseTitle: 'SOURCE DISCOVERY',
    heading: 'Autonomous search retrieves independent public authorities',
    explanation:
      'Rather than relying on model training data, Ghostwriter generates targeted keyword queries to query live web search. It discovers primary official domains (.gov, .edu), reputable news agencies, and academic repositories.',
    telemetryTag: 'STAGE 2: DISCOVERY VIA TAVILY',
    badgeVariant: 'cyan',
    snippetTitle: 'DISCOVERED CANDIDATE AUTHORITIES',
    snippetCode: `[
  { "outlet": "science.nasa.gov", "tier": "PRIMARY_OFFICIAL" },
  { "outlet": "stsci.edu",        "tier": "PRIMARY_OFFICIAL" },
  { "outlet": "reuters.com",      "tier": "REPUTABLE_NEWS_AGENCY" }
]`,
  },
  {
    stepNumber: '03',
    phaseTitle: 'HTTPS SNAPSHOT HASHING',
    heading: 'Immutable snapshots protect against link rot and revision',
    explanation:
      'Sources are retrieved using our SSRF-guarded fetch engine with pre-connection IP validation and strict HTTPS enforcement. The retrieved HTML/text is immediately fingerprinted with an immutable SHA-256 cryptographic hash.',
    telemetryTag: 'STAGE 3: IMMUTABLE EVIDENCE PERSISTENCE',
    badgeVariant: 'emerald',
    snippetTitle: 'SNAPSHOT PROVENANCE RECORD',
    snippetCode: `{
  "sourceUrl": "https://science.nasa.gov/mission/webb/launch/",
  "sha256": "4a713b10b37...e8f90",
  "ssrfStatus": "PUBLIC_IP_VERIFIED",
  "retrievedAt": "2026-11-23T12:00:30.000Z"
}`,
  },
  {
    stepNumber: '04',
    phaseTitle: 'CONTEXTUAL COMPARISON',
    heading: 'AI evaluates framing, omissions, and altered denominators',
    explanation:
      'Gemini compares the atomic claim against the verified snapshot text. It determines whether the viral narrative selectively cropped qualifying clauses, omitted baseline denominators, or flattened nuanced timelines.',
    telemetryTag: 'STAGE 4: CONTEXT GAP EVALUATION',
    badgeVariant: 'amber',
    snippetTitle: 'COMPARISON EVALUATION MATRIX',
    snippetCode: `{
  "claimSupport": "STRONGLY_SUPPORTED",
  "framingAssessment": "ACCURATELY_FRAMED",
  "candidateQuote": "successfully launched on Dec. 25, 2021",
  "contextGapsIdentified": []
}`,
  },
  {
    stepNumber: '05',
    phaseTitle: 'DETERMINISTIC VERIFICATION',
    heading: 'Exact byte-span verification prevents AI hallucination',
    explanation:
      'Before a quotation is accepted into the final report, Ghostwriter’s deterministic verification engine independently verifies that the candidate text exists byte-for-byte in the stored snapshot at the calculated character offsets. Unmatched quotes are discarded.',
    telemetryTag: 'STAGE 5: DETERMINISTIC PROOF',
    badgeVariant: 'emerald',
    snippetTitle: 'CRYPTOGRAPHIC VERIFICATION OUTCOME',
    snippetCode: `{
  "verificationStatus": "EXACT_MATCH_VERIFIED",
  "startOffset": 120,
  "endOffset": 235,
  "spanHashSha256": "f1e2d3c4b5a6...e8f90",
  "isHallucinationSafe": true
}`,
  },
];

export function ScrollStorytelling() {
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const activeStep = STORY_STEPS[activeStepIndex] ?? STORY_STEPS[0]!;

  return (
    <section
      id="storytelling"
      className="storytelling-section"
      aria-labelledby="storytelling-heading"
    >
      <div className="section-header-center">
        <div className="section-eyebrow">
          <span className="eyebrow-pulse" aria-hidden="true" />
          <span>METHODOLOGY · THE DETERMINISTIC VERIFICATION TRAIL</span>
        </div>
        <h2 id="storytelling-heading" className="storytelling-title">
          From Circulating Claim to Verifiable Truth
        </h2>
        <p className="storytelling-description">
          Step inside Ghostwriter&apos;s 5-stage pipeline. Every assertion is deconstructed,
          cross-referenced against independent web authorities, and cryptographically verified
          before reaching a conclusion.
        </p>
      </div>

      {/* Interactive Step Timeline Controls */}
      <div className="step-timeline-nav" role="tablist" aria-label="Investigation Pipeline Phases">
        {STORY_STEPS.map((step, idx) => (
          <button
            key={step.stepNumber}
            type="button"
            role="tab"
            aria-selected={activeStepIndex === idx}
            aria-controls={`step-panel-${idx}`}
            id={`step-tab-${idx}`}
            className={`step-tab-btn ${activeStepIndex === idx ? 'step-tab-active' : ''}`}
            onClick={() => setActiveStepIndex(idx)}
          >
            <span className="step-tab-num">{step.stepNumber}</span>
            <span className="step-tab-label">{step.phaseTitle}</span>
          </button>
        ))}
      </div>

      {/* Active Step Story Panel */}
      <div
        id={`step-panel-${activeStepIndex}`}
        role="tabpanel"
        aria-labelledby={`step-tab-${activeStepIndex}`}
        className="story-panel-card"
      >
        <div className="story-panel-grid">
          {/* Left Column: Narrative Explanation */}
          <div className="story-narrative-col">
            <div className="story-step-header">
              <span className={`story-phase-badge badge-${activeStep.badgeVariant}`}>
                {activeStep.telemetryTag}
              </span>
              <span className="story-step-counter">Phase {activeStep.stepNumber} of 05</span>
            </div>

            <h3 className="story-heading">{activeStep.heading}</h3>
            <p className="story-body-text">{activeStep.explanation}</p>

            <div className="story-nav-buttons">
              <button
                type="button"
                disabled={activeStepIndex === 0}
                onClick={() => setActiveStepIndex(Math.max(0, activeStepIndex - 1))}
                className="btn btn-secondary btn-step-nav"
                aria-label="Previous pipeline phase"
              >
                ← Previous Phase
              </button>
              <button
                type="button"
                disabled={activeStepIndex === STORY_STEPS.length - 1}
                onClick={() =>
                  setActiveStepIndex(Math.min(STORY_STEPS.length - 1, activeStepIndex + 1))
                }
                className="btn btn-primary btn-step-nav"
                aria-label="Next pipeline phase"
              >
                Next Phase →
              </button>
            </div>
          </div>

          {/* Right Column: Technical Telemetry & Code Snapshot */}
          <div className="story-telemetry-col">
            <div className="code-window-frame">
              <div className="code-window-header">
                <div className="window-dots">
                  <span className="dot dot-coral" />
                  <span className="dot dot-amber" />
                  <span className="dot dot-emerald" />
                </div>
                <span className="code-window-title">{activeStep.snippetTitle}</span>
                <span className="code-status-pill">VERIFIED DATA</span>
              </div>
              <pre className="code-window-body">
                <code>{activeStep.snippetCode}</code>
              </pre>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
