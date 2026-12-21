import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import {
  DESKTOP,
  expectNoOverflow,
  membershipOf,
  msg,
  psql,
  q,
  settledAxe,
  signInContext,
  type Locale,
} from '../journey-helpers';
import { ready } from '../shell/helpers';

/**
 * The Plan Assistant (agent) against the REAL stack with the in-process mock model in agent mode: a `#tool` line in
 * the message makes the mock call that tool, so the flow is deterministic. A question gets an answer; a create
 * request shows an action card and NOTHING exists until Confirm; Cancel writes nothing; Arabic at 360px has no
 * overflow and axe is clean. Runs in org B with the `ai.agent` flag switched on for the spec only.
 */
const OWNER = 'ownerB@orgb.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const CODE = `AG${MARK}`.slice(0, 6);
const SMALL = { width: 360, height: 740 };

test.describe.configure({ mode: 'serial' });

let projectId = '';
const orgB = (): string =>
  psql(`SELECT organization_id FROM memberships WHERE id = ${q(membershipOf(OWNER))}`);

function setAgentFlag(on: boolean): void {
  psql(`
    INSERT INTO tenant_feature_flags (organization_id, key, enabled) VALUES (${q(orgB())}, 'ai.agent', ${on})
    ON CONFLICT (organization_id, key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`);
}

const tasksTitled = (title: string): string =>
  psql(`SELECT count(*) FROM tasks WHERE project_id = ${q(projectId)} AND title = ${q(title)}`);

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  setAgentFlag(true);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(CODE)}, ${q(`Agent project ${MARK}`)}, id, '2026-12-01', '2027-06-30', 'active', 'members', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
});

test.afterAll(() => {
  setAgentFlag(false);
});

async function openAssistant(page: Page, locale: Locale): Promise<void> {
  await page.goto(`/projects/${projectId}`);
  await ready(page);
  // the flag cache of the API is short; the button appears once the session sees the flag
  await expect(async () => {
    await page.reload();
    await ready(page);
    await expect(page.locator('#assistant-open')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.keyboard.press('Alt+KeyJ');
  await expect(page.getByRole('dialog', { name: msg(locale, 'assistant.title') })).toBeVisible();
}

async function ask(page: Page, locale: Locale, text: string): Promise<void> {
  const input = page.getByLabel(msg(locale, 'assistant.placeholder'), { exact: true });
  await input.fill(text);
  await page.getByRole('button', { name: msg(locale, 'assistant.send'), exact: true }).click();
}

const createLine = (title: string): string =>
  `#tool create_task ${JSON.stringify({ projectId, title })}`;

test('a question gets an answer; a create waits for Confirm, then the task exists', async ({
  browser,
}) => {
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  try {
    await openAssistant(page, 'en');
    const dialog = page.getByRole('dialog', { name: msg('en', 'assistant.title') });
    await ask(page, 'en', 'What is going on in this project?');
    await expect(dialog.locator('.as-bot').last()).toContainText(
      'What is going on in this project?',
    );
    await settledAxe(page);

    const title = `Agent task ${MARK}`;
    await ask(page, 'en', `Create it\n${createLine(title)}`);
    const card = dialog.getByTestId('assistant-action').last();
    await expect(card).toBeVisible();
    await expect(card).toContainText(title);
    await expect(card).toHaveAttribute('data-status', 'pending');
    expect(tasksTitled(title)).toBe('0');
    await settledAxe(page);

    await card.getByRole('button', { name: msg('en', 'assistant.confirm'), exact: true }).click();
    await expect(card).toHaveAttribute('data-status', 'confirmed');
    expect(tasksTitled(title)).toBe('1');
    const open = card.getByRole('link', { name: msg('en', 'assistant.openResult') });
    await expect(open).toHaveAttribute('href', /^\/tasks\//);

    // Escape closes the sheet and focus returns to the button
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('#assistant-open')).toBeFocused();
  } finally {
    await context.close();
  }
});

test('Cancel writes nothing', async ({ browser }) => {
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  try {
    await openAssistant(page, 'en');
    const title = `Cancelled ${MARK}`;
    await ask(page, 'en', createLine(title));
    const card = page.getByTestId('assistant-action').last();
    await card.getByRole('button', { name: msg('en', 'assistant.cancel'), exact: true }).click();
    await expect(card).toHaveAttribute('data-status', 'rejected');
    expect(tasksTitled(title)).toBe('0');
  } finally {
    await context.close();
  }
});

test('Arabic at 360px: full-screen sheet, no overflow, axe clean', async ({ browser }) => {
  const context = await signInContext(browser, OWNER, 'ar', SMALL);
  const page = await context.newPage();
  try {
    await openAssistant(page, 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const dialog = page.getByRole('dialog', { name: msg('ar', 'assistant.title') });
    const box = await dialog.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(SMALL.width - 1);
    await expect(dialog.getByText(msg('ar', 'assistant.example1'))).toBeVisible();
    await expectNoOverflow(page);
    await settledAxe(page);
    const title = `مهمة ${MARK}`;
    await ask(page, 'ar', createLine(title));
    const card = page.getByTestId('assistant-action').last();
    await expect(card).toContainText(msg('ar', 'assistant.status.pending'));
    await expectNoOverflow(page);
    await settledAxe(page);
    await card.getByRole('button', { name: msg('ar', 'assistant.cancel'), exact: true }).click();
    await expect(card).toHaveAttribute('data-status', 'rejected');
  } finally {
    await context.close();
  }
});
