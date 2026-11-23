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
        {/* Brand & Tagline */}
        <div className="footer-brand-wrap">
          <a
            href="#main-content"
            className="brand-link"
            onClick={() => handleScrollTo('main-content')}
          >
            <div className="brand-mark" aria-hidden="true">
              <span className="crosshair-h" />
              <span className="crosshair-v" />
              <span className="brand-dot" />
            </div>
            <span className="brand-name">Ghostwriter</span>
          </a>
          <p className="footer-tagline">Evidence over assumptions.</p>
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
          <span>&copy; 2026 Ghostwriter</span>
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
