import React from 'react';
import { DeypthLogo } from './DeypthLogo';
import { ThemeToggle } from './ThemeToggle';

/** Header for the Workspace and shared-report pages: same identity and clear core workflows. */
export function AppHeader({ current }: { current: 'workspace' | 'shared' }) {
  return (
    <header className="site-header" role="banner">
      <div className="header-inner">
        <div className="header-brand">
          <a href="/" className="brand-link" aria-label="Deypth home">
            <DeypthLogo variant="full" size="md" showTagline />
          </a>
        </div>
        <div className="header-actions">
          <nav className="mi-app-nav" aria-label="Main Navigation">
            <a href="/workspace?mode=investigate" className="nav-link">
              Investigate
            </a>
            <a href="/workspace?mode=compare" className="nav-link">
              Compare
            </a>
            <a href="/workspace?mode=review" className="nav-link">
              Review
            </a>
            <a
              href="/workspace?mode=library"
              className="nav-link"
              aria-current={current === 'workspace' ? 'page' : undefined}
            >
              Library
            </a>
            <a href="/#workspace" className="nav-link">
              Public Demo
            </a>
          </nav>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
