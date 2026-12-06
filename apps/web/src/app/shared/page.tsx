import React from 'react';
import type { Metadata } from 'next';
import { SharedReportClient } from '../../components/SharedReportClient';

export const metadata: Metadata = {
  title: 'Shared report · Deypth',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function SharedReportPage() {
  return (
    <main className="container" id="main-content">
      <p>
        <a href="/">← Deypth</a>
      </p>
      <h1>Shared investigation report</h1>
      <SharedReportClient />
    </main>
  );
}
