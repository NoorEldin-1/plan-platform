import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Acceptance scenarios (spec p.17): real PostgreSQL 16 (Testcontainers), the real Nest app from apps/api,
// a local OIDC issuer. One database for the whole run; every test file builds its own tenants.
export default defineConfig({
  test: {
    include: ['**/*.acceptance.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    globalSetup: ['./support/global-setup.ts'],
    setupFiles: ['./support/setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 240_000,
    fileParallelism: false,
  },
  // SWC emits decorator metadata, which NestJS dependency injection needs.
  plugins: [
    swc.vite({
      module: { type: 'es6' },
      jsc: {
        target: 'es2022',
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
});
