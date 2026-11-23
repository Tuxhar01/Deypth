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
    dimension: 'Investigation Scope',
    traditional:
      'Often collapses complex claims into a single binary verdict without separating factual accuracy from framing.',
    ghostwriter:
      'Dual-axis assessment: Atomic Factual Veracity evaluated separately from Framing Fidelity.',
    impactBadge: 'Dual-Axis Separation',
  },
  {
    dimension: 'Quotation Verification',
    traditional:
      'Generative paraphrasing or unverified citations that may diverge from the underlying source text.',
    ghostwriter: 'Deterministic byte-offset verification against preserved source snapshot text.',
    impactBadge: 'Byte-Exact Verification',
  },
  {
    dimension: 'Snapshot Provenance',
    traditional:
      'Live hyperlinks without cryptographic content freezing, vulnerable to drift or silent retraction.',
    ghostwriter: 'SSRF-guarded HTTPS retrieval with SHA-256 fingerprinting of raw extracted text.',
    impactBadge: 'SHA-256 Provenance',
  },
  {
    dimension: 'Contextual Framing',
    traditional:
      'Evaluates statements in isolation without systematically flagging omitted baselines or time horizons.',
    ghostwriter:
      'Isolates 5 structural context-gap categories (denominators, temporal baselines, selective subsets, definitions, missing conditions).',
    impactBadge: 'Structural Gap Analysis',
  },
  {
    dimension: 'Failure & Uncertainty',
    traditional:
      'May attempt best-guess answers or fail silently when sources are inaccessible or rate limits are hit.',
    ghostwriter:
      'Explicit fault isolation: surfaces PARTIAL_FAILURE, INSUFFICIENT_EVIDENCE, and uncertainty disclosures.',
    impactBadge: 'Explicit Failure States',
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
          Traditional workflows often reduce nuanced narratives to subjective labels. Ghostwriter
          operates as an evidence terminal with deterministic quotation matching and explicit
          provenance.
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
                Conventional Heuristic Workflows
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
