import { defineConfig, devices, type Project } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3000';

/**
 * Real-stack mode (`node scripts/e2e-stack.mjs`, and the CI e2e job): Postgres, Valkey, Keycloak, API and web are
 * running, so the real sign-in specs exist. Without it they are simply not part of the run (never "skipped").
 */
const STACK = process.env.E2E_STACK === '1';
/** A production web build made WITHOUT NEXT_PUBLIC_ENABLE_DEV_TOOLS (see tests/e2e/shell/dev-tools-prod.spec.ts). */
const PROD_BASE_URL = process.env.E2E_PROD_BASE_URL;

// Specs in auth/, acceptance/, invitations/, admin/, automation/, ai/, mcp/ and matrix/ need the real stack (API + Keycloak):
// anything placed under those folders is stack-only, so mock-only specs must live elsewhere.
const STACK_ONLY = /[\\/](auth|acceptance|invitations|admin|automation|ai|mcp|matrix)[\\/]/;
/** Only the spec files: helper modules beside them (tests/e2e/matrix/routes.ts, support.ts) are not tests. */
const STACK_ONLY_SPECS =
  /[\\/](auth|acceptance|invitations|admin|automation|ai|mcp|matrix)[\\/].*\.spec\.ts$/;
const PROD_ONLY = /dev-tools-prod\.spec\.ts$/;
/** Task 4.10: the production images behind nginx over https (CI `prod-like` job, infrastructure/prod/ci/prod-like.sh). */
const PROD_LIKE_BASE_URL = process.env.E2E_PROD_LIKE_BASE_URL;
const PROD_LIKE_ONLY = /[\\/]prod-like[\\/]/;

/**
 * By-design exclusions, expressed as tags instead of runtime `test.skip` so the report never contains skipped tests:
 *  - `@desktop`: needs the desktop layout (collapsible sidebar, its toggle, the role label in the top bar).
 *    On a phone the sidebar is a fixed bottom bar with no toggle and no group headings.
 *  - `@mobile`: asserts that bottom-bar layout, so it only exists for the phone viewport.
 */
const projects: Project[] = [
  {
    name: 'chromium',
    use: { ...devices['Desktop Chrome'] },
    testIgnore: [STACK_ONLY, PROD_ONLY, PROD_LIKE_ONLY],
    grepInvert: /@mobile/,
  },
  {
    name: 'mobile',
    use: { ...devices['Pixel 7'] },
    testIgnore: [STACK_ONLY, PROD_ONLY, PROD_LIKE_ONLY],
    grepInvert: /@desktop/,
  },
];

if (STACK) {
  // One real Keycloak login flow is enough (and the suite mutates shared DB state), so desktop only.
  projects.push({
    name: 'auth',
    use: { ...devices['Desktop Chrome'] },
    testMatch: STACK_ONLY_SPECS,
  });
}

if (PROD_BASE_URL) {
  projects.push({
    name: 'prod-no-devtools',
    use: { ...devices['Desktop Chrome'], baseURL: PROD_BASE_URL },
    testMatch: PROD_ONLY,
  });
}

if (PROD_LIKE_BASE_URL) {
  projects.push({
    name: 'prod-like',
    use: { ...devices['Desktop Chrome'], baseURL: PROD_LIKE_BASE_URL },
    testMatch: PROD_LIKE_ONLY,
  });
}

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: process.env.E2E_OUTPUT_DIR ?? 'test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // No retries anywhere: a flaky test must fail the gate, not be masked (PLAN §1.3).
  retries: 0,
  reporter: [
    process.env.CI ? ['github'] : ['list'],
    ['html', { open: 'never' }],
    // CI shards write blob reports; the e2e-report job merges them into one HTML report.
    ...(process.env.CI && process.env.PLAYWRIGHT_BLOB_OUTPUT_DIR ? ([['blob']] as const) : []),
    ...(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME ? ([['json']] as const) : []),
  ],
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects,
  webServer: process.env.E2E_NO_SERVER
    ? undefined
    : {
        command: 'pnpm --filter @plan/web dev',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
