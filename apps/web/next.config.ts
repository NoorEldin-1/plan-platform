import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

// Development convenience: share the repository `.env` with the API (never overrides variables already set).
const rootEnv = resolve(process.cwd(), '../../.env');
if (process.env.NODE_ENV !== 'production' && existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Isolated builds (parallel task E2E runs) must not share, and so clobber, the default `.next` output.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // Production image (infrastructure/prod/Dockerfile): a standalone server with only the traced files, traced from
  // the repository root so the workspace packages are included.
  ...(process.env.NEXT_OUTPUT === 'standalone'
    ? { output: 'standalone' as const, outputFileTracingRoot: resolve(process.cwd(), '../..') }
    : {}),
  experimental: {
    // Client router cache for dynamic pages: a page visited in the last 30 s is shown at once on a repeat click or
    // back/forward instead of waiting for the server again (the loading skeleton covers the first visit). Nothing
    // stale can outlive a change that matters: every server action that touches data, `router.refresh()` and any
    // cookie write invalidate the whole cache, sign-out is a full document navigation (the cache dies with the page),
    // and switching organization or previewing a role does `writeCookie` + `router.refresh()`.
    // src/lib/router-cache.test.ts pins both the setting and those invalidating call sites.
    staleTimes: { dynamic: 30 },
  },
  // The dev badge overlaps the sidebar toggle and intercepts pointer events in E2E.
  devIndicators: false,
  // @plan/ui ships TypeScript source (just-in-time package).
  transpilePackages: ['@plan/ui'],
  // No framework banner (`X-Powered-By: Next.js`).
  poweredByHeader: false,
  // Security headers on every response, assets included (kept equal to `staticSecurityHeaders` in
  // src/lib/security/csp.ts by a unit test; this file cannot import app modules). The per-request CSP with its nonce
  // is set in src/proxy.ts.
  async headers() {
    const headers = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      {
        key: 'Permissions-Policy',
        value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
      },
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
      { key: 'X-DNS-Prefetch-Control', value: 'off' },
    ];
    if (process.env.APP_URL?.trim().startsWith('https:')) {
      headers.push({
        key: 'Strict-Transport-Security',
        value: 'max-age=31536000; includeSubDomains',
      });
    }
    return [{ source: '/:path*', headers }];
  },
};

export default withNextIntl(nextConfig);
