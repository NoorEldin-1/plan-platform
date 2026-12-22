import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import {
  BASE,
  DESKTOP,
  PASSWORD,
  PHONE,
  expectNoOverflow,
  membershipOf,
  msg,
  psql,
  q,
  signInContext,
  type Locale,
} from '../journey-helpers';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * Automation builder UI (task 4.2) against the REAL stack (Keycloak, web, API with RLS and the automation engine
 * running in the API). A workflow is built and published with the keyboard only, a task created through the API
 * triggers it, and its run and steps show up; a second workflow fails, lands in the failed-run queue and is replayed.
 * Access: a role without `automation.read` gets the no-access state; with the `automation` flag off the pages are a
 * 404 (checked in organization B, so no other spec sees the flag change). Axe: EN, AR/RTL, phone and dark.
 */
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const OWNER_B = 'ownerB@orgb.test';
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const API = process.env.API_URL ?? 'http://localhost:4000';
const WEB_CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET ?? 'plan-web-dev-secret';
const MARK = Date.now().toString(36).toUpperCase().slice(-5);

test.describe.configure({ mode: 'serial' });

const ids = { project: '', okWorkflow: '', failWorkflow: '', failedRun: '', okRun: '' };
const orgOf = (email: string): string =>
  psql(
    `SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );

async function apiAs(email: string) {
  const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'plan-web',
      client_secret: WEB_CLIENT_SECRET,
      username: email,
      password: PASSWORD,
      scope: 'openid email profile',
    }),
  });
  const token = ((await res.json()) as { access_token?: string }).access_token;
  expect(token, `token for ${email}`).toBeTruthy();
  const orgId = orgOf(email);
  return async <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => {
    const r = await fetch(`${API}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'x-org-id': orgId,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    expect(r.status, `${method} ${path}: ${text}`).toBeLessThan(300);
    return (text ? JSON.parse(text) : {}) as T;
  };
}

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  ids.project = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q('A' + MARK)}, ${q('Automation E2E ' + MARK)}, id, '2026-01-01', '2027-06-30', 'active', 'org', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
});

test.afterAll(() => {
  try {
    // Leave no enabled workflow behind (later task events in organization A would only record skipped runs).
    const wfs = [ids.okWorkflow, ids.failWorkflow].filter(Boolean);
    if (wfs.length)
      psql(
        `UPDATE workflows SET enabled = false WHERE id = ANY(ARRAY[${wfs.map(q).join(',')}]::uuid[])`,
      );
    psql(
      `DELETE FROM tenant_feature_flags WHERE organization_id = ${q(orgOf(OWNER_B))} AND key = 'automation'`,
    );
    psql(
      `UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(ids.project)} AND status <> 'archived'`,
    );
  } catch {
    /* stack already down */
  }
});

/** Focuses a control and acts on it with keys only (no pointer events anywhere in the build). */
async function press(page: Page, testId: string, key = 'Enter'): Promise<void> {
  const el = page.getByTestId(testId);
  await el.focus();
  await page.keyboard.press(key);
}
async function typeInto(page: Page, testId: string, text: string): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.type(text);
}
/** A design-system Select driven by type-ahead (keyboard), then checked. */
async function chooseByKeys(page: Page, testId: string, text: string, value: string) {
  const select = page.getByTestId(testId);
  await select.focus();
  await page.keyboard.type(text);
  await expect(select).toHaveAttribute('data-value', value);
}

async function pollUntil(page: Page, url: string, locator: () => ReturnType<Page['locator']>) {
  await expect
    .poll(
      async () => {
        await page.goto(url);
        await ready(page);
        return locator().count();
      },
      { timeout: 60_000, intervals: [1000, 2000, 3000] },
    )
    .toBeGreaterThan(0);
}

test('build and publish a workflow with the keyboard only, trigger it and see the run', async ({
  browser,
}) => {
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  const owner = membershipOf(OWNER);

  await page.goto('/automation');
  await ready(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Automation');
  await expect(page.locator('nav.sidebar [data-nav="automation"]')).toBeVisible();
  await press(page, 'new-workflow');
  await expect(page).toHaveURL(/\/automation\/new$/);
  await ready(page);
  // The route skeleton commits (and the URL changes) before the form exists: wait for the form to take focus.
  await expect(page.getByTestId('describe-text')).toBeFocused();

  // The description comes first; the manual form is below it, and Enter submits its name.
  await page.getByTestId('workflow-name').focus();
  await page.keyboard.type(`Notify ${MARK}`);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/automation\/[0-9a-f-]{36}$/);
  ids.okWorkflow = page.url().split('/').pop()!;
  await ready(page);
  await expect(page.getByTestId('published-version')).toHaveText('Never published');

  // Trigger (selected by default): a task is created.
  await chooseByKeys(page, 'trigger-event', 'task.created', 'task.created');

  // Condition: only tasks of this spec's project.
  await press(page, 'add-condition');
  await typeInto(page, 'condition-path', 'payload.projectId');
  await typeInto(page, 'condition-value', ids.project);

  // Action: notify the owner.
  await chooseByKeys(page, 'new-action-key', 'Send a', 'notification.send');
  await press(page, 'add-action');
  await typeInto(page, 'input-recipientMembershipIds', owner);
  await typeInto(page, 'input-title', `Automation ${MARK} {{trigger.payload.code}}`);

  // A second action, moved up and removed again from the ordered step list.
  await chooseByKeys(page, 'new-action-key', 'Create', 'task.create');
  await press(page, 'add-action');
  const steps = page.getByTestId('step-list').getByTestId('step');
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(3)).toContainText('Create a task');
  await page.getByRole('button', { name: 'Move Action 2 up' }).focus();
  await page.keyboard.press('Enter');
  await expect(steps.nth(2)).toContainText('Create a task');
  await expect(page.getByTestId('builder-status')).toHaveText('Action 2 moved');
  await page.getByRole('button', { name: 'Remove Action 1' }).focus();
  await page.keyboard.press('Enter');
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(2)).toContainText('Send a notification');
  // The canvas shows the same steps.
  await expect(page.getByTestId('workflow-canvas').locator('.au-node')).toHaveCount(3);

  // A value that does not parse is never saved: the field says so and Save refuses until it is fixed or removed.
  await chooseByKeys(page, 'new-action-key', 'Request', 'approval.request');
  await press(page, 'add-action');
  await typeInto(page, 'input-resourceRevision', 'abc');
  await expect(page.getByText('Enter a number or a reference')).toBeVisible();
  await press(page, 'save');
  await expect(page.getByTestId('field-errors')).toBeVisible();
  await expect(page.getByTestId('published-version')).toHaveText('Never published');
  await page.getByRole('button', { name: 'Remove Action 2' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('field-errors')).toHaveCount(0);
  await expect(steps).toHaveCount(3);

  await press(page, 'validate');
  await expect(page.getByTestId('validation-ok')).toBeVisible();

  await press(page, 'publish');
  const dialog = page.getByRole('dialog', { name: 'Publish v1?' });
  await expect(dialog).toContainText('Publish v1?');
  await dialog.getByRole('button', { name: 'Publish' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('published-version')).toHaveText('Published v1');

  await press(page, 'toggle-enabled');
  await expect(page.getByTestId('enabled-state')).toHaveText('Enabled');

  // Trigger it: a task created through the API in the project.
  const api = await apiAs(OWNER);
  await api('POST', `/projects/${ids.project}/tasks`, { title: `Automation trigger ${MARK}` });

  const runs = `/automation/${ids.okWorkflow}/runs`;
  await pollUntil(page, runs, () =>
    page.getByTestId('run-row').filter({ has: page.locator('[data-status="succeeded"]') }),
  );
  const row = page.getByTestId('run-row').first();
  await expect(row).toContainText('Event: Task created');
  await expect(row).toContainText('v1');
  ids.okRun = (await row.getAttribute('data-run-id'))!;
  await row.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/runs/${ids.okRun}$`));
  await ready(page);
  await expect(page.getByTestId('run-version')).toHaveText('v1');
  await expect(page.getByTestId('run-retry-count')).toHaveText('0 of 2');
  await expect(page.getByTestId('run-actor')).not.toBeEmpty();
  const step = page.getByTestId('run-step');
  await expect(step).toHaveCount(1);
  await expect(step).toHaveAttribute('data-status', 'succeeded');
  await expect(step).toContainText('Send a notification');
  // A successful run cannot be replayed.
  await expect(page.getByTestId('replay')).toHaveCount(0);

  // Filters live in the URL.
  await page.goto('/automation?state=enabled&q=' + encodeURIComponent(`Notify ${MARK}`));
  await ready(page);
  await expect(page.getByTestId('workflow-row')).toHaveCount(1);
  await expect(page.getByTestId('workflow-state')).toHaveAttribute('data-value', 'enabled');
  await page.goto('/automation?state=draft&q=' + encodeURIComponent(`Notify ${MARK}`));
  await ready(page);
  await expect(page.getByTestId('workflow-row')).toHaveCount(0);
  await context.close();
});

test('a failed run lands in the failed-run queue and is replayed after a confirmation', async ({
  browser,
}) => {
  const api = await apiAs(OWNER);
  // Creating a task in a project that does not exist is refused (404): a permanent failure, no retries.
  const wf = await api<{ id: string; version: number }>('POST', '/automation/workflows', {
    name: `Failing ${MARK}`,
    definition: {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.projectId', op: 'eq', value: ids.project }],
      actions: [
        {
          key: 'task.create',
          input: { projectId: '00000000-0000-4000-8000-000000000000', title: 'Never' },
        },
      ],
    },
  });
  ids.failWorkflow = wf.id;
  const published = await api<{ version: number }>(
    'POST',
    `/automation/workflows/${wf.id}/publish`,
    { expectedVersion: wf.version },
  );
  await api('POST', `/automation/workflows/${wf.id}/enable`, {
    expectedVersion: published.version,
  });
  await api('POST', `/projects/${ids.project}/tasks`, { title: `Automation failure ${MARK}` });

  await expect
    .poll(
      () =>
        psql(
          `SELECT id FROM workflow_runs WHERE workflow_id = ${q(wf.id)} AND status IN ('failed', 'blocked') LIMIT 1`,
        ),
      { timeout: 60_000, intervals: [1000, 2000] },
    )
    .toMatch(/^[0-9a-f-]{36}$/);
  ids.failedRun = psql(
    `SELECT id FROM workflow_runs WHERE workflow_id = ${q(wf.id)} AND status IN ('failed', 'blocked') LIMIT 1`,
  );

  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  await page.goto('/automation');
  await ready(page);
  await page.getByTestId('failed-queue-link').click();
  await expect(page).toHaveURL(/\/automation\/failed$/);
  await ready(page);
  const row = page.locator(`[data-testid="run-row"][data-run-id="${ids.failedRun}"]`);
  await expect(row).toContainText(`Failing ${MARK}`);
  await expect(row.getByTestId('sanitized-error')).toBeVisible();
  await row.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/automation/${wf.id}/runs/${ids.failedRun}$`));
  await ready(page);
  await expect(page.getByTestId('run-error')).not.toBeEmpty();
  // A refused call (404) is recorded as a denied step: permanent, never retried.
  await expect(page.getByTestId('run-step').first()).toHaveAttribute('data-status', 'denied');
  await expect(page.getByTestId('run-step').first()).toContainText('Denied');
  await expect(page.getByTestId('run-step').getByTestId('sanitized-error')).toBeVisible();

  // Cancelling the confirmation does nothing.
  await page.getByTestId('replay').click();
  await expect(page.getByRole('dialog', { name: 'Replay this run?' })).toContainText(
    'Replay this run?',
  );
  await page
    .getByRole('dialog', { name: 'Replay this run?' })
    .getByRole('button', { name: 'Cancel' })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/runs/${ids.failedRun}$`));

  await page.getByTestId('replay').click();
  await page
    .getByRole('dialog', { name: 'Replay this run?' })
    .getByRole('button', { name: 'Replay' })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/automation/${wf.id}/runs/(?!${ids.failedRun})[0-9a-f-]{36}$`),
  );
  await ready(page);
  await expect(page.getByTestId('replay-of')).toHaveAttribute(
    'href',
    `/automation/${wf.id}/runs/${ids.failedRun}`,
  );
  await expect(page.getByTestId('run-trigger')).toContainText('Replay');
  expect(
    psql(`SELECT count(*) FROM workflow_runs WHERE replay_of_run_id = ${q(ids.failedRun)}`),
  ).toBe('1');
  await context.close();
});

test('webhook hooks: the secret is shown once, rotation asks first', async ({ browser }) => {
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const page = await context.newPage();
  await page.goto('/automation');
  await ready(page);
  const panel = page.getByTestId('hooks-panel');
  await panel.getByTestId('hook-name').fill(`Inbound ${MARK}`);
  await panel.getByRole('button', { name: 'Create hook' }).click();
  const dialog = page.getByRole('dialog', { name: 'Copy the secret now' });
  await expect(dialog).toContainText('Copy the secret now');
  const first = await dialog.getByTestId('hook-secret').inputValue();
  expect(first).toMatch(/^whsec_/);
  // Esc and the close button do not lose the secret: the dialog stays and reminds the user to copy it.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog.getByTestId('secret-warning')).toBeVisible();
  await expect(dialog.getByTestId('hook-secret')).toHaveValue(first);
  await dialog.getByTestId('copy-secret').click();
  await expect(dialog.getByTestId('copy-status')).toHaveText('Copied to the clipboard.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(first);
  await dialog.getByRole('button', { name: 'I have copied the secret' }).click();
  await expect(page.getByTestId('hook-secret')).toHaveCount(0);
  // The secret is not on the page any more.
  await expect(page.locator('body')).not.toContainText(first);

  const row = panel.getByTestId('hook-row').filter({ hasText: `Inbound ${MARK}` });
  await row.getByRole('button', { name: 'Rotate secret' }).click();
  await expect(
    page.getByRole('dialog', { name: `Rotate the secret of Inbound ${MARK}?` }),
  ).toContainText(`Rotate the secret of Inbound ${MARK}?`);
  await page
    .getByRole('dialog', { name: `Rotate the secret of Inbound ${MARK}?` })
    .getByRole('button', { name: 'Rotate secret' })
    .click();
  await expect(page.getByRole('dialog', { name: 'Copy the secret now' })).toContainText(
    'Copy the secret now',
  );
  const second = await page.getByTestId('hook-secret').inputValue();
  expect(second).toMatch(/^whsec_/);
  expect(second).not.toBe(first);
  await page
    .getByRole('dialog', { name: 'Copy the secret now' })
    .getByRole('button', { name: 'I have copied the secret' })
    .click();
  await context.close();
});

test('a role without automation.read gets no access and no navigation entry', async ({
  browser,
}) => {
  const context = await signInContext(browser, MEMBER, 'en', DESKTOP);
  const page = await context.newPage();
  await page.goto('/dashboard');
  await ready(page);
  await expect(page.locator('nav.sidebar [data-nav="automation"]')).toHaveCount(0);
  for (const path of ['/automation', `/automation/${ids.okWorkflow}`, '/automation/failed']) {
    await page.goto(path);
    await ready(page);
    await expect(page.getByText(msg('en', 'states.noAccessTitle'))).toBeVisible();
    await expect(page.getByTestId('workflow-table')).toHaveCount(0);
    await expect(page.getByTestId('builder-toolbar')).toHaveCount(0);
  }
  await context.close();
});

test('with the automation flag off the pages are a 404 and the entry is hidden', async ({
  browser,
}) => {
  const orgB = orgOf(OWNER_B);
  psql(
    `INSERT INTO tenant_feature_flags (organization_id, key, enabled) VALUES (${q(orgB)}, 'automation', false) ON CONFLICT (organization_id, key) DO UPDATE SET enabled = EXCLUDED.enabled`,
  );
  const context = await signInContext(browser, OWNER_B, 'en', DESKTOP);
  const page = await context.newPage();
  try {
    // The web server caches flag answers for a few seconds: reload until the change shows (bounded).
    await expect
      .poll(
        async () => {
          await page.goto('/automation');
          await ready(page);
          return page.getByRole('heading', { name: /not found/i }).count();
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);
    await expect(page.locator('nav.sidebar [data-nav="automation"]')).toHaveCount(0);
    for (const path of [
      '/automation/new',
      '/automation/failed',
      '/automation/00000000-0000-4000-8000-000000000000',
      '/automation/00000000-0000-4000-8000-000000000000/runs',
    ]) {
      await page.goto(path);
      await ready(page);
      await expect(page.getByRole('heading', { level: 1, name: /not found/i })).toHaveCount(1);
    }
  } finally {
    psql(
      `DELETE FROM tenant_feature_flags WHERE organization_id = ${q(orgB)} AND key = 'automation'`,
    );
    await context.close();
  }
});

for (const variant of [
  { name: 'English desktop', locale: 'en' as Locale, viewport: DESKTOP, theme: 'light' as const },
  {
    name: 'Arabic (RTL) desktop',
    locale: 'ar' as Locale,
    viewport: DESKTOP,
    theme: 'light' as const,
  },
  { name: 'Arabic on a phone', locale: 'ar' as Locale, viewport: PHONE, theme: 'light' as const },
  { name: 'English dark', locale: 'en' as Locale, viewport: DESKTOP, theme: 'dark' as const },
]) {
  test(`accessibility: ${variant.name}`, async ({ browser }) => {
    const context = await signInContext(browser, OWNER, variant.locale, variant.viewport);
    await seedPrefs(context, BASE, { locale: variant.locale, theme: variant.theme });
    const page = await context.newPage();
    const pages = [
      '/automation',
      `/automation/${ids.okWorkflow}`,
      `/automation/${ids.okWorkflow}/runs`,
      `/automation/${ids.okWorkflow}/runs/${ids.okRun}`,
      `/automation/${ids.failWorkflow}/runs/${ids.failedRun}`,
      '/automation/failed',
      '/automation/new',
    ];
    for (const path of pages) {
      await page.goto(path);
      await ready(page);
      await expect(page.locator('html')).toHaveAttribute(
        'dir',
        variant.locale === 'ar' ? 'rtl' : 'ltr',
      );
      await expect(page.locator('html')).toHaveAttribute('data-theme', variant.theme);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      if (variant.viewport === PHONE) await expectNoOverflow(page);
      await settleAnimations(page);
      await expectNoSeriousA11yViolations(page);
    }
    if (variant.locale === 'ar') {
      await page.goto('/automation');
      await ready(page);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        msg('ar', 'automation.title'),
      );
    }
    await context.close();
  });
}
