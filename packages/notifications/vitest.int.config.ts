import { defineConfig } from 'vitest/config';

// Integration tests: a real Mailpit container (SMTP + HTTP API) via Testcontainers.
export default defineConfig({
  test: {
    include: ['src/**/*.int.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 60_000,
    hookTimeout: 240_000,
    fileParallelism: false,
  },
});
