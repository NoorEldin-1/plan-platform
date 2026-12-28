#!/usr/bin/env node
// Full-stack end-to-end run, identical locally and in CI (.github/workflows/ci.yml calls exactly this).
//
//   node scripts/e2e-stack.mjs [--keep] [--only=shell,prod-no-devtools,auth] [-- <extra playwright args>]
//
// What it does:
//   1. Starts the dev compose stack (postgres, valkey, keycloak with realm import, seaweedfs, clamav, mailpit) under its own
//      compose project (`plan-e2e`, fresh volumes), waits for health, runs db:migrate + db:seed.
//   2. Builds and starts the API (:4000) and the worker (health :4100) from dist. The worker runs as its own
//      database role (plan_worker) and delivers outbox events (invitation e-mails) to Mailpit for real.
//   3. Runs every Playwright project, in three phases because they need two different web builds. EVERY web
//      server is a production build (`next build` + `next start`): nothing is ever tested on `next dev`.
//        shell             production web WITH NEXT_PUBLIC_ENABLE_DEV_TOOLS=true  -> projects chromium + mobile
//        prod-no-devtools  production web WITHOUT the flag (:3101)               -> project prod-no-devtools
//        auth              the same build WITHOUT the flag (:3000), real Keycloak/API -> project auth
//      The web app accepts a plain-http OIDC issuer in production only on loopback (packages/auth
//      issuer-transport), which is exactly the local Keycloak. The builds share one `.next` directory, hence the
//      phases run one after another.
//   4. Fails when any phase has failures OR any skipped test, then tears everything down (unless --keep).
//
// Host ports honour the same variables as the compose file: POSTGRES_PORT, VALKEY_PORT (use 6380 when a local Redis
// owns 6379), KEYCLOAK_PORT, S3_PORT, SMTP_PORT, MAILPIT_UI_PORT. The repository `.env` is deliberately not read.
import { spawn, spawnSync } from 'node:child_process';
import { createECDH } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  openSync,
  closeSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { isAtomicSource, planShards, testsFromJsonReport, verifyPartition } from './e2e-shard.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const flags = sep === -1 ? argv : argv.slice(0, sep);
const playwrightExtra = sep === -1 ? [] : argv.slice(sep + 1);
const KEEP = flags.includes('--keep');
// --only=shell,prod-no-devtools,auth runs a subset of the phases (default: all).
const onlyFlag = flags.find((f) => f.startsWith('--only='));
const only = onlyFlag ? onlyFlag.slice('--only='.length).split(',') : null;
const want = (phase) => !only || only.includes(phase);
// CI split (see .github/workflows/ci.yml): --build-only compiles everything once (packages, API, worker and the two
// web variants into separate dist dirs) and exits. E2E_PREBUILT=1 then starts the stack from those build outputs
// without building anything, so every E2E shard only pays for starting the stack and running its share of specs.
const BUILD_ONLY = flags.includes('--build-only');
const PREBUILT = process.env.E2E_PREBUILT === '1';
const WEB_DIST = { devtools: '.next-devtools', prod: '.next-prod' };

const isWin = process.platform === 'win32';
const COMPOSE_PROJECT = 'plan-e2e';
const compose = ['compose', '-p', COMPOSE_PROJECT, '-f', 'infrastructure/docker-compose.dev.yml'];
const logDir = join(root, 'test-results', 'e2e-stack'); // gitignored; uploaded by CI

const port = (name, def) => Number(process.env[name] || def);
const PORTS = {
  postgres: port('POSTGRES_PORT', 5432),
  valkey: port('VALKEY_PORT', 6379),
  keycloak: port('KEYCLOAK_PORT', 8080),
  s3: port('S3_PORT', 8333),
  clamav: port('CLAMAV_PORT', 3310),
  smtp: port('SMTP_PORT', 1025),
  mailpit: port('MAILPIT_UI_PORT', 8025),
  mockSocial: port('MOCK_SOCIAL_PORT', 4900),
  mockOneOs: port('MOCK_ONE_OS_PORT', 4920),
  web: 3000,
  webNoDevTools: 3101,
  api: 4000,
  worker: 4100,
};

const ISSUER = `http://localhost:${PORTS.keycloak}/realms/plan`;
const WEB = `http://localhost:${PORTS.web}`;
const WEB_NO_DEV_TOOLS = `http://localhost:${PORTS.webNoDevTools}`;
const API = `http://localhost:${PORTS.api}`;
const WORKER = `http://localhost:${PORTS.worker}`;

const pushKeys = createECDH('prime256v1');
pushKeys.generateKeys();

/** Configuration shared by the API and the web app (what an operator would put in the environment). */
const appEnv = {
  ...process.env,
  DATABASE_URL: `postgresql://plan_app:plan_app_dev@localhost:${PORTS.postgres}/plan`,
  DATABASE_MIGRATION_URL: `postgresql://plan_migrator:plan_migrator_dev@localhost:${PORTS.postgres}/plan`,
  // The worker's own role: the only one that may claim outbox events across tenants.
  WORKER_DATABASE_URL: `postgresql://plan_worker:plan_worker_dev@localhost:${PORTS.postgres}/plan`,
  VALKEY_URL: `redis://localhost:${PORTS.valkey}`,
  OIDC_ISSUER: ISSUER,
  OIDC_AUDIENCE: 'plan-api',
  OIDC_CLIENT_ID: 'plan-web',
  OIDC_CLIENT_SECRET: 'plan-web-dev-secret',
  OIDC_REDIRECT_URI: `${WEB}/auth/callback`,
  OIDC_POST_LOGOUT_REDIRECT_URI: `${WEB}/login`,
  SESSION_SECRET: 'e2e-session-secret-e2e-session-secret-0123456789',
  APP_URL: WEB,
  // The e2e realm (realm-plan.json) allows self-registration; the prod-like stack leaves it off like production.
  AUTH_REGISTRATION_ENABLED: 'true',
  API_URL: API,
  API_PORT: String(PORTS.api),
  ALLOWED_ORIGINS: WEB,
  S3_ENDPOINT: `http://localhost:${PORTS.s3}`,
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'plan-dev',
  S3_ACCESS_KEY: 'plan-dev-access-key',
  S3_SECRET_KEY: 'plan-dev-secret-key',
  S3_FORCE_PATH_STYLE: 'true',
  S3_SIGNED_URL_TTL_SECONDS: '300',
  // The virus scanner the worker (and the API's upload completion) talk to: a real clamd from the compose stack.
  CLAMAV_HOST: 'localhost',
  CLAMAV_PORT: String(PORTS.clamav),
  SMTP_HOST: 'localhost',
  SMTP_PORT: String(PORTS.smtp),
  WORKER_HEALTH_PORT: String(PORTS.worker),
  QUEUE_PREFIX: 'plan-e2e',
  OUTBOX_POLL_INTERVAL_MS: '250',
  EMAIL_FROM: 'PLAN <no-reply@plan.local>',
  // Web -> API trust: the web server forwards the visitor address (taken from x-forwarded-for, one trusted hop, as
  // behind nginx) together with this secret, so the API rate-limits per visitor instead of per web server.
  INTERNAL_PROXY_SECRET: 'e2e-internal-proxy-secret-0123456789-abcdef',
  TRUSTED_PROXY_HOPS: '1',
  // Task 3.7b: social publishing against the compose `mock-social` test double (TEST MODE). A fixed throw-away key
  // (never a real secret) seals the mock accounts' tokens; the worker scans for due jobs twice a second.
  SOCIAL_TOKEN_ENCRYPTION_KEYS: 't1:ZTJlLXNvY2lhbC10b2tlbi1rZXktMDEyMzQ1Njc4OSE=',
  // Web push: a pair for this run only.
  VAPID_PUBLIC_KEY: pushKeys.getPublicKey('base64url'),
  VAPID_PRIVATE_KEY: pushKeys.getPrivateKey('base64url'),
  VAPID_SUBJECT: 'mailto:ops@plan.test',
  // v1.2 project profile: a fixed throw-away key (never a real secret) seals the test-account secrets.
  PROFILE_SECRET_KEYS: 'p1:ZTJlLXByb2ZpbGUtc2VjcmV0LWtleS0wMTIzNDU2Nzg=',
  SOCIAL_MOCK_PROVIDER_URL: `http://localhost:${port('MOCK_SOCIAL_PORT', 4900)}`,
  SOCIAL_MOCK_PROVIDER_TIMEOUT_MS: '3000',
  // One OS: scripts/one-os-mock.mjs, read every second.
  ONE_OS_API_URL: `http://localhost:${port('MOCK_ONE_OS_PORT', 4920)}`,
  ONE_OS_SYNC_SECONDS: '1',
  PUBLISHING_INTERVAL_MS: '500',
  METRICS_SCAN_INTERVAL_MS: '1000',
  METRICS_MIN_GAP_SECONDS: '1',
  METRICS_PULL_INTERVAL_SECONDS: '3600',
  // Task 4.8a: many parallel browsers share one address and a handful of seeded users, so the API and sign-in rate
  // limits are raised far above any real visitor (the limits themselves are covered by the API integration tests).
  RATE_LIMIT_IP_PER_MINUTE: '1000000',
  RATE_LIMIT_USER_PER_MINUTE: '1000000',
  RATE_LIMIT_ORG_PER_MINUTE: '1000000',
  RATE_LIMIT_AI_PER_MINUTE: '1000000',
  RATE_LIMIT_EXPORT_PER_MINUTE: '1000000',
  WEB_AUTH_RATE_LIMIT_PER_MINUTE: '100000',
  // MFA step-up enforced for granting support access only (other privileged operations stay single-factor here
  // so the existing owner journeys run unchanged; the full policy is covered by the API integration tests).
  MFA_ENFORCEMENT: 'enforce',
  MFA_PRIVILEGED_PERMISSIONS: 'support_access.manage',
  MFA_PRIVILEGED_ROLES: '',
  // Hermetic: never pick up a developer's repository .env.
  PLAN_SKIP_DOTENV: '1',
  PLAN_E2E: '1',
};
delete appEnv.NODE_ENV; // each child picks its own (next build/start force production, the API runs as development)

const log = (msg) => console.log(`\n[e2e-stack] ${msg}`);
const children = [];
let ownsStack = false;

function run(cmd, args, { env = appEnv, cwd = root, label = cmd } = {}) {
  log(`$ ${label} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd, env, stdio: 'inherit', shell: isWin && cmd === 'pnpm' });
  if (r.status !== 0)
    throw new Error(`${label} ${args.join(' ')} exited with ${r.status ?? r.signal}`);
}
const docker = (args) =>
  run('docker', [...compose, ...args], { env: { ...process.env, ...composeEnv() } });
const composeEnv = () => ({
  POSTGRES_PORT: String(PORTS.postgres),
  VALKEY_PORT: String(PORTS.valkey),
  KEYCLOAK_PORT: String(PORTS.keycloak),
  S3_PORT: String(PORTS.s3),
  CLAMAV_PORT: String(PORTS.clamav),
  SMTP_PORT: String(PORTS.smtp),
  MAILPIT_UI_PORT: String(PORTS.mailpit),
  MOCK_SOCIAL_PORT: String(PORTS.mockSocial),
});

function portFree(p) {
  return new Promise((ok) => {
    const srv = createServer();
    srv.once('error', () => ok(false));
    srv.listen(p, '127.0.0.1', () => srv.close(() => ok(true)));
  });
}

async function preflight() {
  const wanted = [...Object.entries(PORTS)];
  const busy = [];
  for (const [name, p] of wanted) if (!(await portFree(p))) busy.push(`${name}:${p}`);
  if (busy.length) {
    throw new Error(
      `ports already in use (${busy.join(', ')}). Stop whatever owns them (e.g. \`pnpm dev:down\`) or override ` +
        'the host ports, e.g. VALKEY_PORT=6380 node scripts/e2e-stack.mjs',
    );
  }
}

/** Starts a long-running server, mirrors its output into a log file, and remembers it for teardown. */
async function startServer(name, cmd, args, { cwd, env, port }) {
  // Fail fast when something else grabbed the port after the preflight (otherwise we would test the wrong server).
  if (port && !(await portFree(port)))
    throw new Error(`${name}: port ${port} is already in use by another process`);
  mkdirSync(logDir, { recursive: true });
  const file = join(logDir, `${name}.log`);
  // The child writes straight into its log file. A pipe would stop being drained while this process sits in a
  // synchronous Playwright run, and a full pipe blocks the child's logging (and with it the whole worker) for good.
  const fd = openSync(file, 'w');
  log(`start ${name}: ${cmd} ${args.join(' ')} (log: ${file})`);
  const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', fd, fd], detached: !isWin });
  closeSync(fd);
  const server = { name, child, file, exited: false };
  child.once('exit', (code) => {
    server.exited = true;
    server.code = code;
  });
  children.push(server);
  return server;
}

function killTree(server) {
  const pid = server.child.pid;
  if (server.exited || !pid) return;
  try {
    if (isWin) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
  server.exited = true;
}

async function stopServers() {
  while (children.length) killTree(children.pop());
  await sleep(500);
}

async function waitPortFree(p, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portFree(p)) return;
    await sleep(500);
  }
  throw new Error(`port ${p} was not released within ${timeoutMs / 1000}s`);
}

async function waitFor(name, url, { timeoutMs = 120_000, server, ready = false } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    if (server?.exited)
      throw new Error(`${name} exited early (code ${server.code}); see ${server.file}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
      if (ready ? res.status === 200 : res.status < 500) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await sleep(1000);
  }
  throw new Error(`${name} did not become ready at ${url} within ${timeoutMs / 1000}s (${last})`);
}

const require = createRequire(join(root, 'package.json'));
const webRequire = createRequire(join(root, 'apps/web/package.json'));
const nextBin = () => webRequire.resolve('next/dist/bin/next');
const turboBin = () => require.resolve('turbo/bin/turbo');
const playwrightCli = () =>
  join(dirname(require.resolve('@playwright/test/package.json')), 'cli.js');

function webEnv(extra, variant) {
  const dist = BUILD_ONLY || PREBUILT ? { NEXT_DIST_DIR: WEB_DIST[variant] } : {};
  return { ...appEnv, ...dist, ...extra };
}

const TIMINGS = join(root, 'scripts', 'e2e-timings.json');

/**
 * `--shard=i/n` -> `--test-list <this shard's tests>`, packed by recorded duration (scripts/e2e-shard.mjs). Falls
 * back to Playwright's count-based `--shard` when there is no timings file or the plan cannot be built and verified.
 */
function balancedShard(phase, base, env) {
  const shardArg = playwrightExtra.find((a) => a.startsWith('--shard='));
  if (!shardArg || !existsSync(TIMINGS)) return playwrightExtra;
  const rest = playwrightExtra.filter((a) => a !== shardArg);
  const [current, total] = shardArg.slice('--shard='.length).split('/').map(Number);
  try {
    const listJson = join(logDir, `${phase}.list.json`);
    rmSync(listJson, { force: true });
    const r = spawnSync(process.execPath, [...base, ...rest, '--list', '--reporter=json'], {
      cwd: root,
      env: { ...env, PLAYWRIGHT_JSON_OUTPUT_NAME: listJson },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    if (r.status !== 0 || !existsSync(listJson)) throw new Error(`--list exited ${r.status}`);
    const tests = testsFromJsonReport(JSON.parse(readFileSync(listJson, 'utf8')));
    const atomic = new Map();
    const isAtomicFile = (file) => {
      if (!atomic.has(file))
        atomic.set(file, isAtomicSource(readFileSync(join(root, 'tests/e2e', file), 'utf8')));
      return atomic.get(file);
    };
    const timings = JSON.parse(readFileSync(TIMINGS, 'utf8'));
    const { shards, counts, loads } = planShards(tests, timings, total, isAtomicFile);
    verifyPartition(tests, shards);
    const listFile = join(logDir, `${phase}.shard-${current}.txt`);
    writeFileSync(listFile, shards[current - 1].map((l) => `${l}\n`).join(''));
    const secs = loads.map((l) => Math.round(l / 1000));
    log(
      `phase "${phase}": ${tests.length} tests balanced by duration; this shard ${counts[current - 1]} tests ~${secs[current - 1]}s (all shards: ${secs.join(' ')}s)`,
    );
    return [...rest, `--test-list=${listFile}`];
  } catch (err) {
    log(
      `phase "${phase}": duration balancing unavailable (${err instanceof Error ? err.message : err}); using ${shardArg}`,
    );
    return playwrightExtra;
  }
}

/** Runs Playwright for one phase and returns its stats from the JSON report. */
function playwright(phase, projects, extraEnv, extraArgs = []) {
  mkdirSync(logDir, { recursive: true });
  const json = join(logDir, `${phase}.json`);
  rmSync(json, { force: true });
  const env = {
    ...appEnv,
    E2E_STACK: '1',
    E2E_NO_SERVER: '1',
    E2E_BASE_URL: WEB,
    E2E_POSTGRES_CONTAINER: `${COMPOSE_PROJECT}-postgres-1`,
    E2E_OUTPUT_DIR: `test-results/${phase}`,
    PLAYWRIGHT_HTML_OUTPUT_DIR: `playwright-report/${phase}`,
    PLAYWRIGHT_JSON_OUTPUT_NAME: json,
    // One directory per phase: the blob reporter empties its directory first, so a shared one kept only the last phase.
    PLAYWRIGHT_BLOB_OUTPUT_DIR: join(root, 'blob-report', phase),
    PLAYWRIGHT_BLOB_OUTPUT_NAME: `${phase}-${process.env.E2E_SHARD_NAME ?? 'local'}.zip`,
    ...extraEnv,
  };
  const base = [playwrightCli(), 'test', ...projects.map((p) => `--project=${p}`), ...extraArgs];
  const args = [
    ...base,
    ...balancedShard(phase, base, env),
    // A shard can legitimately own no spec of a small phase (e.g. the single prod-no-devtools spec).
    ...(playwrightExtra.some((a) => a.startsWith('--shard')) ? ['--pass-with-no-tests'] : []),
  ];
  log(`playwright phase "${phase}": projects ${projects.join(', ')}`);
  const r = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
  if (!existsSync(json))
    return {
      phase,
      ok: false,
      expected: 0,
      unexpected: 0,
      flaky: 0,
      skipped: 0,
      note: 'no report produced',
    };
  const { stats } = JSON.parse(readFileSync(json, 'utf8'));
  return {
    phase,
    ok: r.status === 0,
    expected: stats.expected,
    unexpected: stats.unexpected,
    flaky: stats.flaky,
    skipped: stats.skipped,
  };
}

/**
 * E2E stack only: lets specs act as a seeded user through the API with the web client's password grant. The shipped
 * realm keeps it OFF (it is never enabled in production configuration); here it is switched on once, after the realm is
 * up, so no spec has to toggle a shared Keycloak client (parallel specs would race on it).
 */
async function enableDirectAccessGrants() {
  const origin = new URL(ISSUER).origin;
  const login = await fetch(`${origin}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: process.env.KEYCLOAK_ADMIN ?? 'admin',
      password: process.env.KEYCLOAK_ADMIN_PASSWORD ?? 'admin',
    }),
  });
  if (!login.ok) throw new Error(`keycloak admin login failed (HTTP ${login.status})`);
  const headers = {
    authorization: `Bearer ${(await login.json()).access_token}`,
    'content-type': 'application/json',
  };
  const base = `${origin}/admin/realms/plan/clients`;
  const found = await (await fetch(`${base}?clientId=plan-web`, { headers })).json();
  if (!found[0]) throw new Error('keycloak client plan-web not found');
  const client = await (await fetch(`${base}/${found[0].id}`, { headers })).json();
  if (client.directAccessGrantsEnabled !== true) {
    const put = await fetch(`${base}/${found[0].id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ...client, directAccessGrantsEnabled: true }),
    });
    if (put.status !== 204)
      throw new Error(`could not enable direct access grants (HTTP ${put.status})`);
  }
  const check = await (await fetch(`${base}/${found[0].id}`, { headers })).json();
  if (check.directAccessGrantsEnabled !== true)
    throw new Error('direct access grants are not enabled');
}

async function main() {
  const results = [];
  await preflight();
  ownsStack = true; // from here on teardown is ours to do (never tear down a stack another run owns)
  rmSync(logDir, { recursive: true, force: true });
  mkdirSync(logDir, { recursive: true });

  // 1. Infrastructure.
  docker(['up', '-d', '--wait']);
  // The container healthcheck only proves Keycloak's management port answers. The realm is only usable once it has
  // served its discovery document AND rendered its login page: the first render of the login theme is the slow one
  // (seconds, cold), and the first spec to click "Continue with SSO" must not be the one paying for it. This is the
  // same request the browser makes after /auth/login redirects to Keycloak.
  const realmStart = Date.now();
  await waitFor('keycloak realm', `${ISSUER}/.well-known/openid-configuration`, {
    timeoutMs: 120_000,
    ready: true,
  });
  const loginPage = `${ISSUER}/protocol/openid-connect/auth?${new URLSearchParams({
    client_id: 'plan-web',
    response_type: 'code',
    scope: 'openid',
    redirect_uri: `http://localhost:${PORTS.web}/auth/callback`,
    state: 'e2e-stack-readiness',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', // PKCE is mandatory for this client
    code_challenge_method: 'S256',
  })}`;
  await waitFor('keycloak login page', loginPage, { timeoutMs: 120_000, ready: true });
  console.log(`[e2e-stack] keycloak realm and login page ready after ${Date.now() - realmStart}ms`);
  await enableDirectAccessGrants();
  // Task 4.8a: the realm MFA policy (amr references on the password and OTP forms) and, as MFA_ENFORCEMENT is on
  // in this stack, the second factor REQUIRED for holders of plan-mfa-required (plan-owner/plan-admin/plan-finance).
  {
    const { adminToken, applyMfaPolicy, applyRequiredSecondFactor } =
      await import('../infrastructure/keycloak/mfa-policy.mjs');
    const origin = new URL(ISSUER).origin;
    const token = await adminToken(origin);
    await applyMfaPolicy({ origin, token });
    await applyRequiredSecondFactor({
      origin,
      token,
      enforce: appEnv.MFA_ENFORCEMENT === 'enforce',
    });
  }
  // migrate also syncs the permission catalog: it runs the compiled sync (dist) of @plan/database, which reads the
  // built @plan/permissions.
  if (!PREBUILT)
    run(process.execPath, [turboBin(), 'run', 'build', '--filter=@plan/database'], {
      label: 'turbo',
    });
  run('pnpm', ['--filter', '@plan/database', 'migrate']);
  run('pnpm', ['db:seed']);

  // 2. API and worker from dist (they run as development: the worker's SMTP relay (Mailpit) is plain, and production
  // demands TLS for it; the web servers below are production builds).
  if (!PREBUILT)
    run(
      process.execPath,
      [turboBin(), 'run', 'build', '--filter=@plan/api', '--filter=@plan/worker'],
      { label: 'turbo' },
    );
  await startServer(
    'one-os-mock',
    process.execPath,
    ['scripts/one-os-mock.mjs', String(PORTS.mockOneOs)],
    {
      cwd: root,
      port: PORTS.mockOneOs,
      env: process.env,
    },
  );
  const api = await startServer('api', process.execPath, ['dist/main.js'], {
    cwd: join(root, 'apps/api'),
    port: PORTS.api,
    env: { ...appEnv, NODE_ENV: 'development' },
  });
  await waitFor('api', `${API}/health`, { server: api, timeoutMs: 60_000 });
  const worker = await startServer('worker', process.execPath, ['dist/main.js'], {
    cwd: join(root, 'apps/worker'),
    port: PORTS.worker,
    env: { ...appEnv, NODE_ENV: 'development' },
  });
  // /ready answers 503 until PostgreSQL and Valkey are reachable and the dispatcher is polling.
  await waitFor('worker', `${WORKER}/ready`, { server: worker, timeoutMs: 60_000, ready: true });
  // The worker must be ready WITH its file pipeline: the object store (SeaweedFS S3) and the virus scanner (ClamAV).
  const readiness = await (await fetch(`${WORKER}/ready`)).json();
  const probed = readiness.checks.map((c) => c.name).sort();
  for (const need of ['database', 'object-store', 'valkey', 'virus-scanner'])
    if (!probed.includes(need)) throw new Error(`worker /ready does not probe ${need}: ${probed}`);
  log(`worker /ready: ${readiness.checks.map((c) => `${c.name}=${c.status}`).join(' ')}`);

  // 3. Web. Its workspace dependencies are built once, up front (no shell involved: `^` is special in cmd.exe); the
  // web app itself once per NEXT_PUBLIC_ENABLE_DEV_TOOLS value (the flag is inlined at build time).
  const buildWeb = (extra, variant) => {
    if (!PREBUILT) run('pnpm', ['--filter', '@plan/web', 'build'], { env: webEnv(extra, variant) });
  };
  const startWeb = async (name, port, extra, variant) => {
    const web = await startServer(
      name,
      process.execPath,
      [nextBin(), 'start', '--port', String(port)],
      {
        cwd: join(root, 'apps/web'),
        port,
        env: webEnv(extra, variant),
      },
    );
    await waitFor(name, `http://localhost:${port}/health`, { server: web });
    return web;
  };
  const stopWeb = async (web, port) => {
    killTree(web);
    await waitPortFree(port);
  };
  if (!PREBUILT)
    run(process.execPath, [turboBin(), 'run', 'build', '--filter=@plan/web^...'], {
      label: 'turbo',
    });

  // 3a. Production web WITH dev tools: every non-auth spec (chromium + mobile).
  if (want('shell')) {
    buildWeb({ NEXT_PUBLIC_ENABLE_DEV_TOOLS: 'true' }, 'devtools');
    const web = await startWeb(
      'web',
      PORTS.web,
      { NEXT_PUBLIC_ENABLE_DEV_TOOLS: 'true' },
      'devtools',
    );
    results.push(playwright('shell', ['chromium', 'mobile']));
    await stopWeb(web, PORTS.web);
  }

  // 3b + 3c. Production web WITHOUT the flag (a second build into the same .next). It is what a real deployment
  // serves, so it carries both the "no dev surfaces in production" spec (:3101) and the real sign-in specs (:3000,
  // the port the Keycloak realm redirects to), against the real Keycloak, API, worker and Mailpit.
  if (want('prod-no-devtools') || want('auth')) {
    buildWeb({ NEXT_PUBLIC_ENABLE_DEV_TOOLS: undefined }, 'prod');
  }
  if (want('prod-no-devtools')) {
    const web = await startWeb(
      'web-no-dev-tools',
      PORTS.webNoDevTools,
      { NEXT_PUBLIC_ENABLE_DEV_TOOLS: undefined },
      'prod',
    );
    results.push(
      playwright('prod-no-devtools', ['prod-no-devtools'], { E2E_PROD_BASE_URL: WEB_NO_DEV_TOOLS }),
    );
    await stopWeb(web, PORTS.webNoDevTools);
  }
  if (want('auth')) {
    const web = await startWeb(
      'web-auth',
      PORTS.web,
      { NEXT_PUBLIC_ENABLE_DEV_TOOLS: undefined },
      'prod',
    );
    // One worker: these specs share one Keycloak, one database and the same users.
    results.push(playwright('auth', ['auth'], {}, ['--workers=1']));
    await stopWeb(web, PORTS.web);
  }

  return results;
}

async function teardown() {
  if (!ownsStack) return;
  await stopServers();
  if (KEEP) {
    log(
      `--keep: stack left running (compose project ${COMPOSE_PROJECT}); stop it with: docker compose -p ${COMPOSE_PROJECT} -f infrastructure/docker-compose.dev.yml down -v`,
    );
    return;
  }
  try {
    docker(['down', '-v', '--remove-orphans']);
  } catch (err) {
    console.error(`[e2e-stack] teardown failed: ${err.message}`);
  }
}

if (BUILD_ONLY) {
  // CI build job: compile everything once; the E2E shards reuse the outputs (E2E_PREBUILT=1).
  try {
    run(
      process.execPath,
      [
        turboBin(),
        'run',
        'build',
        '--filter=@plan/api',
        '--filter=@plan/worker',
        '--filter=@plan/web^...',
      ],
      { label: 'turbo' },
    );
    for (const [variant, flag] of [
      ['devtools', 'true'],
      ['prod', undefined],
    ])
      run('pnpm', ['--filter', '@plan/web', 'build'], {
        env: webEnv({ NEXT_PUBLIC_ENABLE_DEV_TOOLS: flag }, variant),
      });
    process.exit(0);
  } catch (err) {
    console.error(`[e2e-stack] build failed: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
}

let exitCode = 1;
let interrupted = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, () => {
    interrupted = true;
    stopServers().then(() => process.exit(130));
  });
}
try {
  const results = await main();
  console.log('\n[e2e-stack] summary');
  let failed = false;
  for (const r of results) {
    const sharded = playwrightExtra.some((a) => a.startsWith('--shard'));
    const bad =
      !r.ok || r.unexpected > 0 || r.flaky > 0 || r.skipped > 0 || (r.expected === 0 && !sharded);
    if (bad) failed = true;
    console.log(
      `  ${bad ? 'FAIL' : 'ok  '} ${r.phase}: passed=${r.expected} failed=${r.unexpected} flaky=${r.flaky} skipped=${r.skipped}${r.note ? ` (${r.note})` : ''}`,
    );
  }
  if (results.some((r) => r.skipped > 0))
    console.error(
      '[e2e-stack] skipped tests are not allowed: exclude by project config or tag instead.',
    );
  exitCode = failed ? 1 : 0;
} catch (err) {
  console.error(`\n[e2e-stack] FAILED: ${err instanceof Error ? err.message : err}`);
  for (const s of children) {
    if (existsSync(s.file)) {
      const lines = readFileSync(s.file, 'utf8').split('\n').slice(-40).join('\n');
      console.error(`--- tail of ${s.file}\n${lines}`);
    }
  }
} finally {
  if (!interrupted) await teardown();
}
process.exit(exitCode);
