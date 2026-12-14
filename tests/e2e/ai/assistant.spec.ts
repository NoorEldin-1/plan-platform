import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import {
  DESKTOP,
  PHONE,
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
 * The AI assistant (task 4.4) against the REAL stack with the in-process mock model: a task is decomposed, the
 * proposal is reviewed and approved, and the subtasks exist. Also: the "AI unavailable" state (the organization's
 * policy names a provider this deployment does not run, so the gateway answers 503) keeps normal flows reachable, a
 * role without `ai.use` gets the no-access state, and axe is clean in English, Arabic (RTL) and on a phone.
 * Everything runs in org B (owner B, and AI viewer B who holds no ai.use), which no other spec changes.
 */
const OWNER = 'ownerB@orgb.test';
const VIEWER = 'aiViewerB@orgb.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const CODE = `AI${MARK}`.slice(0, 6);

test.describe.configure({ mode: 'serial' });

let projectId = '';
let taskId = '';
const orgB = (): string =>
  psql(`SELECT organization_id FROM memberships WHERE id = ${q(membershipOf(OWNER))}`);

function setDefaultProvider(provider: string | null): void {
  psql(`
    INSERT INTO ai_policies (organization_id, default_provider) VALUES (${q(orgB())}, ${provider ? q(provider) : 'NULL'})
    ON CONFLICT (organization_id) DO UPDATE SET default_provider = EXCLUDED.default_provider`);
}

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  psql(`DELETE FROM tenant_feature_flags WHERE organization_id = ${q(orgB())} AND key = 'ai'`);
  setDefaultProvider(null);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(CODE)}, ${q(`AI launch ${MARK}`)}, id, '2026-12-01', '2027-06-30', 'active', 'members', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  taskId = psql(`
    WITH c AS (
      INSERT INTO project_task_counters (organization_id, project_id, last_number)
      SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
      ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
      RETURNING organization_id, project_id, last_number
    )
    INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id)
    SELECT c.organization_id, c.project_id, c.last_number, ${q(CODE)} || '-' || c.last_number, ${q(`Launch site ${MARK}`)},
           'todo', 'normal', ${q(owner)} FROM c
    RETURNING id`).split('\n')[0]!;
});

test.afterAll(() => {
  setDefaultProvider(null);
});

async function openAi(page: Page): Promise<void> {
  await page.goto('/ai');
  await ready(page);
}

const startsWith = (s: string): RegExp =>
  new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

async function chooseDecomposition(page: Page, locale: Locale): Promise<void> {
  await page
    .getByRole('button', { name: msg(locale, 'ai.capabilities.decomposition'), exact: true })
    .click();
  await page.getByRole('combobox', { name: startsWith(msg(locale, 'ai.fields.project')) }).click();
  await page.getByRole('option', { name: `${CODE} · AI launch ${MARK}`, exact: true }).click();
  // The first task of the project is picked once the list has loaded.
  await expect(
    page.getByRole('combobox', { name: startsWith(msg(locale, 'ai.fields.task')) }),
  ).toContainText(`Launch site ${MARK}`);
}

async function send(page: Page, locale: Locale, text: string): Promise<void> {
  await page.getByLabel(msg(locale, 'ai.composer.label'), { exact: true }).fill(text);
  await page.getByRole('button', { name: msg(locale, 'ai.composer.send'), exact: true }).click();
}

test('decomposition -> review -> approve creates the subtasks', async ({ browser }) => {
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  try {
    await page.goto('/dashboard');
    await ready(page);
    // The nav entry is real now (not "coming soon"): owner holds ai.use and the flag is on.
    await expect(page.locator('nav.sidebar [data-nav="ai"]')).toBeVisible();
    await openAi(page);
    await expect(
      page.getByRole('heading', { level: 1, name: msg('en', 'ai.title') }),
    ).toBeVisible();
    await expect(page.getByTestId('ai-state')).toHaveText(msg('en', 'ai.state.available'));
    await expect(page.getByTestId('ai-settings')).toBeVisible();
    await chooseDecomposition(page, 'en');
    await send(page, 'en', 'Split the launch into steps');

    const card = page.getByTestId('ai-proposal');
    await expect(card).toBeVisible();
    await expect(card).toContainText('tasks.create');
    await expect(card).toContainText(msg('en', 'ai.status.pending'));
    // Every answer carries its audit line (correlation id, model, redacted fields).
    await expect(page.getByTestId('ai-audit').last()).toContainText(msg('en', 'ai.audit.label'));
    const count = await card.locator('.ai-prop-items li').count();
    expect(count).toBeGreaterThan(0);
    // Nothing exists before the human approves.
    expect(psql(`SELECT count(*) FROM tasks WHERE parent_id = ${q(taskId)}`)).toBe('0');
    await settledAxe(page);

    // A proposal waits for its decision across a reload.
    await page.reload();
    await ready(page);
    const again = page.getByTestId('ai-proposal').last();
    await expect(again).toBeVisible();
    await expect(again).toContainText('tasks.create');
    expect(psql(`SELECT count(*) FROM tasks WHERE parent_id = ${q(taskId)}`)).toBe('0');

    await again.getByRole('button', { name: msg('en', 'ai.proposal.review') }).click();
    const dialog = page.getByRole('dialog', { name: msg('en', 'ai.proposal.review') });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('task.create');
    await settledAxe(page);
    await dialog.getByRole('button', { name: msg('en', 'ai.proposal.applyExactly') }).click();
    await expect(again.getByTestId('ai-applied')).toBeVisible();
    expect(psql(`SELECT count(*) FROM tasks WHERE parent_id = ${q(taskId)}`)).toBe(String(count));
    await expect(again.getByRole('button', { name: msg('en', 'ai.proposal.review') })).toHaveCount(
      0,
    );
  } finally {
    await context.close();
  }
});

test('AI unavailable: a banner, and the normal flows stay reachable', async ({ browser }) => {
  setDefaultProvider('ollama'); // not configured in this deployment -> 503 AI_UNAVAILABLE
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  try {
    await openAi(page);
    await chooseDecomposition(page, 'en');
    await send(page, 'en', 'Split the launch into steps');
    const banner = page.getByTestId('ai-unavailable');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(msg('en', 'ai.unavailableTitle'));
    await expect(page.getByTestId('ai-state')).toHaveText(msg('en', 'ai.state.unavailable'));
    await expect(page.getByLabel(msg('en', 'ai.composer.label'), { exact: true })).toBeDisabled();
    await settledAxe(page);
    await banner.getByRole('link', { name: msg('en', 'ai.continueWithoutAi') }).click();
    await expect(page).toHaveURL(/\/projects$/);
    await ready(page);
    await expect(page.getByRole('heading', { level: 1, name: /not found/i })).toHaveCount(0);
  } finally {
    setDefaultProvider(null);
    await context.close();
  }
});

test('a role without ai.use gets the no-access state and no nav entry', async ({ browser }) => {
  const context = await signInContext(browser, VIEWER, 'en', DESKTOP);
  const page = await context.newPage();
  try {
    await page.goto('/dashboard');
    await ready(page);
    await expect(page.locator('nav.sidebar [data-nav="ai"]')).toHaveCount(0);
    await openAi(page);
    await expect(
      page.getByRole('heading', { name: msg('en', 'states.noAccessTitle') }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: msg('en', 'ai.composer.send'), exact: true }),
    ).toHaveCount(0);
    await settledAxe(page);
  } finally {
    await context.close();
  }
});

for (const [locale, viewport, label] of [
  ['ar', DESKTOP, 'Arabic (RTL)'],
  ['en', PHONE, 'a phone'],
  ['ar', PHONE, 'Arabic on a phone'],
] as const) {
  test(`the workspace and a proposal are accessible in ${label}`, async ({ browser }) => {
    const context = await signInContext(browser, OWNER, locale, viewport);
    const page = await context.newPage();
    try {
      await openAi(page);
      if (locale === 'ar') await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await expectNoOverflow(page);
      await settledAxe(page);
      await chooseDecomposition(page, locale);
      await send(page, locale, 'Split the launch into steps');
      const card = page.getByTestId('ai-proposal').last();
      await expect(card).toBeVisible();
      await expectNoOverflow(page);
      await settledAxe(page);
      // Leave it unapplied: dismiss it so the task keeps only the subtasks of the approval test.
      await card.getByRole('button', { name: msg(locale, 'ai.proposal.dismiss') }).click();
      await expect(card.getByText(msg(locale, 'ai.rejected'))).toBeVisible();
    } finally {
      await context.close();
    }
  });
}
