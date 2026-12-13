import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// The penetration suite proper: the real API (Nest), the real worker, PostgreSQL 16 with the real migrations and
// roles, an S3-compatible store and Valkey (Testcontainers). CI job `security` only.
export default defineConfig({
  test: {
    include: ['**/*.security.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    globalSetup: ['./support/global-setup.ts'],
    setupFiles: ['./support/setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 300_000,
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
