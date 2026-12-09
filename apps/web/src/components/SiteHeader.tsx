'use client';

import React, { useEffect, useState } from 'react';
import { DeypthLogo } from './DeypthLogo';
import { ThemeToggle } from './ThemeToggle';

/** Landing sections, shared by the header and the footer. */
export const SECTION_NAV = [
  { id: 'capabilities', label: 'Product' },
  { id: 'workspace', label: 'Investigate' },
  { id: 'storytelling', label: 'How It Works' },
  { id: 'differentiation', label: 'Methodology' },
  { id: 'context-gaps', label: 'Lens Coverage' },
] as const;

export function scrollToSection(id: string) {
  const element = document.getElementById(id);
  if (!element) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  element.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
}

export function SiteHeader() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const go = (id: string) => {
    setMobileMenuOpen(false);
    scrollToSection(id);
  };

  return (
    <header className={`site-header${scrolled ? ' site-header-scrolled' : ''}`} role="banner">
      <div className="header-inner">
        <div className="header-brand">
          <a href="/" className="brand-link" aria-label="Deypth home">
            <DeypthLogo variant="full" size="md" />
          </a>
        </div>

        <nav className="desktop-nav" aria-label="Main Navigation">
          {SECTION_NAV.map((n) => (
            <button key={n.id} type="button" onClick={() => go(n.id)} className="nav-link">
              {n.label}
            </button>
          ))}
        </nav>

        <div className="header-actions">
          <ThemeToggle />
          <a href="/workspace" className="btn btn-header-cta">
            <span>Open Workspace</span>
            <span className="btn-arrow" aria-hidden="true">
              →
            </span>
          </a>
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label={mobileMenuOpen ? 'Close Navigation Menu' : 'Open Navigation Menu'}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-nav"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          >
            <span className={`menu-icon-bar ${mobileMenuOpen ? 'bar-open-1' : ''}`} />
            <span className={`menu-icon-bar ${mobileMenuOpen ? 'bar-open-2' : ''}`} />
          </button>
        </div>
      </div>

      {mobileMenuOpen && (
        <nav id="mobile-nav" className="mobile-nav" aria-label="Mobile Navigation">
          {SECTION_NAV.map((n) => (
            <button key={n.id} type="button" onClick={() => go(n.id)} className="mobile-nav-link">
              {n.label}
            </button>
          ))}
          <a href="/workspace" className="mobile-nav-link">
            Workspace
          </a>
        </nav>
      )}
    </header>
  );
}
