'use client';

import React, { useEffect, useState } from 'react';
import type { InvestigationResponse } from '../lib/api-types';
import { InvestigationSummary } from './InvestigationSummary';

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

  if (error) return <p role="alert">{error}</p>;
  if (!report) return <p>Loading shared report…</p>;
  return <InvestigationSummary response={report} onReset={() => window.location.assign('/')} />;
}
