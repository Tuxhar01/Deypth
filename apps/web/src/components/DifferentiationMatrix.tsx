'use client';

import React from 'react';

interface MatrixRow {
  dimension: string;
  traditional: string;
  ghostwriter: string;
  impactBadge: string;
}

const COMPARISON_ROWS: MatrixRow[] = [
  {
    dimension: 'Investigation Output',
    traditional: 'Reduces statements to flattened binary "True / False" verdicts.',
    ghostwriter: 'Dual-axis assessment: Atomic Factual Veracity separate from Framing Fidelity.',
    impactBadge: 'Structural Integrity',
  },
  {
    dimension: 'Quotation Citations',
    traditional: 'LLM generates plausible quotes from training memory, prone to hallucination.',
    ghostwriter: 'Deterministic byte-offset verification against immutable source snapshots.',
    impactBadge: 'Zero Hallucinations',
  },
  {
    dimension: 'Evidence Provenance',
    traditional: 'Vulnerable to link rot, content updates, and source retraction.',
    ghostwriter: 'SSRF-guarded HTTPS snapshots with cryptographic SHA-256 fingerprinting.',
    impactBadge: 'Audit Proof',
  },
  {
    dimension: 'Contextual Framing',
    traditional: 'Considers accurate facts presented out of context as simply "True".',
    ghostwriter:
      'Systematically detects 5 structural context-gap categories (denominators, periods, etc.).',
    impactBadge: 'Context Reconstructed',
  },
  {
    dimension: 'Technical Failure Mode',
    traditional: 'Silently falls back or hallucinates answers when APIs time out or fail.',
    ghostwriter:
      'Strict fault isolation: explicit PARTIAL_FAILURE and INSUFFICIENT_EVIDENCE reporting.',
    impactBadge: 'Honest Telemetry',
  },
];

export function DifferentiationMatrix() {
  return (
    <section
      id="differentiation"
      className="matrix-section"
      aria-labelledby="differentiation-heading"
    >
      <div className="section-header-center">
        <div className="section-eyebrow">
          <span className="eyebrow-pulse" aria-hidden="true" />
          <span>ARCHITECTURE · EVIDENCE-FIRST DIFFERENTIATION</span>
        </div>
        <h2 id="differentiation-heading" className="matrix-title">
          Engineered for Verification, Not Opinion
        </h2>
        <p className="matrix-description">
          Traditional fact-checking and generic chatbots reduce nuanced narratives to subjective
          labels. Ghostwriter operates as an evidence terminal with mathematical verification
          guarantees.
        </p>
      </div>

      <div className="matrix-table-wrap">
        <table className="matrix-table" role="table">
          <thead>
            <tr>
              <th scope="col" className="col-dimension">
                Architecture Dimension
              </th>
              <th scope="col" className="col-traditional">
                Standard Fact-Checkers &amp; Chatbots
              </th>
              <th scope="col" className="col-ghostwriter">
                <span className="ghostwriter-th-badge">Ghostwriter Signal Lab</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {COMPARISON_ROWS.map((row) => (
              <tr key={row.dimension} className="matrix-row">
                <td className="cell-dimension">
                  <div className="dimension-name">{row.dimension}</div>
                  <span className="impact-pill">{row.impactBadge}</span>
                </td>
                <td className="cell-traditional">
                  <div className="status-cross-row">
                    <span className="cross-icon" aria-hidden="true">
                      ✕
                    </span>
                    <span className="text-secondary">{row.traditional}</span>
                  </div>
                </td>
                <td className="cell-ghostwriter">
                  <div className="status-check-row">
                    <span className="check-icon" aria-hidden="true">
                      ✓
                    </span>
                    <span className="text-primary font-medium">{row.ghostwriter}</span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
