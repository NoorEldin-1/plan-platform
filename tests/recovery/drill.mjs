#!/usr/bin/env node
// Backup and restore drill against the real stack (CI job `recovery`; never on a developer machine or a server).
//
//   1. Start the dev stack (Keycloak on PostgreSQL via infrastructure/backup/drill/compose.recovery.yml), migrate,
//      seed, start the API and the worker from the build output.
//   2. Arrange real data through the API: a project with an uploaded, virus-scanned file; a mock social account and
//      an approved post with a scheduled publishing job.
//   3. Stop the worker and leave work pending: invitation e-mails in the outbox, a due publishing job and a due
//      automation timer (one-shot workflow creating a task).
//   4. Back up with infrastructure/backup/backup.sh (in the backup image) to a local directory AND to an S3 bucket;
//      check the textfile metric; verify the S3 set with restore.sh --verify-only.
//   5. Disaster: remove every PLAN-owned container and volume (database, identity, object store, queue). The mock
//      social provider and the mailbox stay: they stand for the outside world, which a disaster does not reset.
//   6. Restore with a wrong key (must fail and change nothing), then for real: identity -> db -> objects.
//      Every table's row count and content fingerprint must equal the pre-backup state.
//   7. Start everything again: sign-in works, the file downloads with the same SHA-256, each pending job completes
//      exactly once (one e-mail per invitation, one provider post per publishing job, one timer run and one task),
//      also across a worker restart.
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  asRunner,
  BACKUP_IMAGE,
  backupImage,
  check,
  composeOf,
  eventually,
  log,
  logDir,
  psql,
  root,
  run,
  startServer,
  stopAll,
  stopServer,
  tableFingerprints,
  tailLogs,
  tryRun,
  waitFor,
} from './lib.mjs';

const stack = composeOf('plan-recovery', [
  'infrastructure/docker-compose.dev.yml',
  'infrastructure/backup/drill/compose.recovery.yml',
]);
const PG = stack.container('postgres');
const ISSUER = 'http://localhost:8080/realms/plan';
const API = 'http://localhost:4000';
const WORKER = 'http://localhost:4100';
const MOCK = 'http://localhost:4900';
const MAILPIT = 'http://localhost:8025';
const S3 = 'http://localhost:8333';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MARK = Date.now().toString(36);
const INVITEES = [`recovery-${MARK}-1@example.test`, `recovery-${MARK}-2@example.test`];
// Everything the backup touches lives here; it is mounted into the backup container at /work.
const WORK =
  process.env.RECOVERY_WORK_DIR ?? join(process.env.RUNNER_TEMP ?? '/tmp', `plan-recovery-${MARK}`);

const appEnv = {
  ...process.env,
  DATABASE_URL: 'postgresql://plan_app:plan_app_dev@localhost:5432/plan',
  DATABASE_MIGRATION_URL: 'postgresql://plan_migrator:plan_migrator_dev@localhost:5432/plan',
  WORKER_DATABASE_URL: 'postgresql://plan_worker:plan_worker_dev@localhost:5432/plan',
  VALKEY_URL: 'redis://localhost:6379',
  OIDC_ISSUER: ISSUER,
  OIDC_AUDIENCE: 'plan-api',
  OIDC_CLIENT_ID: 'plan-web',
  OIDC_CLIENT_SECRET: 'plan-web-dev-secret',
  OIDC_REDIRECT_URI: 'http://localhost:3000/auth/callback',
  OIDC_POST_LOGOUT_REDIRECT_URI: 'http://localhost:3000/login',
  SESSION_SECRET: 'recovery-session-secret-recovery-session-secret-0123',
  APP_URL: 'http://localhost:3000',
  API_URL: API,
  API_PORT: '4000',
  ALLOWED_ORIGINS: 'http://localhost:3000',
  S3_ENDPOINT: S3,
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'plan-dev',
  S3_ACCESS_KEY: 'plan-dev-access-key',
  S3_SECRET_KEY: 'plan-dev-secret-key',
  S3_FORCE_PATH_STYLE: 'true',
  S3_SIGNED_URL_TTL_SECONDS: '300',
  CLAMAV_HOST: 'localhost',
  CLAMAV_PORT: '3310',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  WORKER_HEALTH_PORT: '4100',
  QUEUE_PREFIX: 'plan-recovery',
  OUTBOX_POLL_INTERVAL_MS: '250',
  EMAIL_FROM: 'PLAN <no-reply@plan.local>',
  INTERNAL_PROXY_SECRET: 'recovery-internal-proxy-secret-0123456789-abcdef',
  TRUSTED_PROXY_HOPS: '1',
  SOCIAL_TOKEN_ENCRYPTION_KEYS: 't1:ZTJlLXNvY2lhbC10b2tlbi1rZXktMDEyMzQ1Njc4OSE=',
  SOCIAL_MOCK_PROVIDER_URL: MOCK,
  SOCIAL_MOCK_PROVIDER_TIMEOUT_MS: '3000',
  PUBLISHING_INTERVAL_MS: '500',
  AUTOMATION_TIMERS_INTERVAL_MS: '1000',
  AUTOMATION_RUNNER_INTERVAL_MS: '1000',
  METRICS_SCAN_INTERVAL_MS: '1000',
  METRICS_MIN_GAP_SECONDS: '1',
  METRICS_PULL_INTERVAL_SECONDS: '3600',
  PLAN_SKIP_DOTENV: '1',
  PLAN_E2E: '1',
  NODE_ENV: 'development',
};

// The backup job's configuration (what 4.10's `backup` compose service passes), pointed at this stack.
const backupEnv = {
  BACKUP_DESTINATION: '/work/backups',
  BACKUP_ENCRYPTION_KEY_FILE: '/work/keys/age.key',
  BACKUP_RETENTION_DAYS: '14',
  BACKUP_TEXTFILE_DIR: '/work/textfile',
  BACKUP_DATABASE_URL: 'postgresql://postgres:postgres_dev@localhost:5432/plan',
  KEYCLOAK_DATABASE_URL: 'postgresql://postgres:postgres_dev@localhost:5432/keycloak',
  S3_ENDPOINT: S3,
  S3_BUCKET: 'plan-dev',
  S3_ACCESS_KEY: 'plan-dev-access-key',
  S3_SECRET_KEY: 'plan-dev-secret-key',
  S3_REGION: 'us-east-1',
};
const s3Backup = {
  ...backupEnv,
  BACKUP_DESTINATION: 's3://plan-backups/plan',
  BACKUP_S3_ENDPOINT: S3,
  BACKUP_S3_ACCESS_KEY: 'plan-dev-access-key',
  BACKUP_S3_SECRET_KEY: 'plan-dev-secret-key',
};

// ---- small API client ------------------------------------------------------------------------------------------

async function token(username) {
  const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'plan-web',
      client_secret: 'plan-web-dev-secret',
      username,
      password: PASSWORD,
      scope: 'openid email profile',
    }),
  });
  const body = await res.json();
  if (!body.access_token)
    throw new Error(`sign-in failed for ${username}: ${JSON.stringify(body)}`);
  return body.access_token;
}

async function apiAs(username, orgId) {
  const bearer = await token(username);
  const call = async (method, path, body) => {
    const res = await fetch(`${API}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${bearer}`,
        accept: 'application/json',
        'x-org-id': orgId,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed };
  };
  const ok = async (p, want = 200) => {
    const r = await p;
    if (r.status !== want)
      throw new Error(`expected HTTP ${want}, got ${r.status}: ${JSON.stringify(r.body)}`);
    return r.body;
  };
  return {
    get: (p) => ok(call('GET', p)),
    post: (p, b, want = 200) => ok(call('POST', p, b ?? {}), want),
    patch: (p, b) => ok(call('PATCH', p, b)),
  };
}

async function kcAdmin(path, init = {}) {
  const res = await fetch(`http://localhost:8080/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: 'admin',
      password: 'admin',
    }),
  });
  const { access_token } = await res.json();
  return fetch(`http://localhost:8080/admin/realms/plan${path}`, {
    ...init,
    headers: { authorization: `Bearer ${access_token}`, 'content-type': 'application/json' },
  });
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// ---- stack lifecycle -------------------------------------------------------------------------------------------

let api;
let worker;
async function startApi() {
  api = await startServer('api', process.execPath, ['dist/main.js'], {
    cwd: join(root, 'apps/api'),
    env: appEnv,
  });
  await waitFor('api', `${API}/health`, { server: api, ready: false, timeoutMs: 60_000 });
}
async function startWorker() {
  worker = await startServer('worker', process.execPath, ['dist/main.js'], {
    cwd: join(root, 'apps/worker'),
    env: appEnv,
  });
  await waitFor('worker', `${WORKER}/ready`, { server: worker, timeoutMs: 90_000 });
}
async function waitRealm() {
  await waitFor('keycloak realm', `${ISSUER}/.well-known/openid-configuration`, {
    timeoutMs: 180_000,
  });
}

// ---- the drill -------------------------------------------------------------------------------------------------

const facts = {};

async function arrange() {
  // Password sign-in for the drill's API calls (the realm keeps it off by default; this setting is part of the
  // identity state that the backup must bring back).
  const clients = await (await kcAdmin('/clients?clientId=plan-web')).json();
  const client = await (await kcAdmin(`/clients/${clients[0].id}`)).json();
  const put = await kcAdmin(`/clients/${clients[0].id}`, {
    method: 'PUT',
    body: JSON.stringify({ ...client, directAccessGrantsEnabled: true }),
  });
  check(put.status === 204, 'direct access grants enabled on plan-web');

  facts.orgId = psql(
    PG,
    `SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(OWNER)}) LIMIT 1;`,
  );
  const owner = await apiAs(OWNER, facts.orgId);
  const members = await owner.get('/members?limit=100');
  const memberId = (email) =>
    members.items.find((m) => String(m.email).toLowerCase() === email.toLowerCase()).id;

  // A project with a file uploaded through the real pipeline (presigned PUT, complete, ClamAV scan by the worker).
  const project = await owner.post(
    '/projects',
    {
      title: `Recovery ${MARK}`,
      code: `R${MARK.slice(-4)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '0')}`,
      ownerMembershipId: memberId(OWNER),
      startDate: '2030-01-01',
      targetDate: '2030-12-31',
    },
    201,
  );
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    randomBytes(4096),
  ]);
  facts.fileSha = sha256(bytes);
  const ticket = await owner.post(
    '/files/uploads',
    {
      resourceType: 'project',
      resourceId: project.id,
      fileName: 'recovery.png',
      mimeType: 'image/png',
      sizeBytes: bytes.length,
      sha256: facts.fileSha,
    },
    201,
  );
  const putRes = await fetch(ticket.upload.url, {
    method: 'PUT',
    headers: ticket.upload.headers,
    body: new Uint8Array(bytes),
  });
  check(putRes.status === 200, 'file uploaded to the object store');
  await owner.post(`/files/${ticket.file.id}/complete`, {});
  facts.fileId = ticket.file.id;

  // Automation: a one-shot timer workflow that creates a task in the project (fired later, see leavePendingWork).
  facts.timerTask = `Timer task ${MARK}`;
  const wf = await owner.post(
    '/automation/workflows',
    {
      name: `Recovery timer ${MARK}`,
      definition: {
        trigger: { type: 'at', at: '2030-01-01T00:00:00Z' },
        actions: [{ key: 'task.create', input: { projectId: project.id, title: facts.timerTask } }],
      },
    },
    201,
  );
  const published = await owner.post(`/automation/workflows/${wf.id}/publish`, {
    expectedVersion: 1,
  });
  await owner.post(`/automation/workflows/${wf.id}/enable`, {
    expectedVersion: published.version,
  });
  facts.workflowId = wf.id;
  await eventually(
    'the uploaded file to be scanned clean',
    async () => (await owner.get(`/files/${facts.fileId}`)).status === 'clean',
    { timeoutMs: 240_000, intervalMs: 2000 },
  );
  log('file scanned clean');

  // Publishing: brand, publisher, a mock account connected through OAuth, a post approved by QA and marketing.
  const qa = await apiAs('qaA@orga.test', facts.orgId);
  const marketing = await apiAs('marketingA@orga.test', facts.orgId);
  const publisher = await apiAs('publisherA@orga.test', facts.orgId);
  await fetch(`${MOCK}/__control/reset`, { method: 'POST' });
  const brand = await owner.post('/brands', { name: `Recovery ${MARK}`, timezone: 'UTC' }, 201);
  await owner.post(
    `/brands/${brand.id}/members`,
    { membershipId: memberId('publisherA@orga.test') },
    201,
  );
  const start = await owner.post(
    '/social/accounts/connect',
    { provider: 'mock', loginHint: `recovery-${MARK}` },
    201,
  );
  const redirect = await fetch(start.authorizationUrl, { redirect: 'manual' });
  const loc = new URL(redirect.headers.get('location') ?? '');
  const acct = await owner.post('/social/accounts/callback', {
    code: loc.searchParams.get('code'),
    state: loc.searchParams.get('state'),
  });
  await owner.patch(`/social/accounts/${acct.id}`, {
    expectedVersion: acct.version,
    brandId: brand.id,
  });
  const scheduledJob = async (label) => {
    const created = await owner.post(
      '/content/posts',
      {
        brandId: brand.id,
        title: `Recovery ${MARK} ${label}`,
        caption: 'Restored',
        variants: [{ socialAccountId: acct.id }],
      },
      201,
    );
    const submitted = await owner.post(`/content/posts/${created.id}/submit`, {});
    const requests = await owner.get(`/content/posts/${created.id}/approvals`);
    for (const as of [qa, marketing]) {
      await as.post(`/approvals/requests/${requests.items[0].requestId}/decisions`, {
        decision: 'approve',
        resourceRevision: submitted.revision,
      });
    }
    const post = await owner.get(`/content/posts/${created.id}`);
    check(post.status === 'approved', 'post approved through the content approval flow');
    const schedule = await publisher.post(
      `/publishing/posts/${post.id}/schedules`,
      {
        versionId: post.approvedVersionId,
        expectedRevision: post.revision,
        localTime: '2030-06-01T10:00',
      },
      201,
    );
    return schedule.jobs[0].id;
  };
  facts.jobId = await scheduledJob('due');
  // A second job that a live worker had claimed when the backup was taken (see leavePendingWork).
  facts.inflightJobId = await scheduledJob('in-flight');
  facts.owner = owner;
  facts.roleId = psql(
    PG,
    `SELECT id FROM roles WHERE organization_id = ${q(facts.orgId)} AND key = 'employee';`,
  );
  check(/^[0-9a-f-]{36}$/.test(facts.roleId), 'employee role found');
  facts.departmentId = psql(
    PG,
    `SELECT id FROM departments WHERE organization_id = ${q(facts.orgId)} ORDER BY created_at LIMIT 1;`,
  );
  check(/^[0-9a-f-]{36}$/.test(facts.departmentId), 'a department to invite into');
}

async function leavePendingWork() {
  await stopServer(worker);
  facts.owner = await apiAs(OWNER, facts.orgId); // a fresh token: the file scan above can outlast the first one
  // Outbox: invitations are delivered by the worker (e-mail through SMTP); with the worker down they stay pending.
  for (const email of INVITEES) {
    await facts.owner.post(
      `/organizations/${facts.orgId}/invitations`,
      // Employee is never organization-wide: invite into a department, like the invitations acceptance suite.
      { email, roleId: facts.roleId, scope: { type: 'department', id: facts.departmentId } },
      201,
    );
  }
  // Publishing: the scheduled job becomes due now (time travel as in the publishing acceptance suite).
  psql(
    PG,
    `UPDATE publishing_jobs SET run_at = now() - interval '1 second' WHERE id = ${q(facts.jobId)};`,
  );
  const pendingOutbox = Number(
    psql(
      PG,
      `SELECT count(*) FROM outbox_events WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL;`,
    ),
  );
  check(
    pendingOutbox >= INVITEES.length,
    `outbox has ${pendingOutbox} pending events at backup time`,
  );
  const due = psql(
    PG,
    `SELECT status FROM publishing_jobs WHERE id = ${q(facts.jobId)} AND run_at <= now();`,
  );
  check(due === 'scheduled', 'the publishing job is due and not yet sent');
  // In flight: the state a backup captures when a live worker has claimed a job and is mid-send (claim token,
  // claimed_at, no result yet). The claim is older than the stuck threshold, as it is when the restore happens.
  psql(
    PG,
    `UPDATE publishing_jobs SET status = 'running', claim_token = gen_random_uuid(),
            claimed_at = now() - interval '1 day', run_at = NULL, attempt_count = attempt_count + 1
      WHERE id = ${q(facts.inflightJobId)};`,
  );
  check(
    psql(PG, `SELECT status FROM publishing_jobs WHERE id = ${q(facts.inflightJobId)};`) ===
      'running',
    'a publishing job is claimed (running) at backup time',
  );
  // Automation timer: the one-shot workflow becomes due now; no run exists yet.
  psql(
    PG,
    `UPDATE workflows SET next_fire_at = now() - interval '1 second' WHERE id = ${q(facts.workflowId)};`,
  );
  check(timerRuns() === '0', 'the automation timer is due and has not fired');
  await stopServer(api);
}

function mailCount(to) {
  return fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)
    .then((r) => r.json())
    .then((b) => b.messages_count);
}
const timerRuns = () =>
  psql(PG, `SELECT count(*) FROM workflow_runs WHERE workflow_id = ${q(facts.workflowId)};`);
const timerTasks = () =>
  psql(PG, `SELECT count(*) FROM tasks WHERE title = ${q(facts.timerTask)};`);

async function providerSends(jobId = facts.jobId) {
  const state = await (await fetch(`${MOCK}/__control/state`)).json();
  return Object.entries(state.creations)
    .filter(([k]) => k.startsWith(`pj:${jobId}:`))
    .reduce((n, [, c]) => n + c, 0);
}

async function main() {
  rmSync(logDir, { recursive: true, force: true });
  mkdirSync(logDir, { recursive: true });
  for (const d of ['backups', 'keys', 'textfile']) mkdirSync(join(WORK, d), { recursive: true });
  // Keys are generated inside the backup image (age-keygen), mode 600, never leave the runner.
  backupImage('backup.sh', ['--help'], {}, WORK);
  run(
    'docker',
    [
      'run',
      '--rm',
      ...asRunner,
      '-v',
      `${WORK}:/work`,
      BACKUP_IMAGE,
      'sh',
      '-c',
      'umask 077 && age-keygen -o /work/keys/age.key && age-keygen -o /work/keys/wrong.key',
    ],
    {},
  );

  // 1. stack
  stack.up();
  await waitRealm();
  run('pnpm', ['db:migrate'], { env: appEnv });
  run('pnpm', ['db:seed'], { env: appEnv });
  await startApi();
  await startWorker();

  // 2 + 3. data and pending work
  await arrange();
  await leavePendingWork();

  // Quiesce writers so the fingerprints describe exactly what the backup holds (the scripts themselves need no
  // quiet period: dump and counts come from one snapshot).
  stack.run(['stop', 'keycloak']);
  const before = { plan: tableFingerprints(PG), keycloak: tableFingerprints(PG, 'keycloak') };
  check(before.plan.split('\n').length > 50, 'application tables fingerprinted');
  check(before.keycloak.split('\n').length > 50, 'identity tables fingerprinted');

  // 4. backups: local directory, then an S3 bucket on the same object store (the R6 offsite target's local double)
  const started = Math.floor(Date.now() / 1000);
  const name = backupImage('backup.sh', [], backupEnv, WORK).split('\n').pop();
  check(/^\d{8}T\d{6}Z$/.test(name), `backup set ${name} created`);
  const prom = readFileSync(join(WORK, 'textfile', 'backup_last_success.prom'), 'utf8');
  const ts = Number(/^plan_backup_last_success_timestamp_seconds (\d+)$/m.exec(prom)?.[1]);
  check(
    ts >= started && ts <= Math.floor(Date.now() / 1000),
    'backup_last_success.prom holds the finish time',
  );
  const manifest = JSON.parse(readFileSync(join(WORK, 'backups', name, 'MANIFEST.json'), 'utf8'));
  check(
    manifest.encryption === 'age' && manifest.components === 'db,identity,objects',
    'manifest describes the set',
  );
  for (const f of manifest.files) {
    const head = readFileSync(join(WORK, 'backups', name, f))
      .subarray(0, 40)
      .toString('latin1');
    check(head.startsWith('age-encryption.org/v1'), `${f} is age-encrypted at rest`);
  }

  // Bad backups never count as good ones: no metric refresh, no retention run. An old (but complete) set is put
  // next to the real one with 1-day retention: a backup that reached the prune step would delete it.
  const OLD = '20200101T000000Z';
  cpSync(join(WORK, 'backups', name), join(WORK, 'backups', OLD), { recursive: true });
  const setsBefore = readdirSync(join(WORK, 'backups')).sort().join(',');
  for (const [label, url] of [
    // the schema owner is subject to FORCE ROW LEVEL SECURITY: pg_dump must refuse, not dump filtered rows
    [
      'a role without BYPASSRLS',
      'postgresql://plan_migrator:plan_migrator_dev@localhost:5432/plan',
    ],
    // a valid database that is not PLAN's (wrong URL): an empty dump must not pass as a backup
    ['the wrong database', 'postgresql://postgres:postgres_dev@localhost:5432/postgres'],
  ]) {
    const bad = backupImage(
      'backup.sh',
      [],
      { ...backupEnv, BACKUP_DATABASE_URL: url, BACKUP_RETENTION_DAYS: '1' },
      WORK,
      { expectFailure: true },
    );
    check(bad.status !== 0, `a backup through ${label} fails`);
    check(!/postgres_dev|plan_migrator_dev/.test(bad.out), `no password in the output (${label})`);
    check(
      readFileSync(join(WORK, 'textfile', 'backup_last_success.prom'), 'utf8') === prom,
      `the failed backup (${label}) leaves the success metric untouched`,
    );
    check(
      readdirSync(join(WORK, 'backups')).sort().join(',') === setsBefore,
      `the failed backup (${label}) publishes nothing and prunes nothing`,
    );
  }
  rmSync(join(WORK, 'backups', OLD), { recursive: true });
  run('docker', [
    'run',
    '--rm',
    ...asRunner,
    '--network',
    'host',
    '-e',
    'AWS_ACCESS_KEY_ID=plan-dev-access-key',
    '-e',
    'AWS_SECRET_ACCESS_KEY=plan-dev-secret-key',
    '-e',
    'AWS_DEFAULT_REGION=us-east-1',
    BACKUP_IMAGE,
    'aws',
    '--endpoint-url',
    S3,
    's3',
    'mb',
    's3://plan-backups',
  ]);
  // The backup job needs no more than reading the bucket: an identity that can list and read, and nothing else.
  const readOnly = {
    S3_ACCESS_KEY: 'plan-dev-backup-access-key',
    S3_SECRET_KEY: 'plan-dev-backup-secret-key',
  };
  const aKey = psql(PG, `SELECT storage_key FROM files WHERE status = 'clean' LIMIT 1;`);
  const denied = tryRun('docker', [
    ...['run', '--rm', ...asRunner, '--network', 'host'],
    ...['-e', `AWS_ACCESS_KEY_ID=${readOnly.S3_ACCESS_KEY}`],
    ...['-e', `AWS_SECRET_ACCESS_KEY=${readOnly.S3_SECRET_KEY}`],
    ...['-e', 'AWS_DEFAULT_REGION=us-east-1', BACKUP_IMAGE],
    ...['aws', '--endpoint-url', S3, 's3api', 'delete-object'],
    ...['--bucket', 'plan-dev', '--key', aKey],
  ]);
  check(
    denied.status !== 0 && /AccessDenied/.test(denied.out),
    'the backup identity cannot delete an object',
  );
  const s3Name = backupImage('backup.sh', [], { ...s3Backup, ...readOnly }, WORK)
    .split('\n')
    .pop();
  check(/^\d{8}T\d{6}Z$/.test(s3Name), 'backup succeeds with a read-only S3 identity');
  const verified = backupImage('restore.sh', ['--verify-only'], s3Backup, WORK).split('\n').pop();
  check(verified === s3Name, `S3 set ${s3Name} fetched, checksums verified and decrypted`);

  // 5. disaster: every PLAN-owned container and volume goes
  stack.run([
    'rm',
    '--stop',
    '--force',
    'postgres',
    'valkey',
    'keycloak',
    'keycloak-db-init',
    'seaweedfs',
    'seaweedfs-init',
  ]);
  run('docker', [
    'volume',
    'rm',
    ...['plan_pgdata', 'plan_valkeydata', 'plan_keycloakdata', 'plan_seaweeddata'].map(
      stack.volume,
    ),
  ]);
  // Bootstrap (restore order step 1): roles + empty databases + empty bucket; Keycloak, API and worker stay down.
  stack.up(['postgres', 'valkey', 'seaweedfs']);
  stack.run(['run', '--rm', 'seaweedfs-init']);
  stack.run(['run', '--rm', 'keycloak-db-init']);
  check(
    psql(PG, `SELECT count(*) FROM pg_tables WHERE schemaname = 'public';`) === '0',
    'fresh database is empty',
  );

  // 6. restore: wrong key first (fails, nothing changes), then the real key
  const wrong = backupImage(
    'restore.sh',
    [],
    { ...backupEnv, BACKUP_ENCRYPTION_KEY_FILE: '/work/keys/wrong.key' },
    WORK,
    {
      expectFailure: true,
    },
  );
  check(
    wrong.status !== 0 && /wrong key or damaged file/.test(wrong.out),
    'restore with a wrong key fails',
  );
  check(
    psql(PG, `SELECT count(*) FROM pg_tables WHERE schemaname = 'public';`) === '0',
    'a failed restore changes nothing',
  );
  backupImage('restore.sh', ['--set', name], backupEnv, WORK);
  const after = { plan: tableFingerprints(PG), keycloak: tableFingerprints(PG, 'keycloak') };
  check(
    after.plan === before.plan,
    'every application table: same rows and content as before the disaster',
  );
  check(
    after.keycloak === before.keycloak,
    'every identity table: same rows and content as before the disaster',
  );
  run('pnpm', ['--filter', '@plan/database', 'exec', 'prisma', 'migrate', 'status'], {
    env: appEnv,
  });

  // 7. back in service
  stack.up();
  await waitRealm();
  await startApi();
  const me = await fetch(`${API}/api/v1/me`, {
    headers: { authorization: `Bearer ${await token(OWNER)}` },
  });
  const meBody = await me.json();
  check(
    me.status === 200 && String(meBody.user?.email).toLowerCase() === OWNER.toLowerCase(),
    'sign-in works after restore',
  );
  const owner = await apiAs(OWNER, facts.orgId);
  const dl = await owner.get(`/files/${facts.fileId}/download`);
  const file = Buffer.from(await (await fetch(dl.url)).arrayBuffer());
  check(sha256(file) === facts.fileSha, 'the uploaded file downloads with the same SHA-256');

  check(
    (await providerSends()) === 0 &&
      (await providerSends(facts.inflightJobId)) === 0 &&
      (await mailCount(INVITEES[0])) === 0 &&
      timerRuns() === '0',
    'nothing was sent before the restore',
  );
  await startWorker();
  for (const to of INVITEES) {
    await eventually(`invitation e-mail to ${to}`, async () => (await mailCount(to)) >= 1);
  }
  await eventually(
    'the publishing job to be published',
    async () => (await owner.get(`/publishing/jobs/${facts.jobId}`)).status === 'published',
  );
  await eventually(
    'the in-flight publishing job to be recovered and published',
    async () => (await owner.get(`/publishing/jobs/${facts.inflightJobId}`)).status === 'published',
  );
  await eventually(
    'the automation timer run to succeed',
    () =>
      psql(PG, `SELECT status FROM workflow_runs WHERE workflow_id = ${q(facts.workflowId)};`) ===
      'succeeded',
  );
  await eventually(
    'no pending outbox events',
    () =>
      psql(
        PG,
        `SELECT count(*) FROM outbox_events WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL;`,
      ) === '0',
  );

  // Restart the worker: nothing runs twice.
  await stopServer(worker);
  await startWorker();
  await sleep(10_000);
  for (const to of INVITEES)
    check((await mailCount(to)) === 1, `exactly one invitation e-mail to ${to}`);
  check((await providerSends()) === 1, 'the publishing job reached the provider exactly once');
  check(
    (await providerSends(facts.inflightJobId)) === 1,
    'the job in flight at backup time reached the provider exactly once',
  );
  check(timerRuns() === '1', 'the automation timer fired exactly once');
  check(timerTasks() === '1', 'the timer workflow created exactly one task');
  check(
    psql(PG, `SELECT count(*) FROM outbox_events WHERE dead_lettered_at IS NOT NULL;`) === '0',
    'no outbox event was dead-lettered',
  );
}

let code = 1;
try {
  await main();
  log('DRILL PASSED');
  code = 0;
} catch (err) {
  console.error(`\n[recovery] DRILL FAILED: ${err instanceof Error ? err.stack : err}`);
  tailLogs();
} finally {
  await stopAll();
  try {
    stack.run(['down', '-v', '--remove-orphans']);
  } catch (err) {
    console.error(`[recovery] teardown failed: ${err.message}`);
  }
}
process.exit(code);
