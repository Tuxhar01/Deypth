'use client';

import React, { useState } from 'react';
import { DeypthLogo } from './DeypthLogo';

export function SiteHeader() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleScrollTo = (id: string) => {
    setMobileMenuOpen(false);
    const element = document.getElementById(id);
    if (element) {
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      element.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
    }
  };

  return (
    <header className="site-header" role="banner">
      <div className="header-inner">
        {/* Brand Identity */}
        <div className="header-brand">
          <a
            href="#main-content"
            className="brand-link"
            onClick={() => handleScrollTo('main-content')}
            aria-label="Deypth — Go beyond the surface (Scroll to top)"
          >
            <DeypthLogo variant="full" size="md" />
          </a>
        </div>

        {/* Desktop Navigation Links */}
        <nav className="desktop-nav" aria-label="Main Navigation">
          <button type="button" onClick={() => handleScrollTo('workspace')} className="nav-link">
            Investigation
          </button>
          <button type="button" onClick={() => handleScrollTo('storytelling')} className="nav-link">
            How It Works
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('differentiation')}
            className="nav-link"
          >
            Methodology
          </button>
          <button type="button" onClick={() => handleScrollTo('context-gaps')} className="nav-link">
            Context Gaps
          </button>
        </nav>

        {/* Header Right Action */}
        <div className="header-actions">
          <button
            type="button"
            onClick={() => {
              handleScrollTo('workspace');
              const textarea = document.getElementById('claim-text-input');
              if (textarea) textarea.focus({ preventScroll: true });
            }}
            className="btn btn-header-cta"
          >
            <span>Investigate a Claim</span>
            <span className="btn-arrow" aria-hidden="true">
              ↓
            </span>
          </button>

          {/* Mobile Menu Toggle */}
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label={mobileMenuOpen ? 'Close Navigation Menu' : 'Open Navigation Menu'}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          >
            <span className={`menu-icon-bar ${mobileMenuOpen ? 'bar-open-1' : ''}`} />
            <span className={`menu-icon-bar ${mobileMenuOpen ? 'bar-open-2' : ''}`} />
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <nav className="mobile-nav" aria-label="Mobile Navigation">
          <button
            type="button"
            onClick={() => handleScrollTo('workspace')}
            className="mobile-nav-link"
          >
            Investigation
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('storytelling')}
            className="mobile-nav-link"
          >
            How It Works
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('differentiation')}
            className="mobile-nav-link"
          >
            Methodology
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('context-gaps')}
            className="mobile-nav-link"
          >
            Context Gaps
          </button>
        </nav>
      )}
    </header>
  );
}
