'use client';

import React from 'react';

interface MatrixRow {
  dimension: string;
  traditional: string;
  deypth: string;
  impactBadge: string;
}

const COMPARISON_ROWS: MatrixRow[] = [
  {
    dimension: 'Investigation Scope',
    traditional:
      'Often collapses complex claims into a single binary verdict without separating factual accuracy from framing.',
    deypth:
      'Dual-axis assessment: Atomic Factual Veracity evaluated separately from Framing Fidelity.',
    impactBadge: 'Dual-Axis Separation',
  },
  {
    dimension: 'Quotation Verification',
    traditional:
      'Generative paraphrasing or unverified citations that may diverge from the underlying source text.',
    deypth:
      'Deterministic character-offset span verification against preserved source snapshot text.',
    impactBadge: 'Exact Span Verification',
  },
  {
    dimension: 'Snapshot Provenance',
    traditional:
      'Live hyperlinks without cryptographic content freezing, vulnerable to drift or silent retraction.',
    deypth: 'SSRF-guarded HTTPS retrieval with SHA-256 fingerprinting of raw extracted text.',
    impactBadge: 'SHA-256 Provenance',
  },
  {
    dimension: 'Contextual Framing',
    traditional:
      'Evaluates statements in isolation without systematically flagging omitted baselines or time horizons.',
    deypth:
      'Flags 5 context-gap types during comparison (missing qualifiers, omitted time periods, changed denominators, selective cropping, missing surrounding text). Only verified framing evidence or computation establishes a finding.',
    impactBadge: 'Structural Gap Analysis',
  },
  {
    dimension: 'Failure & Uncertainty',
    traditional:
      'May attempt best-guess answers or fail silently when sources are inaccessible or rate limits are hit.',
    deypth:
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
          Traditional workflows often reduce nuanced narratives to subjective labels. Deypth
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
              <th scope="col" className="col-deypth col-ghostwriter">
                <span className="deypth-th-badge ghostwriter-th-badge">Deypth Platform</span>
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
                <td className="cell-deypth cell-ghostwriter">
                  <div className="status-check-row">
                    <span className="check-icon" aria-hidden="true">
                      ✓
                    </span>
                    <span className="text-primary font-medium">{row.deypth}</span>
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
