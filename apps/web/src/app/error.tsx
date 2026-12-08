'use client';

import React from 'react';
import { AppHeader } from '../components/AppHeader';

export default function GlobalErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="site-wrapper mi-site mi-app">
      <AppHeader current="workspace" />
      <main className="container" id="main-content">
        <section className="auth-shell" role="alert" aria-labelledby="app-error-heading">
          <span className="badge-status badge-danger">Application error</span>
          <h1 id="app-error-heading" className="mi-app-title" style={{ marginTop: '0.75rem' }}>
            Something went wrong
          </h1>
          <p className="composer-lead">
            {error.message || 'An unexpected interface error interrupted this view.'}
          </p>
          <div className="auth-actions">
            <button type="button" className="btn btn-primary" onClick={reset}>
              Try again
            </button>
            <a href="/" className="btn btn-secondary">
              Return home
            </a>
          </div>
        </section>
      </main>
    </div>
  );
}
