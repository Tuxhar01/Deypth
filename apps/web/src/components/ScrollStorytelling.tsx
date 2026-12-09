'use client';

import React, { useEffect, useRef, useState } from 'react';

export interface StoryStep {
  stepNumber: string;
  phaseTitle: string;
  heading: string;
  explanation: string;
  telemetryTag: string;
  badgeVariant: 'cyan' | 'periwinkle' | 'emerald' | 'amber' | 'coral';
  visualType: 'decomposition' | 'discovery' | 'snapshot' | 'comparison' | 'verification';
  snippetTitle: string;
  snippetCode: string;
}

const TITANIC_DEMO_STAGES = [
  {
    id: 'statement',
    label: '1. Submitted statement',
    title: 'Original lifeboat claim',
    body: '“The Titanic was equipped with 20 lifeboats, exceeding the British Board of Trade safety regulations at the time of its 1912 maiden voyage.”',
    badge: 'Statement under review',
    tone: 'neutral',
    fillPct: 0,
  },
  {
    id: 'claims',
    label: '2. Factual claims',
    title: 'Both atomic claims are factually accurate',
    body: 'RMS Titanic carried 20 lifeboats, and 1894 British Board of Trade tonnage rules required only 16 for vessels over 10,000 tons. Factual accuracy does not establish contextual completeness.',
    badge: 'Factually Accurate',
    tone: 'forest',
    fillPct: 100,
  },
  {
    id: 'evidence',
    label: '3. Verified passages',
    title: 'Snapshot passages establish capacity & occupancy',
    body: 'Inquiry records document 1,178 total lifeboat places alongside approximately 2,240 people aboard. Quotation verification confirms exact wording in captured snapshots, not universal semantic truth.',
    badge: 'Exact Quotation Match',
    tone: 'forest',
    fillPct: 52.6,
  },
  {
    id: 'denominator',
    label: '4. Missing denominator',
    title: 'Occupancy denominator omitted from the statement',
    body: 'Citing compliance with outdated tonnage thresholds omits that total aboard (~2,240) far exceeded available boat capacity (1,178 places).',
    badge: 'Missing Denominator',
    tone: 'copper',
    fillPct: 52.6,
  },
  {
    id: 'coverage',
    label: '5. Capacity coverage',
    title: '1,178 / ~2,240 ≈ 52.6% coverage',
    body: 'Deterministic arithmetic over retrieved figures yields approximately 52.6% capacity coverage — leaving nearly half of those aboard without a lifeboat seat despite regulatory compliance.',
    badge: 'Misleading Omission',
    tone: 'copper',
    fillPct: 52.6,
  },
] as const;

export const STORY_STEPS: StoryStep[] = [
  {
    stepNumber: '01',
    phaseTitle: 'INGESTION & DECOMPOSITION',
    heading: 'Claims are broken down into falsifiable atomic assertions',
    explanation:
      'Circulating viral statements frequently blend fact with distortion. Deypth extracts individual verifiable claims, stripping away rhetorical flourish and isolating dates, figures, and actor actions so each can be evaluated on its own.',
    telemetryTag: 'STAGE 1: CLAIM EXTRACTION',
    badgeVariant: 'periwinkle',
    visualType: 'decomposition',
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
    heading: 'Targeted search retrieves candidate public sources',
    explanation:
      'Rather than relying on model training data, Deypth generates targeted search queries to locate candidate public sources. Each source is classified by tier; a different domain is never treated as proof of independence.',
    telemetryTag: 'STAGE 2: DISCOVERY VIA TAVILY',
    badgeVariant: 'cyan',
    visualType: 'discovery',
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
    heading: 'SHA-256 fingerprinted snapshots protect against link rot and revision',
    explanation:
      'Sources are retrieved using our SSRF-guarded fetch engine with pre-connection IP validation and strict HTTPS enforcement. The retrieved HTML/text is immediately fingerprinted with a SHA-256 cryptographic hash.',
    telemetryTag: 'STAGE 3: CRYPTOGRAPHIC EVIDENCE FINGERPRINTING',
    badgeVariant: 'emerald',
    visualType: 'snapshot',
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
    heading: 'A model compares each claim with the retrieved passages',
    explanation:
      'A qualified model proposes whether a passage supports or contradicts the claim and quotes it. Its proposal is checked: stance gates and the source policy decide eligibility, and missing context becomes a finding only with verified evidence or a deterministic computation.',
    telemetryTag: 'STAGE 4: CONTEXT GAP EVALUATION',
    badgeVariant: 'amber',
    visualType: 'comparison',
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
    heading: 'Every quotation is verified verbatim before it can become evidence',
    explanation:
      'Before a quotation is accepted into the report, Deypth checks that the text exists verbatim in the stored snapshot at its character offsets. Unmatched quotes are discarded. Containment shows the words are in the source, not that the source is right.',
    telemetryTag: 'STAGE 5: DETERMINISTIC PROOF',
    badgeVariant: 'emerald',
    visualType: 'verification',
    snippetTitle: 'CRYPTOGRAPHIC VERIFICATION OUTCOME',
    snippetCode: `{
  "verificationStatus": "EXACT_MATCH_VERIFIED",
  "startOffset": 120,
  "endOffset": 235,
  "spanHashSha256": "f1e2d3c4b5a6...e8f90",
  "quotationExactMatch": true
}`,
  },
];

export function ScrollStorytelling() {
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [titanicStage, setTitanicStage] = useState(4);
  const stepRefs = useRef<(HTMLDivElement | null)[]>([]);
  const isTabClickScrollingRef = useRef(false);

  // Set up IntersectionObserver to update active phase as user scrolls through steps
  useEffect(() => {
    const handleIntersection = (entries: IntersectionObserverEntry[]) => {
      if (isTabClickScrollingRef.current) return;

      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          const indexAttr = entry.target.getAttribute('data-step-index');
          if (indexAttr !== null) {
            const idx = parseInt(indexAttr, 10);
            if (!isNaN(idx) && idx >= 0 && idx < STORY_STEPS.length) {
              setActiveStepIndex(idx);
            }
          }
        }
      });
    };

    const observer = new IntersectionObserver(handleIntersection, {
      root: null,
      rootMargin: '-25% 0px -40% 0px', // Active zone in upper-middle viewport
      threshold: 0.1,
    });

    stepRefs.current.forEach((el) => {
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, []);

  const handleTabClick = (index: number) => {
    setActiveStepIndex(index);
    isTabClickScrollingRef.current = true;

    const targetEl = stepRefs.current[index];
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    setTimeout(() => {
      isTabClickScrollingRef.current = false;
    }, 600);
  };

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
          <span>METHODOLOGY · THE TRACEABLE INVESTIGATION TRAIL</span>
        </div>
        <h2 id="storytelling-heading" className="storytelling-title">
          From Claim to Evidence: The Traceable Investigation Trail
        </h2>
        <p className="storytelling-description">
          Step inside Deypth&apos;s 5-stage pipeline. Every assertion is deconstructed,
          cross-referenced against discovered web authorities, and verified against captured source
          records before reaching an evidence-grounded conclusion.
        </p>
      </div>

      {/* Synchronized Phase Tabs */}
      <div className="step-timeline-nav" role="tablist" aria-label="Investigation Pipeline Phases">
        {STORY_STEPS.map((step, idx) => (
          <button
            key={step.stepNumber}
            type="button"
            role="tab"
            aria-selected={activeStepIndex === idx}
            aria-controls={`step-content-${idx}`}
            id={`step-tab-${idx}`}
            className={`step-tab-btn ${activeStepIndex === idx ? 'step-tab-active' : ''}`}
            onClick={() => handleTabClick(idx)}
          >
            <span className="step-tab-num">{step.stepNumber}</span>
            <span className="step-tab-label">{step.phaseTitle}</span>
          </button>
        ))}
      </div>

      {/* Main Storytelling Two-Column Layout */}
      <div className="storytelling-scroll-container">
        {/* Left Column: Vertically Scrollable Step Explanations */}
        <div
          className="storytelling-steps-col"
          role="region"
          aria-label="Investigation Step Details"
        >
          {STORY_STEPS.map((step, idx) => (
            <div
              key={step.stepNumber}
              id={`step-content-${idx}`}
              data-step-index={idx}
              ref={(el) => {
                stepRefs.current[idx] = el;
              }}
              className={`story-step-card ${activeStepIndex === idx ? 'step-card-active' : ''}`}
            >
              <div className="story-step-header">
                <span className={`story-phase-badge badge-${step.badgeVariant}`}>
                  {step.telemetryTag}
                </span>
                <span className="story-step-counter">Phase {step.stepNumber} of 05</span>
              </div>

              <h3 className="story-heading">{step.heading}</h3>
              <p className="story-body-text">{step.explanation}</p>

              {/* Inline visualization for mobile screens */}
              <div className="mobile-step-visual" aria-hidden="true">
                <div className="code-window-frame">
                  <div className="code-window-header">
                    <span className="code-window-title">{step.snippetTitle}</span>
                    <span className="code-status-pill">ILLUSTRATIVE DATA</span>
                  </div>
                  <pre className="code-window-body">
                    <code>{step.snippetCode}</code>
                  </pre>
                </div>
              </div>

              <div className="step-card-footer">
                <button
                  type="button"
                  onClick={() => handleTabClick(Math.min(STORY_STEPS.length - 1, idx + 1))}
                  disabled={idx === STORY_STEPS.length - 1}
                  className="btn btn-secondary btn-step-nav"
                >
                  {idx === STORY_STEPS.length - 1 ? 'Final Phase' : 'Next Phase ↓'}
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Right Column: Sticky Evolving Visual Terminal (Desktop) */}
        <aside
          className="storytelling-sticky-col"
          aria-label="Active Stage Architecture Simulation"
        >
          <div className="sticky-terminal-wrapper">
            <div className="code-window-frame">
              <div className="code-window-header">
                <div className="window-dots">
                  <span className="dot dot-coral" />
                  <span className="dot dot-amber" />
                  <span className="dot dot-emerald" />
                </div>
                <span className="code-window-title">
                  {activeStep.snippetTitle} · PHASE {activeStep.stepNumber}
                </span>
                <span className="code-status-pill">ILLUSTRATIVE DATA</span>
              </div>

              {/* Dynamic Interactive Stage Illustration Graphic */}
              <div className="stage-illustration-surface" aria-hidden="true">
                {activeStep.visualType === 'decomposition' && (
                  <div className="stage-graphic-decomposition">
                    <div className="claim-box-raw">
                      <span className="pill-mini">RAW INPUT</span>
                      <p className="claim-quote">
                        &ldquo;The James Webb Space Telescope launched on December 25, 2021.&rdquo;
                      </p>
                    </div>
                    <div className="flow-down-arrow">↓ ATOMIC EXTRACTION</div>
                    <div className="claim-atoms-row">
                      <div className="atom-card">
                        <span className="atom-label">SUBJECT</span>
                        <span className="atom-val">James Webb Space Telescope</span>
                      </div>
                      <div className="atom-card">
                        <span className="atom-label">EVENT / ACTION</span>
                        <span className="atom-val">Launch Event</span>
                      </div>
                      <div className="atom-card">
                        <span className="atom-label">TARGET DATE</span>
                        <span className="atom-val">2021-12-25</span>
                      </div>
                    </div>
                  </div>
                )}

                {activeStep.visualType === 'discovery' && (
                  <div className="stage-graphic-discovery">
                    <div className="query-box">
                      <span className="pill-mini">AUTONOMOUS SEARCH QUERY</span>
                      <code>webb space telescope launch date official</code>
                    </div>
                    <div className="sources-tree">
                      <div className="discovered-node node-nasa">
                        <span className="node-status-dot dot-emerald" />
                        <span className="node-name">science.nasa.gov</span>
                        <span className="badge-tier">PRIMARY_OFFICIAL</span>
                      </div>
                      <div className="discovered-node node-stsci">
                        <span className="node-status-dot dot-emerald" />
                        <span className="node-name">stsci.edu</span>
                        <span className="badge-tier">PRIMARY_OFFICIAL</span>
                      </div>
                      <div className="discovered-node node-reuters">
                        <span className="node-status-dot dot-cyan" />
                        <span className="node-name">reuters.com</span>
                        <span className="badge-tier">REPUTABLE_NEWS</span>
                      </div>
                    </div>
                  </div>
                )}

                {activeStep.visualType === 'snapshot' && (
                  <div className="stage-graphic-snapshot">
                    <div className="snapshot-card">
                      <div className="snapshot-header-row">
                        <span className="pill-mini">SSRF-GUARDED HTTPS RETRIEVAL</span>
                        <span className="hash-status">VERIFIED IP</span>
                      </div>
                      <div className="hash-display">
                        <span className="hash-label">SHA-256 HASH:</span>
                        <code className="hash-code">4a713b10b37...e8f90</code>
                      </div>
                      <div className="snapshot-metadata">
                        <span>Status: 200 OK</span>
                        <span>Protocol: TLS 1.3</span>
                        <span>Size: 18.4 KB</span>
                      </div>
                    </div>
                  </div>
                )}

                {activeStep.visualType === 'comparison' && (
                  <div className="stage-graphic-comparison">
                    <div className="comparison-card">
                      <div className="comparison-row">
                        <span className="comp-label">ASSERTION:</span>
                        <span className="comp-val">Launched December 25, 2021</span>
                      </div>
                      <div className="comparison-row">
                        <span className="comp-label">SNAPSHOT EVIDENCE:</span>
                        <span className="comp-val-match">
                          &ldquo;successfully launched on Dec. 25, 2021&rdquo;
                        </span>
                      </div>
                      <div className="context-gap-check">
                        <span className="gap-check-label">CONTEXT GAP CHECK:</span>
                        <span className="gap-check-result">✓ NO QUALIFIERS OMITTED</span>
                      </div>
                    </div>
                  </div>
                )}

                {activeStep.visualType === 'verification' && (
                  <div className="stage-graphic-verification">
                    <div className="verification-proof-box">
                      <div className="proof-header">
                        <span className="proof-status-badge">EXACT_MATCH_VERIFIED</span>
                        <span className="proof-offsets">Offsets: [120..235]</span>
                      </div>
                      <p className="proof-quotation">
                        &ldquo;NASA and Arianespace successfully launched the James Webb Space
                        Telescope... on Dec. 25, 2021.&rdquo;
                      </p>
                      <div className="proof-hash-row">
                        <span className="proof-hash-label">SPAN HASH:</span>
                        <code className="proof-hash-val">f1e2d3c4b5a6...e8f90</code>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Code Snippet Below Graphic */}
              <pre className="code-window-body">
                <code>{activeStep.snippetCode}</code>
              </pre>
            </div>
          </div>
        </aside>
      </div>

      <div className="titanic-scrolly-box" role="region" aria-labelledby="titanic-scrolly-heading">
        <div className="titanic-scrolly-head">
          <p className="mi-eyebrow">Curated Offline Fixture · Missing Context</p>
          <h3 id="titanic-scrolly-heading" className="mi-h2 mi-h2-sm">
            Factual accuracy vs. misleading omission
          </h3>
          <p className="mi-muted">
            Step through the bundled Titanic lifeboat fixture to see how accurate atomic claims can
            still omit a material denominator.
          </p>
        </div>

        <div className="titanic-scrolly-tabs" role="tablist" aria-label="Titanic fixture stages">
          {TITANIC_DEMO_STAGES.map((st, idx) => (
            <button
              key={st.id}
              type="button"
              role="tab"
              aria-selected={titanicStage === idx}
              className={`titanic-stage-btn${titanicStage === idx ? ' is-active' : ''}`}
              onClick={() => setTitanicStage(idx)}
            >
              {st.label}
            </button>
          ))}
        </div>

        {(() => {
          const cur = TITANIC_DEMO_STAGES[titanicStage] ?? TITANIC_DEMO_STAGES[4];
          return (
            <div className="titanic-scrolly-panel">
              <div className="titanic-panel-top">
                <strong>{cur.title}</strong>
                <span className={`titanic-badge titanic-badge-${cur.tone}`}>{cur.badge}</span>
              </div>
              <p className="titanic-panel-body">{cur.body}</p>
              <div className="titanic-capacity-meter" aria-label="Lifeboat capacity coverage">
                <div className="titanic-meter-labels">
                  <span>1,178 lifeboat places</span>
                  <span>~2,240 people aboard (~52.6% coverage)</span>
                </div>
                <div className="ratio-visual-track">
                  <div
                    className="ratio-visual-fill"
                    style={{
                      width: `${cur.fillPct}%`,
                      background:
                        cur.tone === 'copper' ? 'var(--accent-secondary)' : 'var(--accent-primary)',
                      transition: 'width 0.22s var(--mi-ease)',
                    }}
                  />
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </section>
  );
}
