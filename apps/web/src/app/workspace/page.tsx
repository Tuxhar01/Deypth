import React from 'react';
import type { Metadata } from 'next';
import { WorkspaceClient } from '../../components/WorkspaceClient';

export const metadata: Metadata = {
  title: 'Workspace · Deypth',
  robots: { index: false, follow: false },
};

export default function WorkspacePage() {
  return (
    <div className="site-wrapper mi-site mi-app">
      <WorkspaceClient />
    </div>
  );
}
