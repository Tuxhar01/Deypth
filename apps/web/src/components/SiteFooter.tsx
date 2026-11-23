'use client';

import React from 'react';
import { DeypthLogo } from './DeypthLogo';

export function SiteFooter() {
  const handleScrollTo = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
    }
  };

  return (
    <footer className="site-footer" role="contentinfo">
      <div className="footer-top-row">
        {/* Brand & Tagline */}
        <div className="footer-brand-wrap">
          <a
            href="#main-content"
            className="brand-link"
            onClick={() => handleScrollTo('main-content')}
            aria-label="Deypth — Go beyond the surface (Scroll to top)"
          >
            <DeypthLogo variant="full" size="md" />
          </a>
          <p className="footer-tagline">Go beyond the surface.</p>
        </div>

        {/* Navigation links to actual page sections */}
        <nav className="footer-nav" aria-label="Footer Navigation">
          <button
            type="button"
            onClick={() => handleScrollTo('workspace')}
            className="footer-nav-link"
          >
            Investigation
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('storytelling')}
            className="footer-nav-link"
          >
            How It Works
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('differentiation')}
            className="footer-nav-link"
          >
            Methodology
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('context-gaps')}
            className="footer-nav-link"
          >
            Context Gaps
          </button>
        </nav>
      </div>

      <div className="footer-bottom-strip">
        <div className="footer-meta-left">
          <span>&copy; 2026 Deypth</span>
        </div>
        <div className="footer-meta-right">
          <button
            type="button"
            onClick={() => handleScrollTo('differentiation')}
            className="footer-meta-link"
          >
            Verification Methodology
          </button>
        </div>
      </div>
    </footer>
  );
}
