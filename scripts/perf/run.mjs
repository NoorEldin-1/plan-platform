#!/usr/bin/env node
// Performance run (task 4.9): representative dataset + load + queue age + query plans, end to end.
//
//   PERF_SEED_ALLOW=1 node scripts/perf/run.mjs [--scale=full|smoke] [--duration=5m] [--baseline] [--keep]
//   PERF_SEED_ALLOW=1 node scripts/perf/run.mjs --chat     chat only: load, then failures (chat.mjs)
//
// GitHub-hosted runners only (perf.yml); never point it at an owner server. Steps:
//   1. dev compose stack (own project `plan-perf`, fresh volumes) + scripts/perf/compose.perf.yml (pg_stat_statements,
//      auto_explain); Keycloak direct grants on and one account per load-test identity;
//   2. migrate, dev seed, perf dataset (scripts/perf/seed.mjs). --baseline drops the indexes of the performance
//      migration first, so the same run measures the schema WITHOUT them ("before");
//   3. API + worker from dist; k6 (tests/load/main.js) while a sampler records the queue age every second;
//   4. EXPLAIN (ANALYZE, BUFFERS) of the hot queries (queries.mjs), top statements from pg_stat_statements, the
//      auto_explain log; summary.json / summary.md in perf-results/ (uploaded by perf.yml).
// Exit code 1 when a k6 threshold or the queue-age target fails.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  DEV_ORG_A,
  PERF_PASSWORD,
  SCALES,
  TARGETS,
  VU_APPROVERS,
  VU_OWNERS,
  assertPerfAllowed,
  parsePrometheus,
  percentile,
  vuApproverEmail,
  vuOwnerEmail,
} from './lib.mjs';
import { runChatLoad } from './chat.mjs';
import { explainAll } from './queries.mjs';
import { parseArgs, seedPerfDataset } from './seed.mjs';
import { perfIndexNames } from './indexes.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const CHAT = flag('chat');
const { scale, anchor } = parseArgs(CHAT ? ['--scale=smoke', ...argv] : argv);
const DURATION =
  argv.find((a) => a.startsWith('--duration='))?.slice(11) ?? (scale === 'smoke' ? '1m' : '5m');
const BASELINE = flag('baseline');
const KEEP = flag('keep');
const OUT = join(root, 'perf-results');
const isWin = process.platform === 'win32';

const ISSUER = 'http://localhost:8080/realms/plan';
const API = 'http://localhost:4000';
const WORKER = 'http://localhost:4100';
const SUPERUSER_URL = 'postgresql://postgres:postgres_dev@localhost:5432/plan';
const METRICS_TOKEN = 'perf-metrics-token-0123456789abcdef';
const compose = [
  'compose',
  '-p',
  'plan-perf',
  '-f',
  'infrastructure/docker-compose.dev.yml',
  '-f',
  'scripts/perf/compose.perf.yml',
];

/** Same configuration as the E2E stack (scripts/e2e-stack.mjs), minus the web app. */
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
  SESSION_SECRET: 'perf-session-secret-perf-session-secret-0123456789',
  // All k6 identities share one source IP: limits as high as the E2E stack's, so the limiter still runs (its cost
  // is measured) but never throttles the load model itself.
  RATE_LIMIT_IP_PER_MINUTE: '1000000',
  RATE_LIMIT_USER_PER_MINUTE: '1000000',
  RATE_LIMIT_ORG_PER_MINUTE: '1000000',
  APP_URL: 'http://localhost:3000',
  API_URL: API,
  API_PORT: '4000',
  ALLOWED_ORIGINS: 'http://localhost:3000',
  S3_ENDPOINT: 'http://localhost:8333',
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
  QUEUE_PREFIX: 'plan-perf',
  EMAIL_FROM: 'PLAN <no-reply@plan.local>',
  INTERNAL_PROXY_SECRET: 'perf-internal-proxy-secret-0123456789-abcdef',
  TRUSTED_PROXY_HOPS: '1',
  SOCIAL_TOKEN_ENCRYPTION_KEYS: 't1:ZTJlLXNvY2lhbC10b2tlbi1rZXktMDEyMzQ1Njc4OSE=',
  SOCIAL_MOCK_PROVIDER_URL: 'http://localhost:4900',
  SOCIAL_MOCK_PROVIDER_TIMEOUT_MS: '3000',
  METRICS_TOKEN,
  PLAN_SKIP_DOTENV: '1',
  PERF_DATABASE_URL: SUPERUSER_URL,
};
delete appEnv.NODE_ENV;

const log = (msg) => console.log(`\n[perf] ${msg}`);
const children = [];

function run(cmd, args, { env = appEnv, label = cmd, capture = false } = {}) {
  log(`$ ${label} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, {
    cwd: root,
    env,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    shell: isWin && cmd === 'pnpm',
  });
  if (r.status !== 0)
    throw new Error(`${label} ${args.join(' ')} exited with ${r.status ?? r.signal}`);
  return r.stdout;
}

function startServer(name, cwd, extraEnv = {}) {
  const file = join(OUT, `${name}.log`);
  const fd = openSync(file, 'a');
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: join(root, cwd),
    env: { ...appEnv, NODE_ENV: 'development', LOG_LEVEL: 'warn', ...extraEnv },
    stdio: ['ignore', fd, fd],
    detached: !isWin,
  });
  closeSync(fd);
  const server = { name, child, file, exited: false };
  child.once('exit', (code) => Object.assign(server, { exited: true, code }));
  children.push(server);
  return server;
}

async function waitFor(name, url, { timeoutMs = 120_000, server, status = (s) => s < 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    if (server?.exited)
      throw new Error(`${name} exited early (code ${server.code}); see ${server.file}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
      if (status(res.status)) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await sleep(1000);
  }
  throw new Error(`${name} not ready at ${url} within ${timeoutMs / 1000}s (${last})`);
}

/** Kills the process the hard way (no graceful stop), like a crash or an out-of-memory kill. */
async function crash(server) {
  if (isWin) spawnSync('taskkill', ['/PID', String(server.child.pid), '/T', '/F']);
  else process.kill(-server.child.pid, 'SIGKILL');
  while (!server.exited) await sleep(50);
}

async function keycloakAdmin() {
  const origin = new URL(ISSUER).origin;
  const login = await fetch(`${origin}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: 'admin',
      password: 'admin',
    }),
  });
  if (!login.ok) throw new Error(`keycloak admin login failed (HTTP ${login.status})`);
  return {
    base: `${origin}/admin/realms/plan`,
    headers: {
      authorization: `Bearer ${(await login.json()).access_token}`,
      'content-type': 'application/json',
    },
  };
}

/** Chat: two API instances under load, then one after the other crashes and Valkey restarts. */
async function chatRun(su, api) {
  const second = { API_PORT: '4001' };
  const servers = { first: api, second: startServer('api-2', 'apps/api', second) };
  await waitFor('second api', 'http://localhost:4001/health', { server: servers.second });
  const { ok, markdown, result } = await runChatLoad({
    root,
    org: DEV_ORG_A,
    su,
    apis: [API, 'http://localhost:4001'],
    oidc: {
      issuer: ISSUER,
      clientId: appEnv.OIDC_CLIENT_ID,
      clientSecret: appEnv.OIDC_CLIENT_SECRET,
    },
    steadySeconds: 120,
    chaosSeconds: 150,
    failures: [
      {
        atSecond: 20,
        name: 'the first API instance crashes',
        run: async () => {
          await crash(servers.first);
          await sleep(5000);
          servers.first = startServer('api', 'apps/api');
        },
      },
      {
        atSecond: 60,
        name: 'Valkey restarts',
        run: () => run('docker', [...compose, 'restart', 'valkey']),
      },
      {
        atSecond: 95,
        name: 'the second API instance crashes',
        run: async () => {
          await crash(servers.second);
          await sleep(5000);
          servers.second = startServer('api-2', 'apps/api', second);
        },
      },
    ],
    shortTokens: async () => {
      const { base, headers } = await keycloakAdmin();
      const realm = await (await fetch(base, { headers })).json();
      const put = await fetch(base, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ ...realm, accessTokenLifespan: 45 }),
      });
      if (put.status !== 204) throw new Error(`token lifetime: HTTP ${put.status}`);
    },
    log,
  });
  writeFileSync(join(OUT, 'summary.json'), JSON.stringify(result, null, 2));
  writeFileSync(join(OUT, 'summary.md'), `${markdown}\n`);
  const statements = await topStatements(su);
  writeFileSync(
    join(OUT, 'pg-stat-statements.md'),
    statements.map((s) => `${s.calls} calls, mean ${s.mean_ms} ms: ${s.query}`).join('\n'),
  );
  console.log(markdown);
  if (!ok) process.exitCode = 1;
}

/** Direct access grants on the web client (E2E stack only, never in shipped config) + the load-test accounts. */
async function prepareKeycloak() {
  const { base, headers } = await keycloakAdmin();
  const [client] = await (await fetch(`${base}/clients?clientId=plan-web`, { headers })).json();
  const full = await (await fetch(`${base}/clients/${client.id}`, { headers })).json();
  const put = await fetch(`${base}/clients/${client.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ ...full, directAccessGrantsEnabled: true }),
  });
  if (put.status !== 204)
    throw new Error(`could not enable direct access grants (HTTP ${put.status})`);
  const emails = [
    ...Array.from({ length: VU_OWNERS }, (_, i) => vuOwnerEmail(i + 1)),
    ...Array.from({ length: VU_APPROVERS }, (_, i) => vuApproverEmail(i + 1)),
  ];
  for (const email of emails) {
    const res = await fetch(`${base}/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: email,
        email,
        firstName: 'Perf',
        lastName: email.split('@')[0],
        enabled: true,
        emailVerified: true,
        credentials: [{ type: 'password', value: PERF_PASSWORD, temporary: false }],
      }),
    });
    if (res.status !== 201 && res.status !== 409)
      throw new Error(`keycloak user ${email}: HTTP ${res.status} ${await res.text()}`);
  }
  log(`keycloak: direct grants on, ${emails.length} load-test accounts`);
}

/** Every second: the worker's outbox queue gauge, the oldest undelivered outbox event, the oldest due publish job. */
function startQueueSampler(pool) {
  const samples = [];
  let stop = false;
  const loop = (async () => {
    while (!stop) {
      const at = Date.now();
      const sample = { at };
      try {
        const res = await fetch(`${WORKER}/metrics`, {
          headers: { authorization: `Bearer ${METRICS_TOKEN}` },
          signal: AbortSignal.timeout(2000),
        });
        const m = parsePrometheus(await res.text()).find(
          (x) => x.name === 'plan_queue_oldest_job_age_seconds',
        );
        sample.workerQueueAge = m?.value ?? null;
      } catch {
        sample.workerQueueAge = null;
      }
      try {
        const { rows } = await pool.query(`
          SELECT
            (SELECT coalesce(extract(epoch FROM now() - min(available_at)), 0) FROM outbox_events
              WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL AND available_at <= now()) AS outbox,
            (SELECT coalesce(extract(epoch FROM now() - min(run_at)), 0) FROM publishing_jobs
              WHERE status IN ('scheduled', 'retry_wait') AND run_at <= now()) AS publishing`);
        sample.outboxAge = Number(rows[0].outbox);
        sample.publishingAge = Number(rows[0].publishing);
      } catch (err) {
        sample.error = err.message;
      }
      samples.push(sample);
      await sleep(Math.max(0, 1000 - (Date.now() - at)));
    }
  })();
  return {
    async stop() {
      stop = true;
      await loop;
      return samples;
    },
  };
}

function queueAgeStats(samples) {
  const series = (key) => samples.map((s) => s[key]).filter((v) => typeof v === 'number');
  const stat = (key) => {
    const v = series(key);
    return { samples: v.length, p95: percentile(v, 95), max: v.length ? Math.max(...v) : 0 };
  };
  return {
    workerQueue: stat('workerQueueAge'),
    outbox: stat('outboxAge'),
    publishing: stat('publishingAge'),
  };
}

function spawnAsync(cmd, args) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd: root, stdio: 'inherit' });
    child.once('error', fail);
    child.once('exit', (status, signal) => done({ status: status ?? signal }));
  });
}

/** One identity through the real login and two API reads before the load: a broken setup fails here, loudly. */
async function preflight() {
  const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: appEnv.OIDC_CLIENT_ID,
      client_secret: appEnv.OIDC_CLIENT_SECRET,
      username: vuOwnerEmail(1),
      password: PERF_PASSWORD,
      scope: 'openid email profile',
    }),
  });
  const body = await res.json();
  if (!body.access_token)
    throw new Error(`preflight login: HTTP ${res.status} ${JSON.stringify(body)}`);
  const headers = { authorization: `Bearer ${body.access_token}`, 'x-org-id': DEV_ORG_A };
  for (const path of ['/me', '/projects?limit=1']) {
    const r = await fetch(`${API}/api/v1${path}`, { headers });
    const text = await r.text();
    if (r.status !== 200)
      throw new Error(`preflight GET ${path}: HTTP ${r.status} ${text.slice(0, 500)}`);
  }
  log('preflight: login and API reads OK');
}

async function topStatements(pool) {
  const { rows } = await pool.query(`
    SELECT calls, round(total_exec_time::numeric, 1) AS total_ms, round(mean_exec_time::numeric, 2) AS mean_ms,
           round(max_exec_time::numeric, 1) AS max_ms, rows, shared_blks_hit + shared_blks_read AS blocks,
           left(regexp_replace(query, '\\s+', ' ', 'g'), 600) AS query
      FROM pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid
     WHERE r.rolname IN ('plan_app', 'plan_worker')
     ORDER BY total_exec_time DESC LIMIT 30`);
  return rows;
}

const ms = (v) => (Number.isFinite(v) ? `${v.toFixed(1)} ms` : 'n/a');

function writeSummary(result) {
  writeFileSync(join(OUT, 'summary.json'), JSON.stringify(result, null, 2));
  const k = result.k6;
  const lines = [
    `# Performance run ${result.runId} (${result.scale}${result.baseline ? ', BASELINE without perf indexes' : ''})`,
    '',
    `Commit ${result.commit}, anchor ${result.anchor}, duration ${result.duration}, runner ${result.runner}.`,
    `Targets (${TARGETS.status}): reads p95 < ${TARGETS.readP95Ms} ms, writes p95 < ${TARGETS.writeP95Ms} ms,`,
    `queue age p95 < ${TARGETS.queueAgeP95Seconds} s, errors < ${TARGETS.maxErrorRate * 100}%.`,
    '',
    '| Measure | p95 | Target | Result |',
    '| --- | --- | --- | --- |',
    `| API reads | ${ms(k.readP95)} | < ${TARGETS.readP95Ms} ms | ${k.readP95 < TARGETS.readP95Ms ? 'pass' : 'FAIL'} |`,
    `| API writes | ${ms(k.writeP95)} | < ${TARGETS.writeP95Ms} ms | ${k.writeP95 < TARGETS.writeP95Ms ? 'pass' : 'FAIL'} |`,
    `| Queue age (worst series) | ${result.queueAge.p95.toFixed(1)} s | < ${TARGETS.queueAgeP95Seconds} s | ${result.queueAge.pass ? 'pass' : 'FAIL'} |`,
    `| Failed requests | ${(k.errorRate * 100).toFixed(2)}% | < ${TARGETS.maxErrorRate * 100}% | ${k.errorRate < TARGETS.maxErrorRate ? 'pass' : 'FAIL'} |`,
    '',
    `Load: ${k.requests} requests (${k.requestRate.toFixed(1)}/s), ${k.droppedIterations} dropped iterations (k6 could not keep the arrival rate).`,
    '',
    '## Per endpoint',
    '',
    '| Endpoint | kind | count | p50 | p95 | p99 | max |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...k.endpoints.map(
      (e) =>
        `| ${e.name} | ${e.kind} | ${e.count} | ${ms(e.med)} | ${ms(e.p95)} | ${ms(e.p99)} | ${ms(e.max)} |`,
    ),
    '',
    '## Queue age (seconds)',
    '',
    '| Series | samples | p95 | max |',
    '| --- | --- | --- | --- |',
    ...Object.entries(result.queueAge.series).map(
      ([n, s]) => `| ${n} | ${s.samples} | ${s.p95.toFixed(1)} | ${s.max.toFixed(1)} |`,
    ),
    '',
    '## Hot queries, EXPLAIN (ANALYZE, BUFFERS) as plan_app',
    '',
    '| Query | API | execution |',
    '| --- | --- | --- |',
    ...result.explain.map((e) => `| ${e.name} | ${e.source} | ${ms(e.executionMs)} |`),
    '',
    'Full plans: explain.md. Top statements: pg-stat-statements.md. Slow-statement plans: postgres.log (auto_explain).',
  ];
  writeFileSync(join(OUT, 'summary.md'), `${lines.join('\n')}\n`);
  writeFileSync(
    join(OUT, 'explain.md'),
    result.explain
      .map((e) => `## ${e.name}\n\n${e.source}\n\n\`\`\`\n${e.plan}\n\`\`\`\n`)
      .join('\n'),
  );
}

function readK6(writes) {
  const data = JSON.parse(readFileSync(join(OUT, 'k6-summary.json'), 'utf8'));
  const m = data.metrics;
  const trend = (key) => m[key]?.values ?? {};
  const endpoints = Object.keys(m)
    .map((key) => key.match(/^http_req_duration\{name:(.+)\}$/)?.[1])
    .filter(Boolean)
    .map((name) => {
      const v = trend(`http_req_duration{name:${name}}`);
      return {
        name,
        kind: writes.includes(name) ? 'write' : 'read',
        count: v.count ?? 0,
        med: v.med,
        p95: v['p(95)'],
        p99: v['p(99)'],
        max: v.max,
      };
    })
    .sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0));
  const failed = m.http_req_failed?.values ?? {};
  return {
    readP95: trend('http_req_duration{kind:read}')['p(95)'],
    writeP95: trend('http_req_duration{kind:write}')['p(95)'],
    errorRate: failed.rate ?? 0,
    requests: m.http_reqs?.values?.count ?? 0,
    requestRate: m.http_reqs?.values?.rate ?? 0,
    droppedIterations: m.dropped_iterations?.values?.count ?? 0,
    endpoints,
  };
}

async function main() {
  assertPerfAllowed(process.env, SUPERUSER_URL);
  if (!SCALES[scale]) throw new Error(`unknown scale ${scale}`);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  }).stdout.trim();

  run('docker', [...compose, 'up', '-d', '--wait']);
  await waitFor('keycloak realm', `${ISSUER}/.well-known/openid-configuration`, {
    status: (s) => s === 200,
  });
  await prepareKeycloak();

  // The seed runs from source (tsx) and needs the generated Prisma client, which a turbo cache hit on the build does
  // not restore (src/generated is not a build output). Generate it explicitly.
  run('pnpm', ['--filter', '@plan/database', 'exec', 'prisma', 'generate']);
  run(process.execPath, [
    createRequire(join(root, 'package.json')).resolve('turbo/bin/turbo'),
    'run',
    'build',
    '--filter=@plan/database',
    '--filter=@plan/api',
    '--filter=@plan/worker',
  ]);
  run('pnpm', ['--filter', '@plan/database', 'migrate']);
  run('pnpm', ['db:seed']);

  const pg = createRequire(join(root, 'packages/database/package.json'))('pg');
  const su = new pg.Pool({ connectionString: SUPERUSER_URL, max: 2 });
  const app = new pg.Pool({ connectionString: appEnv.DATABASE_URL, max: 2 });
  try {
    if (BASELINE) {
      const names = perfIndexNames();
      for (const n of names) await su.query(`DROP INDEX IF EXISTS "${n}"`);
      log(`baseline: dropped ${names.length} performance indexes (${names.join(', ')})`);
    }
    const seedStart = Date.now();
    const seed = await seedPerfDataset({ env: appEnv, scale, anchor, log: (l) => log(l) });
    const seedSeconds = (Date.now() - seedStart) / 1000;
    await su.query('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');

    const api = startServer('api', 'apps/api');
    await waitFor('api', `${API}/health`, { server: api, timeoutMs: 60_000 });
    const worker = startServer('worker', 'apps/worker');
    await waitFor('worker', `${WORKER}/ready`, {
      server: worker,
      timeoutMs: 90_000,
      status: (s) => s === 200,
    });

    if (CHAT) {
      await preflight();
      await su.query('SELECT pg_stat_statements_reset()');
      return await chatRun(su, api);
    }

    const L = SCALES[scale].large;
    const ctx = {
      org: DEV_ORG_A,
      project: (await su.query("SELECT md5('perf:project:a:7')::uuid::text AS id")).rows[0].id,
      membership: (await su.query("SELECT md5('perf:membership:a:7')::uuid::text AS id")).rows[0]
        .id,
      approver: (
        await su.query(`SELECT md5('perf:membership:a:${VU_OWNERS + 1}')::uuid::text AS id`)
      ).rows[0].id,
      user: (await su.query("SELECT md5('perf:user:a:7')::uuid::text AS id")).rows[0].id,
      workflow: (await su.query("SELECT md5('perf:workflow:a:1')::uuid::text AS id")).rows[0].id,
      // The first 50 tasks of project 7 (one page of the task list).
      pageTasks: (
        await su.query(
          "SELECT array_agg(md5('perf:task:a:' || (700000 + n))::uuid::text ORDER BY n) AS ids FROM generate_series(1, 50) AS n",
        )
      ).rows[0].ids,
    };

    await preflight();
    await su.query('SELECT pg_stat_statements_reset()');
    const sampler = startQueueSampler(su);
    log(`k6: ${scale} dataset, ${DURATION}`);
    // Asynchronous on purpose: the queue-age sampler must keep sampling while k6 runs.
    const k6 = await spawnAsync('k6', [
      'run',
      '--quiet',
      ...Object.entries({
        API_URL: API,
        OIDC_ISSUER: ISSUER,
        PERF_ORG_ID: DEV_ORG_A,
        PERF_PASSWORD,
        PERF_DURATION: DURATION,
        PERF_RUN_ID: runId,
        PERF_OUT_DIR: OUT,
        PERF_PROJECTS: String(L.projects),
        PERF_TASKS_PER_PROJECT: String(L.tasksPerProject),
        PERF_RATE_FACTOR: process.env.PERF_RATE_FACTOR ?? '1',
      }).flatMap(([k, v]) => ['--env', `${k}=${v}`]),
      'tests/load/main.js',
    ]);
    // Drain: what is still queued when the load stops must be delivered too (counted in the samples).
    await sleep(10_000);
    const samples = await sampler.stop();
    writeFileSync(join(OUT, 'queue-age-samples.json'), JSON.stringify(samples));

    const series = queueAgeStats(samples);
    const worst = Math.max(...Object.values(series).map((s) => s.p95));
    const statements = await topStatements(su);
    writeFileSync(
      join(OUT, 'pg-stat-statements.md'),
      [
        '| calls | total ms | mean ms | max ms | rows | blocks | statement |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        ...statements.map(
          (s) =>
            `| ${s.calls} | ${s.total_ms} | ${s.mean_ms} | ${s.max_ms} | ${s.rows} | ${s.blocks} | \`${s.query.replaceAll('|', '\\|')}\` |`,
        ),
      ].join('\n'),
    );
    const explain = await explainAll(app, ctx);
    const k = readK6([
      'task update',
      'approval submit',
      'approval decide',
      'timer start',
      'timer stop',
    ]);
    const result = {
      runId,
      commit,
      scale,
      anchor,
      baseline: BASELINE,
      duration: DURATION,
      runner: process.env.RUNNER_NAME ? `GitHub-hosted (${process.env.RUNNER_OS})` : 'local',
      targets: TARGETS,
      seed: { seconds: seedSeconds, steps: seed.timings, expected: seed.expected },
      k6: { ...k, exitCode: k6.status },
      queueAge: { series, p95: worst, pass: worst < TARGETS.queueAgeP95Seconds },
      explain,
    };
    writeSummary(result);
    console.log(readFileSync(join(OUT, 'summary.md'), 'utf8'));
    if (k6.status !== 0) {
      log(`k6 thresholds failed (exit ${k6.status})`);
      process.exitCode = 1;
    }
    if (!result.queueAge.pass) {
      log(`queue age p95 ${worst.toFixed(1)}s exceeds ${TARGETS.queueAgeP95Seconds}s`);
      process.exitCode = 1;
    }
  } finally {
    await Promise.allSettled([su.end(), app.end()]);
  }
}

async function teardown() {
  for (const s of children) {
    if (s.exited || !s.child.pid) continue;
    try {
      if (isWin)
        spawnSync('taskkill', ['/PID', String(s.child.pid), '/T', '/F'], { stdio: 'ignore' });
      else process.kill(-s.child.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
  const logs = spawnSync('docker', [...compose, 'logs', '--no-color', 'postgres'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
  });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'postgres.log'), `${logs.stdout ?? ''}${logs.stderr ?? ''}`);
  if (!KEEP) spawnSync('docker', [...compose, 'down', '-v'], { cwd: root, stdio: 'inherit' });
}

main()
  .catch((err) => {
    console.error(`\n[perf] FAILED: ${err instanceof Error ? err.stack : err}`);
    process.exitCode = 1;
  })
  .finally(teardown);
