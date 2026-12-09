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
          Investigate claims, uncover missing context, and trace conclusions back to their evidence.
        </p>

        <div className="hero-actions">
          <a href="/workspace" className="btn btn-hero-primary">
            <span>Start investigating</span>
            <span className="btn-icon" aria-hidden="true">
              →
            </span>
          </a>
          <button
            type="button"
            onClick={() => handleScrollTo('storytelling')}
            className="btn btn-hero-secondary"
            aria-label="Scroll to the interactive Titanic demonstration"
          >
            <span>Explore a demo</span>
          </button>
        </div>
        <a href="/?demo=d0000001-0000-4000-8000-000000000001#workspace" className="mi-cta-link">
          or view a sample report <span aria-hidden="true">→</span>
        </a>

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
