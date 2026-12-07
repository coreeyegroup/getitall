/**
 * Root layout of the console: page language, title and the single stylesheet.
 *
 * Why it exists: Next.js needs one root layout; it also keeps the console out of search engines.
 * Purpose: <html>/<body> wrapper, metadata, global CSS.
 * Must never: load fonts, scripts or images from another origin (the API's Content-Security-Policy forbids it).
 * Dependencies: next, ./globals.css. Consumers: every console page.
 */
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'GETITALL console', template: '%s · GETITALL console' },
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body>{children}</body>
    </html>
  );
}
