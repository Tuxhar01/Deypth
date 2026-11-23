import React from 'react';
import { CONTEXT_GAP_DESCRIPTIONS } from '@ghostwriter/core';
import { InvestigationWorkspace } from '../components/InvestigationWorkspace';

export default function HomePage() {
  const categories = [
    {
      key: 'MISSING_QUALIFIERS' as const,
      name: '1. Missing Qualifiers',
      description: CONTEXT_GAP_DESCRIPTIONS.MISSING_QUALIFIERS,
    },
    {
      key: 'OMITTED_TIME_PERIODS' as const,
      name: '2. Omitted Time Periods',
      description: CONTEXT_GAP_DESCRIPTIONS.OMITTED_TIME_PERIODS,
    },
    {
      key: 'CHANGED_DENOMINATORS' as const,
      name: '3. Changed Denominators',
      description: CONTEXT_GAP_DESCRIPTIONS.CHANGED_DENOMINATORS,
    },
    {
      key: 'SELECTIVE_CROPPING' as const,
      name: '4. Selective Cropping',
      description: CONTEXT_GAP_DESCRIPTIONS.SELECTIVE_CROPPING,
    },
    {
      key: 'MISSING_SURROUNDING_TEXT' as const,
      name: '5. Missing Surrounding Text',
      description: CONTEXT_GAP_DESCRIPTIONS.MISSING_SURROUNDING_TEXT,
    },
  ];

  return (
    <main className="container" id="main-content">
      {/* Header Landmark */}
      <header className="header" role="banner">
        <div className="badge">Silicon Valley Buildathon 2026</div>
        <h1 className="title">Ghostwriter v2</h1>
        <p className="subtitle">
          An evidence-grounded claim investigation platform. Reconstructing missing context, omitted
          evidence, and misleading framing with deterministic quotation verification.
        </p>
      </header>

      {/* Core Interactive Investigation Workspace */}
      <section aria-label="Claim Investigation Area" className="workspace-section">
        <InvestigationWorkspace />
      </section>

      {/* Signature Capabilities / Architectural Principles */}
      <section aria-labelledby="capabilities-heading" className="capabilities-section">
        <div className="capabilities-header">
          <h2 id="capabilities-heading" className="section-title">
            Signature Capability: Structural Context Gaps
          </h2>
          <p className="section-description">
            Rather than reducing claims to simplistic true/false scores, Ghostwriter systematically
            detects the five primary categories of contextual omission:
          </p>
        </div>

        <div className="grid">
          {categories.map((cat) => (
            <div key={cat.key} className="card">
              <h3 className="card-title">{cat.name}</h3>
              <p className="card-description">{cat.description}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Architectural Guarantee Status Box */}
      <section aria-labelledby="foundation-heading" className="status-box">
        <div className="status-title">
          <span className="status-dot" aria-hidden="true" />
          <h2 id="foundation-heading" className="status-heading">
            Live Investigation Engine (Step 6B)
          </h2>
        </div>
        <p className="status-text">
          Connected to the Next.js App Router investigation backend (
          <code>POST /api/investigations</code>). Integrates real search via Tavily, HTTPS source
          retrieval with SSRF protection, immutable SHA-256 snapshot hashing, and deterministic
          byte-exact verification before evaluating factual status and framing fidelity.
        </p>
      </section>

      {/* Footer Landmark */}
      <footer className="footer" role="contentinfo">
        <span>Target Submission: December 15, 2026</span>
        <span>Deterministic Evidence Verification Architecture</span>
      </footer>
    </main>
  );
}
