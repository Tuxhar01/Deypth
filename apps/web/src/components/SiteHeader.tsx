'use client';

import React, { useState } from 'react';

export function SiteHeader() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleScrollTo = (id: string) => {
    setMobileMenuOpen(false);
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth' });
    }
  };

  return (
    <header className="site-header" role="banner">
      <div className="header-inner">
        {/* Brand Identity */}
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
          <div className="brand-text-wrap">
            <span className="brand-name">Ghostwriter</span>
            <span className="brand-badge">SIGNAL LAB</span>
          </div>
        </a>

        {/* Desktop Navigation Links */}
        <nav className="desktop-nav" aria-label="Main Navigation">
          <button type="button" onClick={() => handleScrollTo('workspace')} className="nav-link">
            Investigation Workspace
          </button>
          <button type="button" onClick={() => handleScrollTo('storytelling')} className="nav-link">
            Verification Trail
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('differentiation')}
            className="nav-link"
          >
            Signal Architecture
          </button>
          <button type="button" onClick={() => handleScrollTo('context-gaps')} className="nav-link">
            Context Gaps
          </button>
        </nav>

        {/* Header Right Action */}
        <div className="header-actions">
          <span className="buildathon-pill">SV Buildathon &apos;26</span>
          <button
            type="button"
            onClick={() => {
              handleScrollTo('workspace');
              const textarea = document.getElementById('claim-text-input');
              if (textarea) textarea.focus();
            }}
            className="btn btn-header-cta"
          >
            <span>Investigate Claim</span>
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
            Investigation Workspace
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('storytelling')}
            className="mobile-nav-link"
          >
            Verification Trail
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('differentiation')}
            className="mobile-nav-link"
          >
            Signal Architecture
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('context-gaps')}
            className="mobile-nav-link"
          >
            Structural Context Gaps
          </button>
        </nav>
      )}
    </header>
  );
}
