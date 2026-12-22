import { execFileSync } from 'node:child_process';
import { expect, type Browser, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready } from '../shell/helpers';

/**
 * Files against the REAL stack (Keycloak sign-in, API, worker, Postgres, SeaweedFS, ClamAV): the browser hashes the
 * file, PUTs it to the presigned URL, the API verifies it, the worker scans it, and only then it can be downloaded.
 * Deliverables are created directly in the database (superuser); everything else goes through the UI and the API.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
const MARK = `e2e${Date.now().toString(36)}`;

test.describe.configure({ mode: 'serial' });

let seq = 0;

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

/** A project owned by ownerA with one deliverable; returns both ids. */
function createProjectWithDeliverable(title: string): { projectId: string; deliverableId: string } {
  seq += 1;
  const code = `F${MARK.slice(-3).toUpperCase()}${seq}`.slice(0, 6);
  const projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility)
    SELECT m.organization_id, '${code}', '${title}', m.id, '2026-12-14', '2027-03-31', 'active', 'org'
    FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = 'ownera@orga.test'
    RETURNING id`).split('\n')[0]!;
  // Nobody sees a project they are not in: put the whole organization on its team.
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT p.organization_id, p.id, m.id, 'contributor'
      FROM projects p JOIN memberships m ON m.organization_id = p.organization_id
     WHERE p.id = '${projectId}'
    ON CONFLICT DO NOTHING`);
  const deliverableId = psql(`
    INSERT INTO deliverables (organization_id, project_id, name)
    SELECT organization_id, id, 'Brand guide' FROM projects WHERE id = '${projectId}' RETURNING id`).split(
    '\n',
  )[0]!;
  return { projectId, deliverableId };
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

async function open(browser: Browser, projectId: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, 'ownerA@orga.test');
  await page.goto(`/projects/${projectId}/overview`);
  await ready(page);
  await expect(page.getByTestId('project-files')).toBeVisible();
  return page;
}

const PNG = (fill: number): Buffer =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, fill),
  ]);
/** The standard antivirus test string, assembled at runtime (workstation antivirus must not flag this source). */
const EICAR = [
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}',
  '$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!',
  '$H+H*',
].join('');

test.describe('Files with a real Keycloak session', () => {
  test('upload creates versions; each is scanned before it can be downloaded', async ({
    browser,
  }) => {
    const { projectId } = createProjectWithDeliverable(`Files ${MARK}`);
    const page = await open(browser, projectId);
    const input = page.locator('[data-testid^="upload-"][data-testid$="-input"]').first();

    await page.getByTestId('version-note').fill('first cut');
    await input.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG(1) });
    // uploaded and scanned (the worker + ClamAV), then listed as version 1 with an enabled download
    await expect(page.getByTestId('upload-status').first()).toContainText('Clean', {
      timeout: 120_000,
    });
    const rows = page.getByTestId('version-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('first cut');
    await expect(rows.first().getByTestId('scan-badge')).toHaveText('Clean');
    await expect(rows.first().getByTestId('download')).toBeEnabled();

    await input.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG(2) });
    await expect(page.getByTestId('version-row')).toHaveCount(2, { timeout: 120_000 });
    await expect(page.getByTestId('version-row').first()).toHaveAttribute('data-version', '2');
    await expect(page.getByTestId('version-row').nth(1)).toHaveAttribute('data-version', '1');

    // the download is a short-lived signed URL that serves the bytes as an attachment
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('version-row').nth(1).getByTestId('download').click(),
    ]);
    expect(download.suggestedFilename()).toBe('logo.png');
    await page.context().close();
  });

  test('a disallowed type and a malware file are refused, and never become downloadable', async ({
    browser,
  }) => {
    const { projectId, deliverableId } = createProjectWithDeliverable(`Bad files ${MARK}`);
    const page = await open(browser, projectId);
    const input = page.locator('[data-testid^="upload-"][data-testid$="-input"]').first();

    await input.setInputFiles({
      name: 'setup.exe',
      mimeType: 'application/x-msdownload',
      buffer: Buffer.from('MZ'),
    });
    await expect(page.getByTestId('upload-status').first()).toContainText(
      'This file type is not allowed',
    );

    // HTML renamed to .png: the declaration is fine, the content is not
    await input.setInputFiles({
      name: 'page.png',
      mimeType: 'image/png',
      buffer: Buffer.from('<html><script>1</script></html>'),
    });
    await expect(page.getByTestId('upload-status').nth(1)).toHaveText(
      'The file was rejected: its content does not match',
      {
        timeout: 60_000,
      },
    );

    await input.setInputFiles({
      name: 'invoice.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(EICAR, 'latin1'),
    });
    await expect(page.getByTestId('upload-status').nth(2)).toHaveText(
      'Threat detected — the file was quarantined',
      {
        timeout: 120_000,
      },
    );

    // the quarantined upload is a version row whose download stays disabled
    await page.reload();
    await ready(page);
    const infected = page.getByTestId('version-row').filter({ hasText: 'Infected' });
    await expect(infected).toHaveCount(1);
    await expect(infected.getByTestId('download')).toBeDisabled();
    expect(
      psql(
        `SELECT count(*) FROM files WHERE resource_id = '${deliverableId}' AND status = 'clean'`,
      ),
    ).toBe('0');
    await page.context().close();
  });

  test('Arabic: labels render in Arabic and the layout is right-to-left', async ({ browser }) => {
    const { projectId } = createProjectWithDeliverable(`ملفات ${MARK}`);
    const page = await open(browser, projectId);
    await page.evaluate(() => {
      document.cookie = 'plan-locale=ar; path=/';
    });
    await page.reload();
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('project-files')).toContainText('الملفات ونسخ المخرجات');
    await expect(page.getByTestId('project-files')).toContainText('أفلت النسخة الجديدة هنا');
    await page.context().close();
  });
});
