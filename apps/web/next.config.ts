import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The dev badge overlaps the sidebar toggle and intercepts pointer events in E2E.
  devIndicators: false,
  // @plan/ui ships TypeScript source (just-in-time package).
  transpilePackages: ['@plan/ui'],
};

export default withNextIntl(nextConfig);
