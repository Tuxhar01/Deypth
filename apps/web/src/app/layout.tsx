import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Ghostwriter v2 — Serious AI Investigation Platform',
  description:
    'Reconstructing missing context, omitted evidence, and misleading framing with deterministic verification.',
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
