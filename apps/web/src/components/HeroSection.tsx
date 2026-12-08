'use client';

import React from 'react';
import { EvidenceDeconstruction } from './EvidenceDeconstruction';

export function HeroSection() {
  const handleScrollTo = (id: string, focusInput = false) => {
    const el = document.getElementById(id);
    if (el) {
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
      if (focusInput) {
        setTimeout(() => {
          const textarea = document.getElementById('claim-text-input');
          if (textarea) textarea.focus({ preventScroll: true });
        }, 400);
      }
    }
  };

  return (
    <section className="hero-section mi-hero" aria-labelledby="hero-headline">
      <div className="hero-content">
        <div className="hero-eyebrow">
          <span className="eyebrow-dot" aria-hidden="true" />
          <span className="eyebrow-text">Evidence &amp; Narrative Intelligence.</span>
        </div>

        <h1 id="hero-headline" className="hero-title">
          Truth is rarely the whole story.
        </h1>

        <p className="hero-subtitle">
          Investigate claims. Uncover missing context. Compare narratives. Review before you
          publish.
        </p>

        <div className="hero-actions">
          <a href="/workspace" className="btn btn-hero-primary">
            <span>Open Workspace</span>
            <span className="btn-icon" aria-hidden="true">
              →
            </span>
          </a>
          <button
            type="button"
            onClick={() => handleScrollTo('workspace', true)}
            className="btn btn-hero-secondary"
            aria-label="Scroll to the investigation form and begin investigating a claim"
          >
            <span>Investigate a Claim</span>
          </button>
          <a
            href="/?demo=d0000001-0000-4000-8000-000000000001#workspace"
            className="btn btn-hero-secondary"
          >
            <span>View a sample report</span>
          </a>
        </div>

        <ul className="hero-trust-strip mi-proof" aria-label="What every report shows">
          <li className="trust-item">
            <span className="trust-check" aria-hidden="true">
              ✓
            </span>
            <span className="trust-label">Quotations verified verbatim in stored snapshots</span>
          </li>
          <li className="trust-item">
            <span className="trust-check" aria-hidden="true">
              ✓
            </span>
            <span className="trust-label">Uncertainty and coverage disclosed per claim</span>
          </li>
          <li className="trust-item">
            <span className="trust-check" aria-hidden="true">
              ✓
            </span>
            <span className="trust-label">Technical failures never shown as verdicts</span>
          </li>
        </ul>
      </div>

      <div className="hero-visual-wrap">
        <EvidenceDeconstruction />
      </div>
    </section>
  );
}
