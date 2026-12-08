import React from 'react';
import type { Metadata } from 'next';
import { AppHeader } from '../../components/AppHeader';
import { SharedReportClient } from '../../components/SharedReportClient';

export const metadata: Metadata = {
  title: 'Shared report · Deypth',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function SharedReportPage() {
  return (
    <div className="site-wrapper mi-site mi-app">
      <AppHeader current="shared" />
      <main className="container" id="main-content">
        <h1 className="mi-app-title">Shared investigation report</h1>
        <SharedReportClient />
      </main>
    </div>
  );
}
