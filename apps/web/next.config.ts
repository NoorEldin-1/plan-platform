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
  // The dev badge overlaps the sidebar toggle and intercepts pointer events in E2E.
  devIndicators: false,
  // @plan/ui ships TypeScript source (just-in-time package).
  transpilePackages: ['@plan/ui'],
};

export default withNextIntl(nextConfig);
