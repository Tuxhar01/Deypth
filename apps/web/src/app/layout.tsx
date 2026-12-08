import type { Metadata } from 'next';
import './globals.css';
import './midnight.css';

export const metadata: Metadata = {
  title: 'Deypth — Go beyond the surface.',
  description:
    'Investigate claims with source-backed evidence, verified quotations, and deeper context. See what the surface leaves out.',
  applicationName: 'Deypth',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
      { url: '/icon.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    title: 'Deypth — Go beyond the surface.',
    description:
      'Investigate claims with source-backed evidence, verified quotations, and deeper context. See what the surface leaves out.',
    siteName: 'Deypth',
    type: 'website',
  },
  twitter: {
    card: 'summary',
    title: 'Deypth — Go beyond the surface.',
    description:
      'Investigate claims with source-backed evidence, verified quotations, and deeper context. See what the surface leaves out.',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
