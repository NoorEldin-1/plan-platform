import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { landing, ROUTES } from './routes';
import { matrixFixtures, roleCtx, ROLES, signedIn, visit } from './support';

/**
 * Route x role, desktop EN: every route of the app opened by every default role. The expected outcome (renders /
 * no-access / not-found, and where a redirect lands) follows from the page's own permission gate and the permissions
 * the API grants the role, so the matrix fails when a page shows something to a role that must not see it, or hides it
 * from one that may.
 */
for (const role of ROLES) {
  test.describe(`role ${role}`, () => {
    for (const route of ROUTES) {
      test(`${route.template}`, async ({ browser }) => {
        const f = matrixFixtures();
        const ctx = await roleCtx(role);
        const want = route.expect(ctx, f);
        const context = await signedIn(browser, role);
        const page = await context.newPage();
        const seen = await visit(page, route.url(f));
        expect({ kind: seen.kind, at: seen.at }, `HTTP ${seen.status}`).toEqual({
          kind: want.kind,
          at: landing(route, want, f),
        });
        await context.close();
      });
    }
  });
}
