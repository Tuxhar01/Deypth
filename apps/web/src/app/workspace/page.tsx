import React from 'react';
import type { Metadata } from 'next';
import { AppHeader } from '../../components/AppHeader';
import { WorkspaceClient } from '../../components/WorkspaceClient';

export const metadata: Metadata = {
  title: 'Workspace · Deypth',
  robots: { index: false, follow: false },
};

export default function WorkspacePage() {
  return (
    <div className="site-wrapper mi-site mi-app">
      <AppHeader current="workspace" />
      <main className="container" id="main-content">
        <h1 className="mi-app-title">Private workspace</h1>
        <WorkspaceClient />
      </main>
    </div>
  );
}
