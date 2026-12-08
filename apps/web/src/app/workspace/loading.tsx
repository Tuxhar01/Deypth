import React from 'react';
import { AppHeader } from '../../components/AppHeader';

export default function WorkspaceLoading() {
  return (
    <div className="site-wrapper mi-site mi-app">
      <AppHeader current="workspace" />
      <main className="container" id="main-content">
        <h1 className="mi-app-title">Private workspace</h1>
        <div className="skeleton-stack" role="status" aria-live="polite">
          <p>Loading workspace…</p>
          <div className="skeleton-line" style={{ width: '40%' }} />
          <div className="skeleton-card" />
          <div className="skeleton-card" />
        </div>
      </main>
    </div>
  );
}
