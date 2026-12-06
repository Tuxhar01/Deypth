import React from 'react';
import type { Metadata } from 'next';
import { WorkspaceClient } from '../../components/WorkspaceClient';

export const metadata: Metadata = {
  title: 'Workspace · Deypth',
  robots: { index: false, follow: false },
};

export default function WorkspacePage() {
  return (
    <main className="container" id="main-content">
      <p>
        <a href="/">← Deypth</a>
      </p>
      <h1>Private workspace</h1>
      <WorkspaceClient />
    </main>
  );
}
