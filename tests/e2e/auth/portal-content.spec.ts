import { createHash, randomUUID } from 'node:crypto';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import {
  BASE,
  DESKTOP,
  PASSWORD,
  PHONE,
  expectNoOverflow,
  membershipOf,
  msg,
  newContext,
  psql,
  q,
  settledAxe,
  signInContext,
  type Locale,
  type Viewport,
} from '../journey-helpers';
import { settleAnimations } from '../axe-settle';
import { ready, seedPrefs } from '../shell/helpers';
import { choose } from '../ui-controls';

/**
 * Client approval of content through the portal (task 3.3b) against the REAL stack: a client signs in through
 * Keycloak, sees only the content addressed to them, reviews the exact frozen version and decides through the
 * approval engine. The brand routes its content through a one-step template whose only approver is the client (the
 * `clientApproverIds` the content module froze into the request). Owner A froze and submits the version (the
 * approval screens of the staff app open the request, the content hook shares the version with the named client).
 */
const MARK = `pc${Date.now().toString(36)}`;
const CLIENT = 'clientA@orga.test';
const OWNER = 'ownerA@orga.test';
const TEMPLATE_KEY = `content-client-${MARK}`;
const TEMPLATE_NAME = `E2E client route ${MARK}`;
const ARABIC_COPY = 'إطلاق الربيع: خصم ٢٠٪ على كل المنتجات';

test.describe.configure({ mode: 'serial' });

const brand = randomUUID();
const account = randomUUID();
const template = randomUUID();

interface Post {
  id: string;
  version: string;
  title: string;
  requestId: string;
}
const posts: Record<'approve' | 'changes', Post> = {
  approve: {
    id: randomUUID(),
    version: randomUUID(),
    title: `Spring launch ${MARK}`,
    requestId: '',
  },
  changes: { id: randomUUID(), version: randomUUID(), title: `Summer sale ${MARK}`, requestId: '' },
};

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const o = value as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

function snapshotOf(p: Post) {
  return {
    schema: 1,
    postId: p.id,
    brandId: brand,
    revision: 1,
    title: p.title,
    brief: 'Seasonal campaign',
    caption: 'Fresh looks are here.',
    variants: [
      {
        socialAccountId: account,
        provider: 'mock',
        accountType: 'test',
        accountName: 'Acme Instagram',
        copy: 'Fresh looks are here.\n#fresh',
        media: [
          {
            assetId: randomUUID(),
            assetVersionId: randomUUID(),
            versionNo: 1,
            fileId: randomUUID(),
            fileName: 'hero.png',
            mimeType: 'image/png',
            sizeBytes: 2048,
            sha256: createHash('sha256').update('hero').digest('hex'),
            kind: 'image',
          },
        ],
      },
      {
        socialAccountId: randomUUID(),
        provider: 'mock',
        accountType: 'test',
        accountName: 'Acme Arabic',
        copy: ARABIC_COPY,
        media: [],
      },
    ],
  };
}

function seedClient(): string {
  const owner = membershipOf(OWNER);
  const org = psql(`SELECT organization_id FROM memberships WHERE id = ${q(owner)}`);
  const issuer = psql(`SELECT oidc_issuer FROM users WHERE lower(email) = 'ownera@orga.test'`);
  psql(`
    INSERT INTO users (id, oidc_issuer, oidc_subject, email, display_name)
    SELECT u, ${q(issuer)}, u::text, 'clienta@orga.test', 'Client A'
    FROM (SELECT gen_random_uuid() AS u) x
    WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(email) = 'clienta@orga.test')`);
  psql(`
    INSERT INTO memberships (organization_id, user_id)
    SELECT ${q(org)}, id FROM users WHERE lower(email) = 'clienta@orga.test'
      AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.organization_id = ${q(org)})`);
  const client = membershipOf(CLIENT);
  const clientRole = psql(
    `SELECT id FROM roles WHERE organization_id = ${q(org)} AND key = 'client'`,
  );
  psql(`
    INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type)
    SELECT ${q(org)}, ${q(client)}, ${q(clientRole)}, 'organization'
    WHERE NOT EXISTS (SELECT 1 FROM membership_role_grants WHERE membership_id = ${q(client)} AND revoked_at IS NULL)`);
  return client;
}

function seed(): void {
  const owner = membershipOf(OWNER);
  const org = psql(`SELECT organization_id FROM memberships WHERE id = ${q(owner)}`);
  const client = seedClient();
  const definition = {
    exceptionOwner: { type: 'role', roleKey: 'owner' },
    separationOfDuties: true,
    steps: [
      {
        key: 'client',
        name: 'Client approval',
        rule: { mode: 'any' },
        approvers: [{ type: 'request_list', field: 'clientApproverIds' }],
      },
    ],
  };
  psql(`
    INSERT INTO brands (id, organization_id, name, timezone, created_by_membership_id)
      VALUES (${q(brand)}, ${q(org)}, ${q(`Acme ${MARK}`)}, 'Africa/Cairo', ${q(owner)});
    INSERT INTO social_accounts (id, organization_id, provider, account_type, provider_account_id, display_name, test_mode, brand_id, connected_by_membership_id)
      VALUES (${q(account)}, ${q(org)}, 'mock', 'test', ${q(`acct-${MARK}`)}, 'Acme Instagram', true, ${q(brand)}, ${q(owner)});
    INSERT INTO approval_templates (id, organization_id, key, name, resource_type, latest_version)
      VALUES (${q(template)}, ${q(org)}, ${q(TEMPLATE_KEY)}, ${q(TEMPLATE_NAME)}, 'content_post', 1);
    INSERT INTO approval_template_versions (organization_id, template_id, version, definition)
      VALUES (${q(org)}, ${q(template)}, 1, ${q(JSON.stringify(definition))}::jsonb);
    INSERT INTO content_approval_settings (organization_id, brand_id, template_key, client_approval_required, client_recipient_ids, updated_by_membership_id)
      VALUES (${q(org)}, ${q(brand)}, ${q(TEMPLATE_KEY)}, true, ARRAY[${q(client)}]::uuid[], ${q(owner)});`);
  for (const p of Object.values(posts)) {
    const snap = snapshotOf(p);
    const hash = createHash('sha256').update(canonicalJson(snap)).digest('hex');
    psql(`
      INSERT INTO content_posts (id, organization_id, brand_id, title, brief, caption, status, owner_membership_id, created_by_membership_id, revision)
        VALUES (${q(p.id)}, ${q(org)}, ${q(brand)}, ${q(p.title)}, 'Seasonal campaign', 'Fresh looks are here.', 'in_production', ${q(owner)}, ${q(owner)}, 1);
      INSERT INTO content_versions (id, organization_id, post_id, version_no, revision, snapshot, content_hash, frozen_by_membership_id)
        VALUES (${q(p.version)}, ${q(org)}, ${q(p.id)}, 1, 1, ${q(JSON.stringify(snap))}::jsonb, ${q(hash)}, ${q(owner)});
      UPDATE content_posts SET status = 'in_review', current_version_id = ${q(p.version)} WHERE id = ${q(p.id)};`);
  }
}

async function signInOwner(browser: Browser): Promise<BrowserContext> {
  return signInContext(browser, OWNER, 'en', DESKTOP);
}

async function submit(page: Page, p: Post): Promise<void> {
  await page.goto('/approvals/mine');
  await ready(page);
  await page.getByTestId('new-request').click();
  const dialog = page.getByRole('dialog');
  await choose(dialog.getByTestId('submit-template'), { label: `${TEMPLATE_NAME} (content_post)` });
  await dialog.getByTestId('submit-resource-id').fill(p.id);
  await dialog.getByTestId('submit-revision').fill('1');
  await dialog.getByTestId('submit-data').fill('{}');
  await dialog.getByRole('button', { name: 'Submit', exact: true }).click();
  await Promise.race([
    page.waitForURL(/\/approvals\/requests\/[0-9a-f-]{36}$/),
    dialog
      .getByRole('alert')
      .waitFor()
      .then(async () => {
        throw new Error(`submit refused: ${await dialog.getByRole('alert').innerText()}`);
      }),
  ]);
  p.requestId = page.url().split('/').pop()!;
}

async function signInClient(
  browser: Browser,
  locale: Locale,
  viewport: Viewport,
): Promise<BrowserContext> {
  const context = await newContext(browser, viewport);
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(CLIENT);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/portal$/);
  if (locale !== 'en') await seedPrefs(context, BASE, { locale });
  await page.close();
  return context;
}

test('staff open the requests; the version is shared with the named client', async ({
  browser,
}) => {
  seed();
  const context = await signInOwner(browser);
  const page = await context.newPage();
  await submit(page, posts.approve);
  await submit(page, posts.changes);
  await context.close();
  const shares = psql(
    `SELECT count(*) FROM client_shares WHERE resource_type = 'content_version' AND unshared_at IS NULL AND resource_id IN (${q(posts.approve.version)}, ${q(posts.changes.version)}) AND project_id IS NULL`,
  );
  expect(shares).toBe('2');
});

for (const [name, locale, viewport] of [
  ['English desktop', 'en', DESKTOP],
  ['Arabic desktop (RTL)', 'ar', DESKTOP],
  ['English phone', 'en', PHONE],
  ['Arabic phone (RTL)', 'ar', PHONE],
] as const) {
  test(`client reviews the frozen content: ${name}`, async ({ browser }) => {
    const context = await signInClient(browser, locale, viewport);
    const page = await context.newPage();
    await page.goto('/portal/approvals');
    await ready(page);
    if (locale === 'ar') await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const item = page
      .getByTestId('portal-content-approval')
      .filter({ hasText: posts.approve.title });
    await expect(item).toHaveCount(1);
    await expect(page.getByTestId('portal-content-approval')).toHaveCount(2);
    await settleAnimations(page);
    await settledAxe(page);
    await expectNoOverflow(page);

    await item
      .getByRole('link', { name: new RegExp(msg(locale, 'portal.content.review')) })
      .click();
    await expect(page.getByTestId('portal-content-detail')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(posts.approve.title);
    await expect(page.getByTestId('portal-content-variant')).toHaveCount(2);
    await expect(page.getByTestId('portal-content-variant').nth(1)).toContainText(ARABIC_COPY);
    await expect(page.getByTestId('content-media-open')).toHaveCount(1);
    await expect(page.getByTestId('decision-approve')).toBeVisible();
    await settleAnimations(page);
    await settledAxe(page);
    await expectNoOverflow(page);
    await context.close();
  });
}

test('the client asks for changes with a comment and the post goes back to the author', async ({
  browser,
}) => {
  const context = await signInClient(browser, 'en', DESKTOP);
  const page = await context.newPage();
  await page.goto(`/portal/approvals/content/${posts.changes.requestId}`);
  await ready(page);
  await page.getByTestId('decision-changes').click();
  const dialog = page.getByRole('dialog');
  await settleAnimations(page);
  await settledAxe(page);
  await dialog.getByRole('textbox').fill('Please use the new logo');
  await dialog.getByRole('button', { name: msg('en', 'portal.decision.submit') }).click();
  await expect(page.getByText(msg('en', 'portal.decision.sent'))).toBeVisible();
  // the version closes for the client: back on the list with a read-only record, no review link
  await expect(page).toHaveURL(/\/portal\/approvals$/);
  await expect(page.getByTestId('content-record')).toContainText('Please use the new logo');
  await expect(page.getByRole('link', { name: new RegExp(posts.changes.title) })).toHaveCount(0);
  expect(psql(`SELECT status FROM content_posts WHERE id = ${q(posts.changes.id)}`)).toBe(
    'changes_requested',
  );
  await context.close();
});

test('the client approves the exact version and sees the outcome', async ({ browser }) => {
  const context = await signInClient(browser, 'en', DESKTOP);
  const page = await context.newPage();
  await page.goto(`/portal/approvals/content/${posts.approve.requestId}`);
  await ready(page);
  await page.getByTestId('decision-approve').click();
  await expect(page.getByText(msg('en', 'portal.decision.sent'))).toBeVisible();
  await expect(page).toHaveURL(/\/portal\/approvals$/);
  await expect(page.getByTestId('content-record').first()).toBeVisible();
  expect(
    psql(
      `SELECT status || '|' || (approved_version_id = ${q(posts.approve.version)})::text FROM content_posts WHERE id = ${q(posts.approve.id)}`,
    ),
  ).toBe('approved|true');
  await context.close();
});

test('a decided version is closed: the client gets a not-found page for the client', async ({
  browser,
}) => {
  const context = await signInClient(browser, 'en', DESKTOP);
  const page = await context.newPage();
  await page.goto(`/portal/approvals/content/${posts.approve.requestId}`);
  await ready(page);
  await expect(page.getByTestId('portal-content-not-found')).toBeVisible();
  await expect(page.getByText(posts.approve.title)).toHaveCount(0);
  await settleAnimations(page);
  await settledAxe(page);
  await context.close();
});
