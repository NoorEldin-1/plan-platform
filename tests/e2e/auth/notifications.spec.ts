import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready } from '../shell/helpers';

/**
 * Notifications & realtime against the REAL stack (Keycloak sign-in, API, worker, Postgres, Valkey, Mailpit),
 * in the `auth` Playwright project. Notifications are raised the way a feature module does it: a
 * `notification.requested` outbox event written to the database; the worker creates the in-app notification and
 * the e-mail and pushes it over Valkey to the API's Socket.IO gateway, which is what the page listens to.
 */
const API = process.env.API_URL ?? 'http://localhost:4000';
const MAILPIT = process.env.E2E_MAILPIT_URL ?? 'http://localhost:8025';
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
const MARK = `e2e${Date.now().toString(36)}`;

test.describe.configure({ mode: 'serial' });

function psql(statement: string): string {
  return execFileSync(
    'docker',
    [
      'exec',
      POSTGRES_CONTAINER,
      'psql',
      '-U',
      'postgres',
      '-d',
      'plan',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      statement,
    ],
    { stdio: 'pipe' },
  )
    .toString()
    .trim();
}
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Raises a notification for `emails` in the organization that `emails[0]` belongs to (what notify() writes). */
function raise(
  emails: string[],
  title: { en: string; ar: string },
  extra: { eventType?: string; link?: string } = {},
): void {
  psql(`
    INSERT INTO outbox_events (organization_id, event_type, payload)
    SELECT m.organization_id, 'notification.requested', jsonb_build_object(
      'version', 1,
      'eventType', ${q(extra.eventType ?? 'approval.requested')},
      'organizationName', o.name,
      'title', jsonb_build_object('en', ${q(title.en)}, 'ar', ${q(title.ar)}),
      'link', ${q(extra.link ?? '/approvals')},
      'data', '{}'::jsonb,
      'recipients', jsonb_build_array(jsonb_build_object('userId', u.id, 'email', u.email, 'locale', 'en')))
    FROM users u
    JOIN memberships m ON m.user_id = u.id
    JOIN organizations o ON o.id = m.organization_id
    WHERE lower(u.email) = lower(${q(emails[0]!)})`);
}

async function mailTo(email: string): Promise<{ Subject: string }[]> {
  const res = await fetch(`${MAILPIT}/api/v1/messages?limit=200`);
  const body = (await res.json()) as { messages: { Subject: string; To: { Address: string }[] }[] };
  return body.messages.filter((m) =>
    m.To.some((t) => t.Address.toLowerCase() === email.toLowerCase()),
  );
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function signedInContext(
  browser: Browser,
  email: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, email);
  return { context, page };
}

/** Minimal Socket.IO v4 client over Node's WebSocket: connects with `auth` and reports the server's answer. */
async function socketHandshake(
  auth: Record<string, string>,
): Promise<{ connected: boolean; code?: string }> {
  const url = `${API.replace(/^http/, 'ws')}/realtime/?EIO=4&transport=websocket`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(
      () => (ws.close(), reject(new Error('socket handshake timed out'))),
      10_000,
    );
    ws.onmessage = (m) => {
      const data = String(m.data);
      if (data.startsWith('0')) ws.send(`40${JSON.stringify(auth)}`);
      else if (data.startsWith('40')) {
        clearTimeout(timer);
        ws.close();
        resolve({ connected: true });
      } else if (data.startsWith('44')) {
        clearTimeout(timer);
        ws.close();
        resolve({
          connected: false,
          code: (JSON.parse(data.slice(2)) as { data?: { code?: string } }).data?.code,
        });
      }
    };
    ws.onerror = () => (clearTimeout(timer), reject(new Error('socket error')));
  });
}

test.afterAll(() => {
  try {
    psql(
      `DELETE FROM notification_deliveries WHERE event_type LIKE 'approval.%' AND dedup_key LIKE 'e2e-%'`,
    );
  } catch {
    /* stack already down */
  }
});

test.describe('Notifications with a real Keycloak session', () => {
  test('a notification raised after the page opened appears live: list, bell, toast, e-mail, no reload', async ({
    browser,
  }) => {
    const { context, page } = await signedInContext(browser, 'ownerA@orga.test');
    await page.goto('/notifications');
    await ready(page);
    await expect(page.getByTestId('live-status')).toHaveText('Live', { timeout: 30_000 });
    const title = `Approve the ${MARK} brief`;
    const before = (await mailTo('ownerA@orga.test')).length;

    raise(['ownerA@orga.test'], { en: title, ar: `وافق على موجز ${MARK}` });

    await expect(page.getByTestId('notification-item').filter({ hasText: title })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('notification-badge')).toHaveText(/^[1-9]/);
    await expect(page.getByRole('status').filter({ hasText: title }).first()).toBeVisible();
    await expect
      .poll(async () => (await mailTo('ownerA@orga.test')).length, { timeout: 30_000 })
      .toBeGreaterThan(before);
    expect((await mailTo('ownerA@orga.test')).some((m) => m.Subject.includes(title))).toBe(true);
    await context.close();
  });

  test('read state is saved on the server, syncs across tabs and survives a reload', async ({
    browser,
  }) => {
    const { context, page } = await signedInContext(browser, 'ownerA@orga.test');
    const second = await context.newPage();
    await page.goto('/notifications');
    await second.goto('/notifications');
    await ready(page);
    await ready(second);
    await expect(second.getByTestId('live-status')).toHaveText('Live', { timeout: 30_000 });
    await expect(page.getByTestId('live-status')).toHaveText('Live', { timeout: 30_000 });
    const title = `Review ${MARK} deck`;
    raise(['ownerA@orga.test'], { en: title, ar: `راجع ${MARK}` });
    const row = (p: Page) => p.getByTestId('notification-item').filter({ hasText: title });
    await expect(row(page)).toHaveAttribute('data-read', 'false', { timeout: 30_000 });
    await expect(row(second)).toHaveAttribute('data-read', 'false', { timeout: 30_000 });

    await row(page).getByRole('button', { name: 'Mark read' }).click();
    await expect(row(page)).toHaveAttribute('data-read', 'true');
    await expect(row(second)).toHaveAttribute('data-read', 'true', { timeout: 15_000 }); // pushed to the other tab
    await page.reload();
    await ready(page);
    await expect(row(page)).toHaveAttribute('data-read', 'true');
    await context.close();
  });

  test('organization isolation: another organization never sees it, and cannot join its realtime rooms', async ({
    browser,
  }) => {
    const a = await signedInContext(browser, 'ownerA@orga.test');
    const b = await signedInContext(browser, 'ownerB@orgb.test');
    await a.page.goto('/notifications');
    await b.page.goto('/notifications');
    await ready(b.page);
    await expect(b.page.getByTestId('live-status')).toHaveText('Live', { timeout: 30_000 });
    const secret = `Secret ${MARK} for org A`;
    raise(['ownerA@orga.test'], { en: secret, ar: `سر ${MARK}` });
    await expect(a.page.getByTestId('notification-item').filter({ hasText: secret })).toBeVisible({
      timeout: 30_000,
    });

    // B gets nothing, live or after a reload.
    await b.page.waitForTimeout(1500);
    await expect(b.page.getByText(secret)).toHaveCount(0);
    await b.page.reload();
    await ready(b.page);
    await expect(b.page.getByText(secret)).toHaveCount(0);

    // B's own token cannot open a socket for org A (same token, other organization id).
    const orgA = psql(
      `SELECT m.organization_id FROM memberships m JOIN users u ON u.id=m.user_id WHERE lower(u.email)='ownera@orga.test'`,
    );
    const ticket = await (await b.context.request.get('/rt/ticket')).json();
    expect(await socketHandshake({ token: ticket.token, orgId: ticket.orgId })).toEqual({
      connected: true,
    });
    expect(await socketHandshake({ token: ticket.token, orgId: orgA })).toEqual({
      connected: false,
      code: 'FORBIDDEN',
    });
    expect(await socketHandshake({ token: 'not-a-token', orgId: orgA })).toEqual({
      connected: false,
      code: 'UNAUTHENTICATED',
    });
    await a.context.close();
    await b.context.close();
  });

  test('delivery failures are visible to the organization owner only', async ({ browser }) => {
    const failedMail = `bounce-${MARK}@example.test`;
    psql(`
      INSERT INTO notification_deliveries (organization_id, recipient_user_id, recipient_email, event_type, dedup_key, channel, status, attempts, last_error, last_attempt_at)
      SELECT m.organization_id, u.id, ${q(failedMail)}, 'approval.requested', ${q(`e2e-${MARK}`)}, 'email', 'failed', 3, 'Mailbox unavailable (550)', now()
        FROM users u JOIN memberships m ON m.user_id = u.id WHERE lower(u.email) = 'ownera@orga.test'`);
    const owner = await signedInContext(browser, 'ownerA@orga.test');
    await owner.page.goto('/notifications');
    await ready(owner.page);
    const card = owner.page.getByTestId('delivery-failures');
    await expect(card).toContainText(failedMail);
    await expect(card).toContainText('Mailbox unavailable (550)');
    await owner.context.close();

    const member = await signedInContext(browser, 'memberA@orga.test');
    await member.page.goto('/notifications');
    await ready(member.page);
    await expect(
      member.page.getByRole('heading', { level: 1, name: 'Notifications' }),
    ).toBeVisible();
    await expect(member.page.getByTestId('delivery-failures')).toHaveCount(0);
    await expect(member.page.getByText(failedMail)).toHaveCount(0);
    const forbidden = await member.context.request.get(`${API}/api/v1/notifications/deliveries`, {
      failOnStatusCode: false,
    });
    expect([401, 403]).toContain(forbidden.status());
    await member.context.close();
  });

  test('Arabic: the notification and the preferences render in Arabic, RTL', async ({
    browser,
  }) => {
    const { context, page } = await signedInContext(browser, 'ownerA@orga.test');
    const title = `Arabic ${MARK}`;
    raise(['ownerA@orga.test'], { en: title, ar: `عنوان عربي ${MARK}` });
    await page.goto('/notifications');
    await ready(page);
    await expect(page.getByTestId('notification-item').filter({ hasText: title })).toBeVisible({
      timeout: 30_000,
    });
    await page.locator('#lang-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1, name: 'الإشعارات' })).toBeVisible();
    await expect(page.getByText(`عنوان عربي ${MARK}`)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'تفضيلات الإشعارات' })).toBeVisible();
    await context.close();
  });
});
