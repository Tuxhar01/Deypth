'use client';

import React from 'react';
import { DeypthLogo } from './DeypthLogo';
import { SECTION_NAV, scrollToSection } from './SiteHeader';

export function SiteFooter() {
  return (
    <footer className="site-footer" role="contentinfo">
      <div className="footer-top-row">
        <div className="footer-brand-wrap">
          <a href="/" className="brand-link" aria-label="Deypth home">
            <DeypthLogo variant="full" size="md" />
          </a>
          <p className="footer-tagline">Evidence &amp; Narrative Intelligence.</p>
        </div>

        <nav className="footer-nav" aria-label="Footer Navigation">
          {SECTION_NAV.map((n) => (
            <button
              key={n.id}
              type="button"
              onClick={() => scrollToSection(n.id)}
              className="footer-nav-link"
            >
              {n.label}
            </button>
          ))}
          <a href="/workspace" className="footer-nav-link">
            Workspace
          </a>
        </nav>
      </div>

      <div className="footer-bottom-strip">
        <div className="footer-meta-left">
          <span>&copy; 2026 Deypth</span>
        </div>
        <div className="footer-meta-right">
          <span>Demo reports are offline fixtures and are labelled as such.</span>
        </div>
      </div>
    </footer>
  );
}
