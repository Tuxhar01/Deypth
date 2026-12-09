import React from 'react';
import type { Metadata } from 'next';
import './globals.css';
import './midnight.css';
import './editorial.css';

const THEME_INIT_SCRIPT = `(()=>{try{var k='deypth_theme';var p=localStorage.getItem(k)||'system';var d=p==='dark'||(p!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var t=d?'dark':'light';document.documentElement.dataset.theme=t;document.documentElement.dataset.themePreference=p;document.documentElement.style.colorScheme=t;}catch(e){}})();`;

export const metadata: Metadata = {
  title: 'Deypth — Beyond what is said.',
  description:
    'Evidence & Narrative Intelligence Platform. Investigate claims with verified quotations, framed context, and traceable evidence.',
  applicationName: 'Deypth',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
      { url: '/icon.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    title: 'Deypth — Beyond what is said.',
    description:
      'Evidence & Narrative Intelligence Platform. Investigate claims with verified quotations, framed context, and traceable evidence.',
    siteName: 'Deypth',
    type: 'website',
  },
  twitter: {
    card: 'summary',
    title: 'Deypth — Beyond what is said.',
    description:
      'Evidence & Narrative Intelligence Platform. Investigate claims with verified quotations, framed context, and traceable evidence.',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
