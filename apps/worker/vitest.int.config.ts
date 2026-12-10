import { defineConfig } from 'vitest/config';

// Integration tests: real PostgreSQL 16 + Valkey + Mailpit (Testcontainers), one set for the whole run.
export default defineConfig({
  test: {
    include: ['src/**/*.int.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    globalSetup: ['./src/testing/global-setup.ts'],
    testTimeout: 90_000,
    hookTimeout: 240_000,
    fileParallelism: false,
  },
});
