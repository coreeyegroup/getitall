/**
 * Next.js settings for the console. Why it exists: the console is a static export (no Node server of its own) that
 * the API serves at /console from the same origin, so the session cookie and CSP stay simple and there is no extra
 * service to run. Must never: add server-side rendering, rewrites to other hosts, or remote images or fonts.
 */
export default {
  output: 'export',
  basePath: '/console',
  trailingSlash: true,
  images: { unoptimized: true },
  poweredByHeader: false,
  reactStrictMode: true,
  // Type checking runs in `npm run typecheck` (TypeScript 7); the build only bundles.
  typescript: { ignoreBuildErrors: true },
};
