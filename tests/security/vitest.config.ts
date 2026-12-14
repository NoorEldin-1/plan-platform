import { defineConfig } from 'vitest/config';

// Unit half of the suite: ledger completeness against the code (no database, no containers).
export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.security.test.ts'],
  },
});
