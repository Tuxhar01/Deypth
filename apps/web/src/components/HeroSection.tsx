'use client';

import React from 'react';
import { HeroSignalVisual } from './HeroSignalVisual';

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
    <section className="hero-section" aria-labelledby="hero-headline">
      <div className="hero-content">
        {/* Editorial Eyebrow Tag */}
        <div className="hero-eyebrow">
          <span className="eyebrow-dot" aria-hidden="true" />
          <span className="eyebrow-text">DEYPTH · CONTEXTUAL INVESTIGATION PLATFORM</span>
        </div>

        {/* Major Editorial Headline */}
        <h1 id="hero-headline" className="hero-title">
          Truth is rarely the whole story.
        </h1>

        {/* Supporting Proposition */}
        <p className="hero-subtitle">
          Deypth reconstructs the context behind online claims — tracing sources, verifying
          quotations, and exposing what misleading framing leaves out.
        </p>

        {/* Hero Actions */}
        <div className="hero-actions">
          <button
            type="button"
            onClick={() => handleScrollTo('workspace', true)}
            className="btn btn-hero-primary"
            aria-label="Scroll to investigation workspace and begin investigating a claim"
          >
            <span>Investigate a Claim</span>
            <span className="btn-icon" aria-hidden="true">
              →
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleScrollTo('storytelling')}
            className="btn btn-hero-secondary"
            aria-label="Scroll to scroll-storytelling section to see how Deypth works"
          >
            <span>See How It Works</span>
            <span className="btn-icon" aria-hidden="true">
              ↓
            </span>
          </button>
        </div>

        {/* Trust & Guarantee Strip */}
        <div className="hero-trust-strip">
          <div className="trust-item">
            <span className="trust-check" aria-hidden="true">
              ✓
            </span>
            <span className="trust-label">Exact Quotation Span Verification</span>
          </div>
          <div className="trust-divider" aria-hidden="true">
            /
          </div>
          <div className="trust-item">
            <span className="trust-check" aria-hidden="true">
              ✓
            </span>
            <span className="trust-label">SHA-256 Fingerprinted Evidence Snapshots</span>
          </div>
          <div className="trust-divider" aria-hidden="true">
            /
          </div>
          <div className="trust-item">
            <span className="trust-check" aria-hidden="true">
              ✓
            </span>
            <span className="trust-label">5 Structural Context-Gap Vectors</span>
          </div>
        </div>
      </div>

      {/* Visual Composition */}
      <div className="hero-visual-wrap">
        <HeroSignalVisual />
      </div>
    </section>
  );
}
