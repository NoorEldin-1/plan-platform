import { defineConfig } from 'vitest/config';

// Root Vitest workspace: every app/package with a vitest.config.ts is a project.
// CI/turbo run each package's own `test` script; this lets editors and
// `pnpm exec vitest` at the root see all projects at once.
export default defineConfig({
  test: {
    projects: ['apps/*/vitest.config.ts', 'packages/*/vitest.config.ts'],
  },
});
