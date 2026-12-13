import { defineConfig } from 'vitest/config';

// Integration tests: a real Meilisearch (CI service container, MEILISEARCH_URL / MEILISEARCH_API_KEY).
export default defineConfig({
  test: {
    include: ['src/**/*.int.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
