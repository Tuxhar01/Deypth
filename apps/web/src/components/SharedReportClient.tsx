'use client';

import React, { useEffect, useState } from 'react';
import type { InvestigationResponse } from '../lib/api-types';
import { ReportExperience } from './report/ReportExperience';

/**
 * Reads the share token from the URL fragment (never sent to the server by the browser) and
 * sends it in a header. The fragment is cleared from the address bar after reading.
 */
export function SharedReportClient() {
  const [report, setReport] = useState<InvestigationResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = window.location.hash.replace(/^#/, '');
    if (!token) {
      setError('This share link is incomplete.');
      return;
    }
    window.history.replaceState(null, '', window.location.pathname);
    void (async () => {
      const res = await fetch('/api/shared', { headers: { 'X-Share-Token': token } });
      const body = await res.json();
      if (res.ok) setReport(body as InvestigationResponse);
      else setError((body as { message?: string }).message ?? 'This share link is not valid.');
    })();
  }, []);

  if (error) {
    return (
      <section className="auth-shell" role="alert" aria-labelledby="shared-error-heading">
        <h2 id="shared-error-heading">Shared report unavailable</h2>
        <p>{error}</p>
        <div className="auth-actions">
          <a href="/" className="btn btn-primary">
            Return to Deypth
          </a>
        </div>
      </section>
    );
  }
  if (!report) {
    return (
      <div className="skeleton-stack" role="status" aria-live="polite">
        <p className="muted">Loading shared report…</p>
        <div className="skeleton-line" style={{ width: '40%' }} />
        <div className="skeleton-card" />
        <div className="skeleton-card" />
      </div>
    );
  }
  return (
    <div>
      <div className="empty-state-box" role="note" style={{ borderStyle: 'solid' }}>
        Read-only shared snapshot. This report reflects preserved quotations and evaluation state at
        the time it was generated.
      </div>
      <ReportExperience response={report} onReset={() => window.location.assign('/')} />
    </div>
  );
}
