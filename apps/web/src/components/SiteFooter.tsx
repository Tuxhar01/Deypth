'use client';

import React from 'react';

export function SiteFooter() {
  const handleScrollTo = (id: string) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <footer className="site-footer" role="contentinfo">
      <div className="footer-top-row">
        {/* Brand & Mission */}
        <div className="footer-brand-col">
          <div className="brand-link">
            <div className="brand-mark" aria-hidden="true">
              <span className="crosshair-h" />
              <span className="crosshair-v" />
              <span className="brand-dot" />
            </div>
            <span className="brand-name">Ghostwriter v2</span>
          </div>
          <p className="footer-mission-text">
            Reconstructing missing context, omitted evidence, and misleading framing with
            deterministic verification. Engineered for Silicon Valley Buildathon 2026.
          </p>
          <div className="footer-badge-wrap">
            <span className="buildathon-badge">Target Submission: December 15, 2026</span>
          </div>
        </div>

        {/* Quick Nav Columns */}
        <div className="footer-nav-col">
          <h4 className="footer-nav-heading">Platform</h4>
          <ul className="footer-nav-list">
            <li>
              <button
                type="button"
                onClick={() => handleScrollTo('workspace')}
                className="footer-link-btn"
              >
                Investigation Workspace
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => handleScrollTo('storytelling')}
                className="footer-link-btn"
              >
                5-Stage Verification Trail
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => handleScrollTo('differentiation')}
                className="footer-link-btn"
              >
                Architecture Matrix
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => handleScrollTo('context-gaps')}
                className="footer-link-btn"
              >
                Structural Context Gaps
              </button>
            </li>
          </ul>
        </div>

        <div className="footer-nav-col">
          <h4 className="footer-nav-heading">Guarantees</h4>
          <ul className="footer-nav-list">
            <li className="footer-guarantee-item">
              <span className="check-bullet" aria-hidden="true">
                ✓
              </span>
              <span>Exact Quotation Matching</span>
            </li>
            <li className="footer-guarantee-item">
              <span className="check-bullet" aria-hidden="true">
                ✓
              </span>
              <span>SHA-256 Snapshot Fingerprinting</span>
            </li>
            <li className="footer-guarantee-item">
              <span className="check-bullet" aria-hidden="true">
                ✓
              </span>
              <span>SSRF-Aware HTTPS Retrieval</span>
            </li>
            <li className="footer-guarantee-item">
              <span className="check-bullet" aria-hidden="true">
                ✓
              </span>
              <span>Explicit Uncertainty Reporting</span>
            </li>
          </ul>
        </div>
      </div>

      <div className="footer-bottom-strip">
        <div className="footer-meta-left">
          <span>&copy; 2026 Ghostwriter Investigation Engine. MIT License.</span>
        </div>
        <div className="footer-meta-right">
          <span>Deterministic Evidence Verification Architecture</span>
        </div>
      </div>
    </footer>
  );
}
