import React from 'react';
import { AppHeader } from '../components/AppHeader';

export default function NotFoundPage() {
  return (
    <div className="site-wrapper mi-site mi-app">
      <AppHeader current="workspace" />
      <main className="container" id="main-content">
        <section className="auth-shell" aria-labelledby="not-found-heading">
          <span className="badge-status badge-neutral">404 · Not found</span>
          <h1 id="not-found-heading" className="mi-app-title" style={{ marginTop: '0.75rem' }}>
            Page not found
          </h1>
          <p className="composer-lead">
            The requested investigation or workspace view does not exist or may have expired.
          </p>
          <div className="auth-actions">
            <a href="/workspace" className="btn btn-primary">
              Open workspace
            </a>
            <a href="/" className="btn btn-secondary">
              Go to public demo
            </a>
          </div>
        </section>
      </main>
    </div>
  );
}
