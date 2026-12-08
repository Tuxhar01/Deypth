import React from 'react';
import { DeypthLogo } from './DeypthLogo';

/** Header for the Workspace and shared-report pages: same identity as the landing page. */
export function AppHeader({ current }: { current: 'workspace' | 'shared' }) {
  return (
    <header className="site-header" role="banner">
      <div className="header-inner">
        <div className="header-brand">
          <a href="/" className="brand-link" aria-label="Deypth home">
            <DeypthLogo variant="full" size="md" />
          </a>
        </div>
        <nav className="mi-app-nav" aria-label="Main Navigation">
          <a href="/#capabilities" className="nav-link">
            Product
          </a>
          <a href="/#workspace" className="nav-link">
            Investigate
          </a>
          <a
            href="/workspace"
            className="nav-link"
            aria-current={current === 'workspace' ? 'page' : undefined}
          >
            Workspace
          </a>
        </nav>
      </div>
    </header>
  );
}
