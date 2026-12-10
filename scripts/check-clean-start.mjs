#!/usr/bin/env node
// Clean-start check for the local infrastructure stack.
// Brings the stack up, waits for healthchecks, then probes each service.
// Exits non-zero on any failure. Host ports honour the same env vars as the compose file.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const compose = ['compose', '-f', 'infrastructure/docker-compose.dev.yml'];
const env = process.env;
const port = (name, def) => env[name] || String(def);

const KEYCLOAK = `http://localhost:${port('KEYCLOAK_PORT', 8080)}`;
const MAILPIT = `http://localhost:${port('MAILPIT_UI_PORT', 8025)}`;
const S3 = env.S3_ENDPOINT || `http://localhost:${port('S3_PORT', 8333)}`;
const REQUIRED = ['postgres', 'valkey', 'keycloak', 'seaweedfs', 'mailpit'];

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
};

const docker = (args, opts = {}) =>
  spawnSync('docker', [...compose, ...args], { cwd: root, encoding: 'utf8', ...opts });

async function check(name, fn) {
  try {
    const detail = await fn();
    record(name, true, detail);
  } catch (err) {
    record(name, false, err instanceof Error ? err.message : String(err));
  }
}

async function http(url, { okStatuses } = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (okStatuses ? !okStatuses.includes(res.status) : !res.ok) {
    throw new Error(`${url} returned HTTP ${res.status}`);
  }
  return res;
}

function psql(user, password, sql) {
  const r = docker([
    'exec',
    '-T',
    '-e',
    `PGPASSWORD=${password}`,
    'postgres',
    'psql',
    '-h',
    '127.0.0.1',
    '-U',
    user,
    '-d',
    'plan',
    '-At',
    '-c',
    sql,
  ]);
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || 'psql failed').trim());
  return r.stdout.trim();
}

console.log('Starting stack (docker compose up -d --wait)...');
const up = docker(['up', '-d', '--wait', '--wait-timeout', '240'], { stdio: 'inherit' });
if (up.status !== 0) {
  console.error('FAIL  docker compose up --wait failed (a service did not become healthy)');
  process.exit(1);
}

await check('compose: all services healthy', () => {
  const r = docker(['ps', '--all', '--format', 'json']);
  const rows = r.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const bad = [];
  for (const svc of REQUIRED) {
    const row = rows.find((x) => x.Service === svc);
    if (!row || row.State !== 'running' || (row.Health && row.Health !== 'healthy')) {
      bad.push(`${svc}=${row ? `${row.State}/${row.Health}` : 'missing'}`);
    }
  }
  const init = rows.find((x) => x.Service === 'seaweedfs-init');
  if (init && init.ExitCode !== 0) bad.push(`seaweedfs-init exit=${init.ExitCode}`);
  if (bad.length) throw new Error(bad.join(', '));
  return REQUIRED.join(', ');
});

await check('postgres: database plan and roles exist', () => {
  const roles = psql(
    'postgres',
    'postgres_dev',
    "SELECT rolname || ':' || rolbypassrls || ':' || rolsuper FROM pg_roles WHERE rolname IN ('plan_app','plan_worker','plan_migrator') ORDER BY 1",
  );
  const lines = roles.split('\n');
  if (!lines.includes('plan_app:false:false'))
    throw new Error(`plan_app missing or bypasses RLS/superuser (${roles})`);
  if (!lines.includes('plan_worker:false:false'))
    throw new Error(`plan_worker missing or bypasses RLS/superuser (${roles})`);
  if (!lines.includes('plan_migrator:false:false'))
    throw new Error(`plan_migrator missing (${roles})`);
  return 'plan_app and plan_worker rolbypassrls=false, plan_migrator present';
});

await check('postgres: plan_migrator owns db, plan_app does not', () => {
  const owner = psql(
    'postgres',
    'postgres_dev',
    "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='plan'",
  );
  if (owner !== 'plan_migrator') throw new Error(`database owner is ${owner}`);
  const canCreate = psql(
    'plan_app',
    'plan_app_dev',
    "SELECT has_schema_privilege('plan_app','public','CREATE')",
  );
  if (canCreate !== 'f') throw new Error('plan_app can create objects in schema public');
  return 'owner=plan_migrator, plan_app cannot CREATE';
});

await check('postgres: runtime and migration logins work', () => {
  psql('plan_app', 'plan_app_dev', 'SELECT 1');
  psql('plan_worker', 'plan_worker_dev', 'SELECT 1');
  psql('plan_migrator', 'plan_migrator_dev', 'SELECT 1');
  return 'all three roles can log in';
});

await check('valkey: PING', () => {
  const r = docker(['exec', '-T', 'valkey', 'valkey-cli', 'ping']);
  if (r.stdout.trim() !== 'PONG') throw new Error(r.stderr || r.stdout);
  return 'PONG';
});

await check('keycloak: realm discovery URL', async () => {
  const url = `${KEYCLOAK}/realms/plan/.well-known/openid-configuration`;
  const doc = await (await http(url)).json();
  if (!String(doc.issuer).endsWith('/realms/plan'))
    throw new Error(`unexpected issuer ${doc.issuer}`);
  return doc.issuer;
});

await check('keycloak: plan-web client is registered', async () => {
  const body = new URLSearchParams({
    grant_type: 'password',
    client_id: 'plan-web',
    client_secret: 'plan-web-dev-secret',
    username: 'ownerA@orga.test',
    password: 'Passw0rd!',
  });
  const res = await fetch(`${KEYCLOAK}/realms/plan/protocol/openid-connect/token`, {
    method: 'POST',
    body,
    signal: AbortSignal.timeout(10_000),
  });
  // Direct grants are disabled for plan-web on purpose: a 401/400 "unauthorized_client" still proves the client exists.
  const json = await res.json();
  if (res.ok) return 'token issued';
  if (json.error === 'unauthorized_client')
    return 'plan-web exists (direct grant disabled, as designed)';
  throw new Error(`${res.status} ${JSON.stringify(json)}`);
});

await check('mailpit: UI responds', async () => {
  await http(`${MAILPIT}/`);
  await http(`${MAILPIT}/api/v1/info`);
  return MAILPIT;
});

await check('s3 (SeaweedFS): endpoint responds', async () => {
  // Identities are configured, so an anonymous request is answered with 403 AccessDenied: the S3 API is up.
  const res = await http(S3, { okStatuses: [200, 403] });
  return `${S3} HTTP ${res.status}`;
});

await check('s3: dev bucket exists', () => {
  const bucket = env.S3_BUCKET || 'plan-dev';
  const r = docker([
    'exec',
    '-T',
    'seaweedfs',
    'sh',
    '-c',
    `echo "s3.bucket.list" | weed shell -master=localhost:9333`,
  ]);
  if (!r.stdout.includes(bucket))
    throw new Error(`bucket ${bucket} not found: ${r.stdout}${r.stderr}`);
  return bucket;
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
