// Static checks of the production packaging (task 4.10). Run: node --test infrastructure/prod/tests/
// (the CI `prod-like` job runs them before building anything).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8').replace(/\r\n/g, '\n');
// Deployment files (compose interpolation + deploy scripts, never loaded by a container), one per environment, and the
// application file shared by both environments (the only env_file of the api, worker and web containers).
const TEMPLATES = ['.env.production.example', '.env.staging.example'];
const APP_TEMPLATE = '.env.app.example';
const ALL_TEMPLATES = [...TEMPLATES, APP_TEMPLATE];

// ---------------------------------------------------------------------------------------------------------------------
// Environment variables read by the applications.

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'generated',
  'testing',
  'mock-server',
  '.next',
  'coverage',
]);
const isSource = (name) =>
  /\.(ts|tsx|mts|mjs|js)$/.test(name) && !/\.(test|spec)\.|\.int\.test\.|\.d\.ts$/.test(name);

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.'))
        out.push(...sourceFiles(join(dir, entry.name)));
    } else if (isSource(entry.name)) out.push(join(dir, entry.name));
  }
  return out;
}

const ENV_READ = [
  /\b(?:process\.)?env\??\.([A-Z][A-Z0-9_]+)\b/g, // env.NAME, process.env.NAME, env?.NAME
  /\benv\[['"]([A-Z][A-Z0-9_]+)['"]\]/g, // env['NAME']
  /\(\s*env\s*,\s*['"]([A-Z][A-Z0-9_]+)['"]/g, // required(env, 'NAME'), int(env, 'NAME', ...)
];

/** Every variable the API, worker, web app and the packages they load read from their environment. */
function variablesReadByApps() {
  const roots = ['apps/api/src', 'apps/worker/src', 'apps/web/src', 'packages'].map((p) =>
    join(root, p),
  );
  const files = roots.flatMap((r) => sourceFiles(r));
  files.push(join(root, 'apps/web/next.config.ts'));
  const found = new Map();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const re of ENV_READ)
      for (const m of text.matchAll(re))
        if (!found.has(m[1])) found.set(m[1], relative(root, file));
  }
  // Social providers: SOCIAL_<ID>_CLIENT_ID / _CLIENT_SECRET built from the provider registry.
  const registry = read('packages/social-connectors/src/providers/registry.ts');
  const block = registry.slice(
    registry.indexOf('REAL_PROVIDERS'),
    registry.indexOf('};', registry.indexOf('REAL_PROVIDERS')),
  );
  const ids = [...block.matchAll(/^\s+([a-z_]+): \(o\)/gm)].map((m) => m[1].toUpperCase());
  assert.ok(ids.length >= 5, 'social provider ids parsed from the registry');
  for (const id of ids) {
    found.set(`SOCIAL_${id}_CLIENT_ID`, 'registry.ts');
    found.set(`SOCIAL_${id}_CLIENT_SECRET`, 'registry.ts');
  }
  return found;
}

/**
 * Read by the code but deliberately NOT deployment configuration: test doubles (refused in production), hermetic test
 * switches, platform-provided variables and legacy aliases of a documented variable.
 */
const NOT_DEPLOYMENT_CONFIG = new Map([
  ['NEXT_PHASE', 'set by Next.js itself'],
  ['NEXT_RUNTIME', 'set by Next.js itself'],
  ['PLAN_VERSION', 'baked into the image at build time (Dockerfile ARG)'],
  ['AI_MOCK_URL', 'test double (refused in production)'],
  ['AI_MOCK_INPROCESS', 'test double (refused in production)'],
  ['SOCIAL_MOCK_PROVIDER_URL', 'test double (refused in production)'],
  ['SOCIAL_MOCK_PROVIDER_TIMEOUT_MS', 'test double setting'],
  ['AUTOMATION_OUTBOUND_ALLOW_PRIVATE', 'local test doubles only (refused in production)'],
  [
    'AUTOMATION_OUTBOUND_ALLOW_PRIVATE_IN_PRODUCTION',
    'override of that refusal; never in a deployment',
  ],
  ['PLAN_SKIP_DOTENV', 'hermetic test runs; production never reads .env'],
  ['PLAN_E2E', 'E2E switch'],
  ['PORT', 'alias of API_PORT, set per container by docker-compose.prod.yml'],
  ['WORKER_PORT', 'legacy alias of WORKER_HEALTH_PORT'],
  ['PATH', 'platform'],
  ['HOSTNAME', 'platform (Next.js standalone bind address, set in the image)'],
  ['NEXT_DIST_DIR', 'build-time switch for parallel E2E builds'],
  ['NEXT_OUTPUT', 'build-time switch of the production image'],
  ['DATABASE_MIGRATION_URL', 'built by docker-compose.prod.yml for the migrate container only'],
]);

const declared = (template) =>
  new Set([...template.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
const assigned = (template) => {
  const out = new Map();
  for (const m of template.matchAll(/^([A-Z][A-Z0-9_]+)=(.*)$/gm)) out.set(m[1], m[2]);
  return out;
};

test('every variable read by the applications is documented in the application template', () => {
  const vars = variablesReadByApps();
  assert.ok(
    vars.size > 60,
    `expected the scan to find the application variables (found ${vars.size})`,
  );
  // One application template serves production and staging, so a new variable is added in ONE place: as an assignment
  // when every deployment must set it, or as a commented `# NAME=` line when the application default applies.
  const names = declared(read(APP_TEMPLATE));
  const missing = [...vars].filter(
    ([name]) => !NOT_DEPLOYMENT_CONFIG.has(name) && !names.has(name),
  );
  assert.deepEqual(
    missing.map(([name]) => name),
    [],
    `${APP_TEMPLATE} does not document these variables. Add (in the matching section):\n${missing
      .map(([name, where]) => `  # ${name}=        (read in ${where})`)
      .join('\n')}\nor, for a test-only switch, list it in NOT_DEPLOYMENT_CONFIG with the reason.`,
  );
});

test('the application template documents only variables an application reads (no stale entries)', () => {
  const vars = variablesReadByApps();
  const compose = composeVariables();
  // Compose-built connection strings are documented as comments for the reader.
  const documentedOnly = new Set(['DATABASE_URL', 'WORKER_DATABASE_URL', 'VALKEY_URL']);
  const stale = [...declared(read(APP_TEMPLATE))].filter(
    (n) => !vars.has(n) && !compose.has(n) && !documentedOnly.has(n),
  );
  assert.deepEqual(stale, [], `${APP_TEMPLATE} documents variables nothing reads`);
});

test('the templates never enable a test double or a dev surface', () => {
  for (const file of ALL_TEMPLATES) {
    const values = assigned(read(file));
    assert.ok(
      !values.has('PLAN_SKIP_PREDEPLOY_BACKUP'),
      `${file}: the pre-deploy backup is mandatory`,
    );
    for (const mock of [
      'AI_MOCK_URL',
      'AI_MOCK_INPROCESS',
      'AI_MOCK_ALLOW_PRODUCTION',
      'SOCIAL_MOCK_PROVIDER_URL',
      'AUTOMATION_OUTBOUND_ALLOW_PRIVATE',
      'AUTOMATION_OUTBOUND_ALLOW_PRIVATE_IN_PRODUCTION',
    ])
      assert.ok(!values.has(mock), `${file} sets ${mock}`);
    if (file === APP_TEMPLATE) {
      assert.equal(values.get('NODE_ENV'), 'production', `${file} NODE_ENV`);
      assert.equal(values.get('NEXT_PUBLIC_ENABLE_DEV_TOOLS'), 'false', `${file} dev tools`);
    }
    assert.ok(
      !values.has('PLAN_ALLOW_CONTRACT_MIGRATION'),
      `${file}: contract opt-in is per deploy, never preset`,
    );
    for (const [name, value] of values)
      assert.ok(
        !/dev-only|change-me|_dev\b/.test(value),
        `${file}: ${name} carries a development value`,
      );
  }
});

const COMPOSE_FILES = [
  'infrastructure/docker-compose.prod.yml',
  'infrastructure/prod/compose.edge.yml',
];

/** Variables interpolated by the production compose file and the edge overlay. */
function composeVariables() {
  const text = COMPOSE_FILES.map((f) =>
    read(f)
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('#'))
      .join('\n'),
  ).join('\n');
  return new Set([...text.matchAll(/\$\{([A-Z][A-Z0-9_]+)(?::?[-?][^}]*)?\}/g)].map((m) => m[1]));
}

test('every variable the compose files interpolate is in the deployment or the application template', () => {
  const used = composeVariables();
  assert.ok(used.has('PLAN_IMAGE_TAG') && used.has('BACKUP_DESTINATION') && used.has('EDGE_PORT'));
  const app = declared(read(APP_TEMPLATE));
  for (const file of TEMPLATES) {
    const names = declared(read(file));
    const missing = [...used].filter((n) => !names.has(n) && !app.has(n));
    assert.deepEqual(missing, [], `${file} + ${APP_TEMPLATE} lack compose variables`);
  }
});

test('staging and production deployment templates have the same variables', () => {
  const [prod, staging] = TEMPLATES.map((f) => [...declared(read(f))].sort());
  assert.deepEqual(staging, prod);
});

// ---------------------------------------------------------------------------------------------------------------------
// Least privilege for secrets.

/** Infrastructure-only secrets, from scripts/deploy/lib.sh (the same list deploy.sh enforces at runtime). */
function infraOnlyKeys() {
  const lib = read('scripts/deploy/lib.sh');
  const m = /INFRA_ONLY_KEYS='([^']+)'/.exec(lib);
  assert.ok(m, 'INFRA_ONLY_KEYS in lib.sh');
  return m[1].split(/\s+/).filter(Boolean);
}

test('application containers get only their own secrets', () => {
  const infra = infraOnlyKeys();
  for (const key of [
    'POSTGRES_SUPERUSER_PASSWORD',
    'PLAN_BACKUP_DB_PASSWORD',
    'KEYCLOAK_ADMIN_PASSWORD',
  ])
    assert.ok(infra.includes(key), `${key} is infrastructure-only`);
  // The application template never holds an infrastructure secret, not even as a commented example.
  const app = declared(read(APP_TEMPLATE));
  assert.deepEqual(
    infra.filter((k) => app.has(k)),
    [],
    `${APP_TEMPLATE} carries infrastructure secrets`,
  );
  // No value is defined in both kinds of file (one source per value, no drift).
  const appAssigned = assigned(read(APP_TEMPLATE));
  for (const file of TEMPLATES) {
    const overlap = [...assigned(read(file)).keys()].filter((k) => appAssigned.has(k));
    assert.deepEqual(overlap, [], `${file} and ${APP_TEMPLATE} both assign`);
  }
  const svc = services();
  const compose = read('infrastructure/docker-compose.prod.yml');
  // The only env_file in the stack is the application file, on the x-app anchor (api, worker, web).
  assert.deepEqual(
    [...compose.matchAll(/env_file:\n\s+- path: \$\{([A-Z_]+)/g)].map((m) => m[1]),
    ['PLAN_APP_ENV_FILE'],
  );
  assert.doesNotMatch(compose, /path: \$\{PLAN_ENV_FILE/);
  const own = {
    api: ['PLAN_APP_PASSWORD', 'VALKEY_PASSWORD'],
    worker: ['PLAN_WORKER_PASSWORD', 'VALKEY_PASSWORD'],
    // web: the shared sign-in rate limit lives in Valkey (4.8a), never a database role.
    web: ['VALKEY_PASSWORD'],
  };
  for (const [name, allowed] of Object.entries(own)) {
    const block = svc.get(name);
    assert.match(block, /<<: \*app/, `${name} uses the application anchor`);
    const leaked = infra.filter((k) => !allowed.includes(k) && block.includes(`\${${k}`));
    assert.deepEqual(leaked, [], `${name} receives infrastructure secrets`);
  }
  assert.match(svc.get('api'), /DATABASE_URL: postgresql:\/\/plan_app:/);
  assert.doesNotMatch(svc.get('api'), /plan_worker|plan_migrator|plan_backup/);
  assert.match(svc.get('worker'), /WORKER_DATABASE_URL: postgresql:\/\/plan_worker:/);
  assert.doesNotMatch(svc.get('worker'), /plan_app:|plan_migrator|plan_backup/);
  assert.doesNotMatch(svc.get('web'), /postgresql:/);
  assert.match(svc.get('web'), /VALKEY_URL: redis:\/\/:\$\{VALKEY_PASSWORD:\?\}@valkey:6379/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Compose file.

/** Top-level services of the compose file with their raw text blocks. */
function services() {
  const text = read('infrastructure/docker-compose.prod.yml');
  const body = text.slice(text.indexOf('\nservices:\n') + 11, text.indexOf('\nnetworks:\n'));
  const out = new Map();
  let current = null;
  for (const line of body.split('\n')) {
    const m = /^ {2}([a-z0-9-]+):\s*$/.exec(line);
    if (m) {
      current = m[1];
      out.set(current, '');
    } else if (current) out.set(current, `${out.get(current)}${line}\n`);
  }
  return out;
}

test('only nginx publishes ports; no test double is part of the production stack', () => {
  const svc = services();
  for (const name of [
    'nginx',
    'api',
    'worker',
    'web',
    'postgres',
    'valkey',
    'keycloak',
    'seaweedfs',
    'clamav',
    'migrate',
    'db-bootstrap',
    'backup',
    'prometheus',
    'grafana',
  ])
    assert.ok(svc.has(name), `service ${name}`);
  const publishing = [...svc].filter(([, block]) => /^\s{4}ports:/m.test(block)).map(([n]) => n);
  assert.deepEqual(publishing, ['nginx']);
  for (const name of svc.keys())
    assert.ok(!/mock|mailpit/.test(name), `test double ${name} in production compose`);
});

test('migrations run as plan_migrator, runtime as plan_app / plan_worker, pgvector image everywhere', () => {
  const svc = services();
  assert.match(svc.get('migrate'), /DATABASE_MIGRATION_URL: postgresql:\/\/plan_migrator:/);
  assert.match(svc.get('api'), /DATABASE_URL: postgresql:\/\/plan_app:/);
  assert.match(svc.get('worker'), /WORKER_DATABASE_URL: postgresql:\/\/plan_worker:/);
  assert.match(svc.get('postgres'), /image: pgvector\/pgvector:pg16@sha256:/);
  assert.match(
    read('infrastructure/prod/postgres/bootstrap.sql'),
    /CREATE EXTENSION IF NOT EXISTS vector;/,
  );
  for (const name of ['api', 'worker', 'web', 'migrate'])
    assert.doesNotMatch(svc.get(name), /plan_migrator.*\n.*plan_app/);
});

test('every service has memory and CPU caps; heaps and Valkey memory follow them', () => {
  const svc = services();
  const bytes = (v) => {
    const m = /^(\d+)([kmg])b?$/i.exec(v);
    return Number(m[1]) * { k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2].toLowerCase()];
  };
  const dflt = (block, key) => {
    const m = new RegExp(`${key}: \\$\\{[A-Z_]+:-([^}]+)\\}|${key}: ([0-9.]+[a-z]*)`).exec(block);
    return m?.[1] ?? m?.[2];
  };
  for (const [name, block] of svc) {
    assert.ok(dflt(block, 'mem_limit'), `${name}: mem_limit`);
    assert.ok(dflt(block, 'cpus'), `${name}: cpus`);
  }
  for (const name of ['api', 'worker', 'web']) {
    const heap = Number(/--max-old-space-size=\$\{[A-Z_]+:-(\d+)\}/.exec(svc.get(name))?.[1]);
    assert.ok(heap > 0, `${name}: Node heap cap`);
    assert.ok(
      heap * 1024 ** 2 < bytes(dflt(svc.get(name), 'mem_limit')) * 0.8,
      `${name}: heap below the cap`,
    );
  }
  const kc = svc.get('keycloak');
  const kcHeap = /-Xmx\$\{KEYCLOAK_HEAP_MAX:-(\d+m)\}/.exec(kc)?.[1];
  assert.ok(
    kcHeap && bytes(kcHeap) < bytes(dflt(kc, 'mem_limit')) * 0.7,
    'Keycloak heap below the cap',
  );
  const valkey = svc.get('valkey');
  assert.match(valkey, /maxmemory-policy noeviction/, 'BullMQ needs noeviction');
  assert.ok(
    bytes(/VALKEY_MAXMEMORY: \$\{VALKEY_MAXMEMORY:-(\d+mb)\}/.exec(valkey)[1].replace('mb', 'm')) <
      bytes(dflt(valkey, 'mem_limit')),
    'Valkey maxmemory below the cap',
  );
  assert.doesNotMatch(valkey, /--requirepass/, 'the Valkey password stays off the command line');
});

test('every image is pinned by digest', () => {
  for (const file of [...COMPOSE_FILES, 'infrastructure/prod/ci/compose.ci.yml']) {
    for (const m of read(file).matchAll(/^\s+image: (\S+)$/gm)) {
      if (m[1].startsWith('${PLAN_IMAGE_REGISTRY')) continue; // the images this repository builds
      assert.match(m[1], /^[^@\s]+:[^@\s]+@sha256:[0-9a-f]{64}$/, `${file}: ${m[1]}`);
    }
  }
  assert.match(
    read('infrastructure/prod/Dockerfile'),
    /^ARG NODE_IMAGE=node:[^@\s]+@sha256:[0-9a-f]{64}$/m,
  );
  for (const m of read('infrastructure/backup/Dockerfile').matchAll(/^FROM (\S+)/gm))
    assert.match(m[1], /@sha256:[0-9a-f]{64}$/, `backup Dockerfile: ${m[1]}`);
});

test('backup service follows the 4.11 contract (profile backup, env, textfile collector)', () => {
  const backup = services().get('backup');
  assert.match(backup, /profiles: \[backup\]/);
  assert.match(backup, /context: \.\/backup/);
  assert.match(backup, /\/opt\/plan-backup\/backup\.sh/);
  for (const env of [
    'BACKUP_DESTINATION',
    'BACKUP_ENCRYPTION_KEY_FILE',
    'BACKUP_RETENTION_DAYS',
    'BACKUP_TEXTFILE_DIR',
  ])
    assert.match(backup, new RegExp(`${env}:`));
  assert.match(backup, /plan_textfile:\/textfile/);
  assert.match(services().get('node-exporter'), /plan_textfile:\/textfile:ro/);
});

test('the backup image runs as a non-root user', () => {
  const df = read('infrastructure/backup/Dockerfile');
  const users = [...df.matchAll(/^USER (\S+)$/gm)].map((m) => m[1]);
  assert.equal(users.at(-1), 'postgres');
  const backup = services().get('backup');
  assert.match(backup, /read_only: true/);
  assert.match(backup, /cap_drop: \[ALL\]/);
  assert.match(backup, /no-new-privileges:true/);
  // The request folder is shared with the release image through one group, not opened to everybody.
  assert.match(df, /addgroup -g 10070 planbackup/);
  assert.match(read('infrastructure/prod/Dockerfile'), /groupadd -g 10070 planbackup/);
  assert.doesNotMatch(read('infrastructure/backup/serve.sh'), /chmod 1?777/);
});

test('production template does not default BACKUP_DESTINATION to a local path without naming how copies leave the host', () => {
  const value = (file, name) =>
    new RegExp(`^${name}=(.*)$`, 'm').exec(read(file))?.[1]?.trim() ?? '';
  if (value(APP_TEMPLATE, 'BACKUP_DESTINATION').startsWith('s3://')) return;
  assert.equal(value('.env.production.example', 'BACKUP_REQUIRE_OFFSITE'), '1');
  // Empty on purpose: the first backup fails until the operator has decided how the copies leave.
  assert.equal(value('.env.production.example', 'BACKUP_OFFSITE_MODE'), '');
  const backup = services().get('backup');
  assert.match(backup, /BACKUP_REQUIRE_OFFSITE: \$\{BACKUP_REQUIRE_OFFSITE:-0\}/);
  assert.match(backup, /BACKUP_OFFSITE_MODE: \$\{BACKUP_OFFSITE_MODE:-\}/);
});

test('seaweedfs is healthy only when the S3 gateway answers, not just the master', () => {
  const sw = services().get('seaweedfs');
  assert.match(sw, /healthcheck:/);
  assert.match(sw, /127\.0\.0\.1:9333\/cluster\/status/);
  assert.match(sw, /127\.0\.0\.1:8333/, 'healthcheck must probe the S3 port');
});

test('the backup waits (bounded) for the object store before using it', () => {
  const backup = read('infrastructure/backup/backup.sh');
  const objects = backup.slice(backup.indexOf('if has objects; then'));
  assert.ok(
    objects.indexOf('wait_s3 aws_src') !== -1 &&
      objects.indexOf('wait_s3 aws_src') < objects.indexOf('aws_src s3'),
    'wait_s3 must run before the first S3 call',
  );
  const lib = read('infrastructure/backup/lib.sh');
  assert.match(lib, /BACKUP_S3_WAIT_SECONDS:-120/);
  assert.match(lib, /still unreachable after/, 'a real outage must still fail after the timeout');
});

test('deploy and rollback both wait for healthy data services (S3 included)', () => {
  assert.match(
    read('scripts/deploy/lib.sh'),
    /ensure_data_services\(\) \{[\s\S]*?postgres valkey seaweedfs/,
  );
  assert.match(read('scripts/deploy/deploy.sh'), /^ensure_data_services recreate \|\| die /m);
  const rollback = read('scripts/deploy/rollback.sh');
  assert.match(
    rollback,
    /^ensure_data_services keep \|\| log "WARNING/m,
    'a data-services failure must not abort the rollback',
  );
  assert.ok(rollback.indexOf('ensure_data_services') < rollback.indexOf('start_apps "$TARGET"'));
});

test(
  'wait_s3 retries connection errors, fails fast on others, and times out on a real outage',
  { skip: spawnSync('bash', ['-c', 'true']).status !== 0 },
  () => {
    const lib = join(root, 'infrastructure/backup/lib.sh');
    const run = (script, env = {}) =>
      spawnSync(
        'bash',
        ['-c', `set -eu; . "$LIB"; export BACKUP_S3_WAIT_INTERVAL=1; sleep() { :; }; ${script}`],
        { encoding: 'utf8', env: { ...process.env, LIB: lib, ...env } },
      );
    const conn = 'Could not connect to the endpoint URL: "http://seaweedfs:8333/plan"';
    // Fails twice with a connection error, then succeeds.
    let r = run(
      `c=$(mktemp); echo 0 >$c; fake() { n=$(($(cat $c)+1)); echo $n >$c; if [ $n -lt 3 ]; then echo '${conn}' >&2; return 255; fi; }; wait_s3 fake objects plan; echo ready n=$(cat $c)`,
    );
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /ready n=3/);
    // 503 and read timeouts are retried too.
    r = run(
      `c=$(mktemp); echo 0 >$c; fake() { n=$(($(cat $c)+1)); echo $n >$c; case $n in 1) echo 'An error occurred (503) when calling the HeadBucket operation (reached max retries: 4): Service Unavailable' >&2; return 254;; 2) echo 'Read timeout on endpoint URL: "http://seaweedfs:8333/plan"' >&2; return 255;; esac; }; wait_s3 fake objects plan; echo ready n=$(cat $c)`,
    );
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /ready n=3/);
    // Never reachable: dies after the bounded (wall-clock) wait, even though sleep is stubbed.
    r = run(
      `t=1000; backup_now_s() { echo $t; }; sleep() { t=$((t+$1)); }; fake() { echo '${conn}' >&2; return 255; }; wait_s3 fake objects plan`,
      { BACKUP_S3_WAIT_SECONDS: '4' },
    );
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /still unreachable after 4s/);
    // A non-connection error (bad credentials) is not retried here.
    r = run(
      `c=$(mktemp); echo 0 >$c; fake() { n=$(($(cat $c)+1)); echo $n >$c; echo 'An error occurred (InvalidAccessKeyId)' >&2; return 254; }; wait_s3 fake objects plan; echo n=$(cat $c)`,
    );
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /n=1/);
    // A missing bucket (404) is not retried either.
    r = run(
      `c=$(mktemp); echo 0 >$c; fake() { n=$(($(cat $c)+1)); echo $n >$c; echo 'An error occurred (404) when calling the HeadBucket operation: Not Found' >&2; return 254; }; wait_s3 fake objects plan; echo n=$(cat $c)`,
    );
    assert.match(r.stdout, /n=1/);
  },
);

test(
  'ensure_data_services: deploy mode recreates drifted containers, rollback mode never does',
  { skip: spawnSync('bash', ['-c', 'true']).status !== 0 },
  () => {
    const lib = join(root, 'scripts/deploy/lib.sh');
    const run = (arg) =>
      spawnSync(
        'bash',
        [
          '-c',
          `set -euo pipefail; . "$LIB"; compose() { echo "compose $*"; }; ensure_data_services ${arg}`,
        ],
        { encoding: 'utf8', env: { ...process.env, LIB: lib } },
      );
    let r = run('recreate');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^compose up -d --wait --wait-timeout \d+ postgres valkey seaweedfs$/m);
    assert.doesNotMatch(r.stdout, /--no-recreate/);
    r = run('keep');
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stdout,
      /^compose up -d --no-recreate --wait --wait-timeout \d+ postgres valkey seaweedfs$/m,
    );
    r = run('');
    assert.notEqual(r.status, 0, 'a missing mode must be refused');
  },
);

test(
  'rollback continues to start_apps when the data services are unhealthy; deploy dies',
  { skip: spawnSync('bash', ['-c', 'true']).status !== 0 },
  () => {
    const bash = (script) =>
      spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env } });
    // Same shape as rollback.sh / deploy.sh, with the failing function in front.
    const rb = read('scripts/deploy/rollback.sh').split('\n');
    const rbLine = rb.find((l) => l.startsWith('ensure_data_services'));
    const dp = read('scripts/deploy/deploy.sh')
      .split('\n')
      .find((l) => l.startsWith('ensure_data_services'));
    const pre =
      'set -euo pipefail; log() { echo "LOG: $*" >&2; }; die() { log "ERROR: $*"; exit 1; }; ensure_data_services() { return 1; };';
    let r = bash(`${pre} ${rbLine}; echo reached-start_apps`);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /reached-start_apps/);
    r = bash(`${pre} ${dp}; echo reached-next-step`);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stdout, /reached-next-step/);
  },
);

test('clamav: the healthcheck pings clamd, and the worker does not wait for it', () => {
  const svc = services();
  assert.match(svc.get('clamav'), /clamdscan --ping/);
  assert.doesNotMatch(svc.get('clamav'), /clamdcheck\.sh/);
  assert.match(svc.get('worker'), /clamav:\s*\n\s*condition: service_started/);
  assert.doesNotMatch(svc.get('worker'), /clamav:\s*\n\s*condition: service_healthy/);
  for (const f of ['scripts/deploy/deploy.sh', 'scripts/deploy/rollback.sh'])
    assert.match(read(f), /^ensure_clamav$/m, `${f} must restart an unhealthy clamav first`);
  const dp = read('scripts/deploy/deploy.sh');
  assert.ok(dp.indexOf('ensure_clamav') < dp.indexOf('compose up -d --wait'));
  const rb = read('scripts/deploy/rollback.sh');
  assert.ok(rb.indexOf('ensure_clamav') < rb.indexOf('start_apps "$TARGET"'));
});

test(
  'ensure_clamav: restarts an unhealthy clamd and waits, bounded, never fatal',
  { skip: spawnSync('bash', ['-c', 'true']).status !== 0 },
  () => {
    const lib = join(root, 'scripts/deploy/lib.sh');
    // states: the health status docker inspect reports on each call, in order (the last one repeats).
    const run = (states, env = {}) =>
      spawnSync(
        'bash',
        [
          '-c',
          `set -euo pipefail; . "$LIB"; c=$(mktemp); echo 0 >$c; S=(${states});
           compose() { echo "compose $*"; [ "$1" = ps ] && echo cid; return 0; }
           docker() { n=$(cat $c); echo $((n+1)) >$c; i=$(( n < \${#S[@]} ? n : \${#S[@]}-1 )); echo "\${S[$i]}"; }
           sleep() { :; }; ensure_clamav; echo done`,
        ],
        { encoding: 'utf8', env: { ...process.env, LIB: lib, ...env } },
      );
    let r = run('healthy');
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /restarting it/);
    r = run('unhealthy starting healthy');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /clamav is unhealthy: restarting it/);
    assert.match(r.stderr, /clamav healthy again/);
    r = run('unhealthy', { PLAN_CLAMAV_WAIT: '15' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /done/);
    assert.match(r.stderr, /WARNING: clamav still unhealthy after 15s/);
  },
);

// ---------------------------------------------------------------------------------------------------------------------
// Keycloak login theme (PLAN design on every sign-in page).

const THEME_DIR = 'infrastructure/keycloak/themes/plan/login';

function themeFiles(dir = THEME_DIR) {
  const out = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...themeFiles(rel));
    else out.push(rel);
  }
  return out;
}

const parseProps = (text) =>
  new Map(
    text
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('#'))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1)]),
  );

test('login theme: wired into both realms and both compose files', () => {
  for (const file of ['realm-plan.json', 'realm-prod.json']) {
    const realm = JSON.parse(read(`infrastructure/keycloak/${file}`));
    assert.equal(realm.loginTheme, 'plan', `${file}: loginTheme`);
    assert.equal(realm.internationalizationEnabled, true, `${file}: i18n`);
    assert.deepEqual(realm.supportedLocales, ['en', 'ar'], `${file}: locales`);
    assert.equal(realm.defaultLocale, 'en');
    // Self-registration is on in the dev/CI realm only; production stays invitation-only until an owner opts in
    // (login-theme.mjs --registration on, which also needs working e-mail for verification).
    assert.equal(realm.registrationAllowed, file === 'realm-plan.json', `${file}: registration`);
    assert.equal(realm.registrationEmailAsUsername, true);
    assert.equal(realm.resetPasswordAllowed, true, `${file}: forgot password`);
  }
  for (const file of [
    'infrastructure/docker-compose.dev.yml',
    'infrastructure/docker-compose.prod.yml',
  ])
    assert.match(
      read(file),
      /- \.\/keycloak\/themes\/plan:\/opt\/keycloak\/themes\/plan:ro/,
      `${file}: theme mount`,
    );
});

test('login-theme.mjs: --registration is strict on|off and refuses "on" without SMTP while e-mail verification is required', async () => {
  const { applyLoginTheme, parseRegistration } = await import('../../keycloak/login-theme.mjs');
  assert.equal(parseRegistration(undefined), undefined);
  assert.equal(parseRegistration('on'), true);
  assert.equal(parseRegistration('off'), false);
  for (const bad of ['true', 'ON', 'yes', ''])
    assert.throws(() => parseRegistration(bad), /on" or "off/);

  const realFetch = globalThis.fetch;
  const run = async (realmState, options) => {
    const state = { ...realmState };
    const puts = [];
    globalThis.fetch = async (_url, init = {}) => {
      if (init.method === 'PUT') {
        const body = JSON.parse(init.body);
        puts.push(body);
        Object.assign(state, body);
        return { ok: true, status: 204 };
      }
      return { ok: true, json: async () => state };
    };
    try {
      const result = await applyLoginTheme({ origin: 'http://kc', token: 't', ...options });
      return { result, puts };
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  const noSmtp = { verifyEmail: true, registrationAllowed: false };

  await assert.rejects(run(noSmtp, { registration: true }), /no SMTP server/);
  const off = await run({ ...noSmtp, registrationAllowed: true }, { registration: false });
  assert.equal(off.result.registrationAllowed, false);
  assert.equal(off.puts[0].loginTheme, 'plan');
  assert.equal(off.puts[0].registrationAllowed, false);
  const on = await run(
    { ...noSmtp, smtpServer: { host: 'smtp.example.test' } },
    { registration: true },
  );
  assert.equal(on.result.registrationAllowed, true);
  assert.equal(on.puts[0].registrationEmailAsUsername, true);
  const forced = await run(noSmtp, { registration: true, allowWithoutSmtp: true });
  assert.equal(forced.result.registrationAllowed, true);
  const untouched = await run({ registrationAllowed: false }, {});
  assert.ok(!('registrationAllowed' in untouched.puts[0]), 'no flag leaves registration as it is');
});

test('login theme: structure, pages and resources', () => {
  const props = parseProps(read(`${THEME_DIR}/theme.properties`));
  assert.equal(props.get('parent'), 'base');
  assert.equal(props.get('locales'), 'en,ar');
  const files = new Set(themeFiles());
  for (const key of ['styles', 'scripts'])
    for (const f of props.get(key).split(' '))
      assert.ok(files.has(`${THEME_DIR}/resources/${f}`), `${key}: ${f} exists`);
  // login, OTP, reset, update password, register, verify e-mail, error, info, expired link
  for (const page of [
    'template',
    'login',
    'login-otp',
    'login-reset-password',
    'login-update-password',
    'register',
    'login-verify-email',
    'error',
    'info',
    'login-page-expired',
  ])
    assert.ok(files.has(`${THEME_DIR}/${page}.ftl`), `${page}.ftl`);
  // The e2e suites and the web app rely on these ids of the Keycloak form.
  const login = read(`${THEME_DIR}/login.ftl`);
  for (const id of ['id="username"', 'id="password"', 'id="kc-login"'])
    assert.ok(login.includes(id), `login.ftl keeps ${id}`);
  assert.match(login, /type="submit"/);
  // Self-hosted fonts: every @font-face file exists and nothing is fetched from a third party.
  const css = read(`${THEME_DIR}/resources/css/plan.css`);
  for (const m of css.matchAll(/url\("\.\.\/fonts\/([^"]+)"\)/g))
    assert.ok(files.has(`${THEME_DIR}/resources/fonts/${m[1]}`), `font ${m[1]}`);
  for (const f of files)
    if (/\.(css|js|ftl)$/.test(f))
      assert.doesNotMatch(read(f), /https?:\/\/(?!www\.w3\.org)/, `${f}: no external URL`);
});

test('login theme: every message key used exists in English and Arabic', () => {
  const en = parseProps(read(`${THEME_DIR}/messages/messages_en.properties`));
  const arText = read(`${THEME_DIR}/messages/messages_ar.properties`);
  const ar = parseProps(arText);
  assert.ok(
    [...arText].every((c) => c.charCodeAt(0) < 128),
    'Arabic file holds \\u escapes only',
  );
  const used = new Set();
  for (const f of themeFiles().filter((x) => x.endsWith('.ftl'))) {
    for (const m of read(f).matchAll(/msg\("(plan\.[A-Za-z0-9.${}?]+)"/g)) {
      const key = m[1];
      // dynamic keys: plan.art.${art}.tag${n?c} -> every art variant
      if (key.includes('${')) {
        for (const art of ['signin', 'signup', 'verify', 'forgot']) {
          const probe = key.replace('${art}', art);
          if (probe.includes('${n?c}')) {
            const counts = { signin: 4, signup: 3, verify: 3, forgot: 3 };
            const pts = { signin: 0, signup: 3, verify: 2, forgot: 2 };
            const isTag = probe.includes('.tag');
            const n = isTag ? counts[art] : pts[art];
            for (let i = 1; i <= n; i++) used.add(probe.replace('${n?c}', String(i)));
          } else used.add(probe);
        }
      } else used.add(key);
    }
  }
  assert.ok(used.size > 40, 'the theme uses its own messages');
  for (const key of used) {
    assert.ok(en.has(key), `English: ${key}`);
    assert.ok(ar.has(key), `Arabic: ${key}`);
  }
  assert.deepEqual([...en.keys()].sort(), [...ar.keys()].sort(), 'same keys in both languages');
});

// ---------------------------------------------------------------------------------------------------------------------
// Keycloak production realm.

test('production realm: no demo users, strict redirect URIs, TLS required, required actions', () => {
  const realm = JSON.parse(read('infrastructure/keycloak/realm-prod.json'));
  assert.equal(realm.users, undefined, 'no users in the production realm');
  assert.equal(realm.sslRequired, 'all');
  // Invitation-only: no self-registration in production (the dev realm has it on; see login-theme.mjs --registration).
  assert.equal(realm.registrationAllowed, false);
  assert.equal(realm.verifyEmail, true);
  assert.ok(realm.bruteForceProtected);
  const web = realm.clients.find((c) => c.clientId === 'plan-web');
  assert.deepEqual(web.redirectUris, ['${APP_URL}/auth/callback']);
  assert.deepEqual(web.webOrigins, ['${APP_URL}']);
  assert.equal(web.attributes['post.logout.redirect.uris'], '${APP_URL}/login');
  assert.equal(web.attributes['pkce.code.challenge.method'], 'S256');
  assert.equal(web.secret, '${OIDC_CLIENT_SECRET}');
  // Native app: public client, PKCE, one exact custom-scheme redirect, tokens for the API audience.
  const mobile = realm.clients.find((c) => c.clientId === 'plan-mobile');
  assert.equal(mobile.publicClient, true);
  assert.equal(mobile.secret, undefined);
  assert.equal(mobile.attributes['pkce.code.challenge.method'], 'S256');
  assert.deepEqual(mobile.redirectUris, ['com.autoaimagix.plan:/oauth2redirect']);
  assert.equal(
    mobile.protocolMappers.find((m) => m.protocolMapper === 'oidc-audience-mapper')?.config[
      'included.client.audience'
    ],
    'plan-api',
  );
  const LOOPBACK_REDIRECTS = ['http://127.0.0.1/*', 'http://localhost/*'];
  for (const c of realm.clients) {
    assert.equal(c.directAccessGrantsEnabled, false, `${c.clientId}: no password grant`);
    for (const uri of c.redirectUris ?? []) {
      // RFC 8252 7.3: the public PKCE client of MCP desktop/CLI apps (Claude Code, Claude Desktop, MCP Inspector)
      // redirects to a loopback listener on a random port. Allowed for plan-mcp only, loopback hosts only.
      if (c.clientId === 'plan-mcp' && LOOPBACK_REDIRECTS.includes(uri)) continue;
      assert.doesNotMatch(uri, /\*|localhost/, `${c.clientId}: ${uri}`);
    }
  }
  const mcp = realm.clients.find((c) => c.clientId === 'plan-mcp');
  assert.equal(mcp.consentRequired, true, 'plan-mcp requires consent');
  assert.equal(
    realm.offlineSessionMaxLifespanEnabled,
    true,
    'without it the client limit is ignored',
  );
  const actions = new Map(realm.requiredActions.map((a) => [a.alias, a]));
  assert.equal(actions.get('VERIFY_EMAIL')?.defaultAction, true);
  for (const alias of ['UPDATE_PASSWORD', 'CONFIGURE_TOTP'])
    assert.equal(actions.get(alias)?.enabled, true);
});

// ---------------------------------------------------------------------------------------------------------------------
// Nginx.

test('nginx: /metrics denied on every https host, https redirect, websocket upgrade, body limits, headers', () => {
  const conf = read('infrastructure/nginx/templates/default.conf.template');
  const servers = conf.split(/\nserver \{/).slice(1);
  const named = servers.filter((s) => /server_name \$\{/.test(s));
  assert.equal(named.length, 3, 'web, auth and files hosts');
  for (const s of named) {
    assert.match(s, /location = \/metrics \{ return 404; \}/, 'metrics denied');
    assert.match(s, /client_max_body_size /, 'body limit');
    assert.match(s, /listen 443 ssl;/);
  }
  assert.match(conf, /return 301 https:\/\/\$host\$request_uri;/);
  const realtime = conf.slice(conf.indexOf('location /realtime/'));
  assert.match(realtime, /proxy_set_header Upgrade \$http_upgrade;/);
  assert.match(realtime, /proxy_set_header Connection \$connection_upgrade;/);
  assert.match(conf, /proxy_set_header x-plan-client-ip \$remote_addr;/);
  const headers = read('infrastructure/nginx/snippets/security-headers.conf');
  assert.match(headers, /add_header Strict-Transport-Security /);
  // Every other security header belongs to the apps (4.8a): never duplicated or overridden at the proxy.
  for (const h of [
    'Content-Security-Policy',
    'X-Content-Type-Options',
    'Referrer-Policy',
    'X-Frame-Options',
    'Permissions-Policy',
  ])
    assert.doesNotMatch(conf + headers, new RegExp(`(add|hide)_header ${h}`), h);
  // Trust headers set on every app location (client copies are always overwritten); one X-Forwarded-For hop.
  const web = named[0];
  for (const loc of [
    'location / {',
    'location /api/ {',
    'location /realtime/ {',
    'location /auth/ {',
    'location /api/v1/webhooks/ {',
    'location ~ "^/\\.well-known/oauth-protected-resource/api/v1/mcp',
  ]) {
    const start = web.indexOf(loc);
    assert.ok(start >= 0, loc);
    const block = web.slice(start, web.indexOf('\n  }', start));
    assert.match(
      block,
      /proxy_set_header x-internal-proxy-secret "\$\{INTERNAL_PROXY_SECRET\}";/,
      loc,
    );
    assert.match(block, /proxy_set_header x-plan-client-ip \$remote_addr;/, loc);
  }
  assert.doesNotMatch(conf, /x-plan-client-ip ""/);
  // RFC 9728 path-suffixed MCP metadata discovery goes to the API's metadata route, not to the web app.
  assert.ok(
    web.includes(
      'set $up_api http://${API_HOST}:4000;\n    rewrite "^/\\.well-known/oauth-protected-resource/api/v1/mcp(/[0-9a-fA-F-]{36})?/?$" /api/v1/mcp/.well-known/oauth-protected-resource$1 break;',
    ),
    'MCP metadata rewrite proxies to the API',
  );
  assert.match(web.slice(web.indexOf('location /auth/ {')), /limit_req zone=plan_signin/);
  assert.match(
    web.slice(web.indexOf('location /api/v1/webhooks/ {')),
    /limit_req zone=plan_webhooks/,
  );
  assert.match(read('infrastructure/nginx/snippets/proxy.conf'), /X-Forwarded-For \$remote_addr;/);
  assert.doesNotMatch(conf, /\$proxy_add_x_forwarded_for/, 'one X-Forwarded-For hop on every host');
  // Edge mode: real client address from exactly one trusted hop; HSTS only on the TLS listener.
  assert.match(conf, /set_real_ip_from \$\{EDGE_TRUSTED_PROXY\};/);
  assert.match(conf, /real_ip_header X-Forwarded-For;/);
  assert.match(conf, /real_ip_recursive off;/);
  assert.match(
    conf,
    /map \$server_port \$plan_hsts \{\n\s+443 "max-age=31536000; includeSubDomains";\n\s+8080 "\$\{EDGE_HSTS\}";\n\s+default "";/,
  );
  assert.match(headers, /add_header Strict-Transport-Security \$plan_hsts always;/);
  for (const s of named) assert.match(s, /listen 8080;/, 'edge listener');
  const edge = read('infrastructure/prod/compose.edge.yml');
  assert.match(
    edge,
    /ports: !override\n\s+- '127\.0\.0\.1:\$\{EDGE_PORT:-\d+\}:8080'\n\s+- '127\.0\.0\.1:/,
  );
  // Keycloak administration: refused on the public identity host, served only on the loopback-bound listener.
  const auth = named[1];
  assert.match(auth, /location \^~ \/admin \{ return 404; \}/);
  assert.match(auth, /location \^~ \/realms\/master \{ return 404; \}/);
  assert.match(conf, /listen 8081 default_server;/);
  assert.match(
    read('infrastructure/docker-compose.prod.yml'),
    /- '127\.0\.0\.1:\$\{KEYCLOAK_ADMIN_PORT:-8081\}:8081'/,
  );
  assert.match(
    conf,
    /location ~ \^\/\(api\/\(\[\^\/\]\+\/\)\?\)\?\(metrics\|ready\)\/\?\$ \{ return 404; \}/,
  );
  const compose = read('infrastructure/docker-compose.prod.yml');
  const filter = /NGINX_ENVSUBST_FILTER: \^\(([^)]+)\)/.exec(compose)[1].split('|');
  const templated = new Set([...conf.matchAll(/\$\{([A-Z0-9_]+)\}/g)].map((m) => m[1]));
  assert.deepEqual(
    [...templated].sort(),
    [...filter].sort(),
    'every template variable is substituted',
  );
  assert.match(compose, /EDGE_HSTS: ''/, 'compose: the edge proxy sends HSTS');
  const image = read('infrastructure/nginx/Dockerfile');
  assert.deepEqual(
    /NGINX_ENVSUBST_FILTER="\^\(([^)]+)\)/.exec(image)[1].split('|').sort(),
    [...templated].sort(),
    'the nginx image substitutes the same variables',
  );
});

test('admin listener 8081 denies non-loopback clients', () => {
  const conf = read('infrastructure/nginx/templates/default.conf.template');
  const admin = conf.split(/\nserver \{/).find((s) => /listen 8081 default_server;/.test(s));
  assert.match(admin, /allow 127\.0\.0\.1;\n\s+allow \$\{ADMIN_TRUSTED_SOURCE\};\n\s+deny all;/);
  // The rule must see the TCP peer: no request header may set the address on this listener.
  assert.match(admin, /real_ip_header proxy_protocol;/);
  assert.doesNotMatch(admin, /listen 8081[^;]*proxy_protocol/);
  assert.match(
    read('infrastructure/nginx/Dockerfile'),
    /ADMIN_TRUSTED_SOURCE=127\.0\.0\.1 /,
    'the image trusts itself only',
  );
});

test('every CI action and scanner image is pinned by SHA/digest', () => {
  const files = [
    ...readdirSync(join(root, '.github/workflows')).map((f) => `.github/workflows/${f}`),
    '.github/actions/setup/action.yml',
  ];
  for (const file of files) {
    const text = read(file);
    for (const [, ref] of text.matchAll(/uses: (\S+)/g)) {
      if (ref.startsWith('./')) continue;
      assert.match(ref, /@[0-9a-f]{40}$/, `${file}: ${ref}`);
    }
    for (const [, image] of text.matchAll(
      /((?:zricethezav\/gitleaks|aquasec\/trivy|prom\/\w+):[^\s"]+)/g,
    ))
      assert.match(image, /@sha256:[0-9a-f]{64}$/, `${file}: ${image}`);
    assert.doesNotMatch(text, /\bnpx -y\b/, `${file}: tools come from a lockfile`);
  }
  const gitlab = read('.gitlab-ci.yml');
  for (const [, image] of gitlab.matchAll(/^ {2}\w+_IMAGE: (\S+)$/gm))
    assert.match(image, /@sha256:[0-9a-f]{64}$/, image);
  // Images are only used through those variables.
  for (const [, image] of gitlab.matchAll(/^\s+(?:image|name): (\S+)$/gm))
    assert.match(image, /^\$\w+_IMAGE$/, image);
});

test('gitlab pipeline: smoke on main needs the verify jobs', () => {
  const gitlab = read('.gitlab-ci.yml');
  const jobs = new Map(
    gitlab
      .split(/\n(?=[a-z][\w-]*:\n)/)
      .slice(1)
      .map((block) => [block.slice(0, block.indexOf(':')), block]),
  );
  const verify = [...jobs].filter(([, b]) => /stage: verify/.test(b)).map(([name]) => name);
  assert.deepEqual(verify.sort(), ['github-gate', 'migrations-and-packaging', 'secrets']);
  const needs = /needs: \[([^\]]+)\]/.exec(jobs.get('smoke'))[1].split(', ');
  assert.deepEqual(needs.sort(), verify);
  assert.match(jobs.get('smoke'), /\$CI_COMMIT_BRANCH == "main"/);
  assert.match(jobs.get('github-gate'), /verify-github-gate\.mjs "\$CI_COMMIT_SHA"/);
  for (const [name, block] of jobs) assert.doesNotMatch(block, /allow_failure/, name);
});

// ---------------------------------------------------------------------------------------------------------------------
// Separate services (docs/deployment.md "Separate services on Dokploy").

test('separate services: the proxy and identity images use the digests of the compose file', () => {
  const svc = services();
  for (const name of ['nginx', 'keycloak']) {
    const from = /^FROM (\S+)/m.exec(read(`infrastructure/${name}/Dockerfile`))[1];
    assert.ok(svc.get(name).includes(`image: ${from}\n`), `${name}: ${from}`);
  }
});

test('start.mjs: waits until the migration is applied, through errors, and logs each state once', async () => {
  const { waitForSchema } = await import('../start/start.mjs');
  const answers = [new Error('ECONNREFUSED'), new Error('ECONNREFUSED'), false, false, true];
  const logs = [];
  let calls = 0;
  await waitForSchema({
    head: '20260101_a',
    isApplied: async () => {
      const a = answers[calls++];
      if (a instanceof Error) throw a;
      return a;
    },
    log: (m) => logs.push(m),
    sleep: async () => {},
  });
  assert.equal(calls, 5);
  assert.equal(logs.length, 2);
  assert.match(logs[1], /waiting for migration 20260101_a/);
});

test('release.mjs: a backup must answer ok; failed and silent ones stop the release', async () => {
  const { requestBackup } = await import('../migrate/release.mjs');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const ask = async (answer) => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-release-'));
    let t = 0;
    try {
      await requestBackup(dir, {
        timeoutMs: 10,
        now: () => t++,
        sleep: async () => {
          const id = readdirSync(dir)
            .find((f) => f.startsWith('request-'))
            ?.slice(8);
          if (id && answer) writeFileSync(join(dir, `result-${id}`), `${answer}\n`);
        },
      });
      return readdirSync(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  await ask('ok');
  await assert.rejects(ask('failed'), /backup failed; nothing was changed/);
  await assert.rejects(ask(null), /no answer from the backup service/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Dockerfile.

test('Dockerfile: pinned base, non-root runtime, healthchecks, no dev tools in the web build', () => {
  const df = read('infrastructure/prod/Dockerfile');
  assert.match(df, /ARG NODE_IMAGE=node:\d+\.\d+\.\d+-bookworm-slim/);
  for (const target of ['api', 'worker', 'web', 'migrate']) {
    const stage = df.slice(df.indexOf(`AS ${target}\n`));
    const block = stage.slice(
      0,
      stage.indexOf('\nFROM ') === -1 ? undefined : stage.indexOf('\nFROM '),
    );
    assert.match(block, /^USER node$/m, `${target} runs as node`);
    if (target !== 'migrate') assert.match(block, /^HEALTHCHECK /m, `${target} healthcheck`);
  }
  assert.match(df, /env -u NEXT_PUBLIC_ENABLE_DEV_TOOLS NEXT_OUTPUT=standalone/);
  assert.match(df, /deploy --prod \/out\/api/);
  assert.match(df, /deploy --prod \/out\/worker/);
  assert.ok(statSync(join(root, 'infrastructure/prod/Dockerfile.dockerignore')).isFile());
});

// ---------------------------------------------------------------------------------------------------------------------
// Migration safety (expand/contract).

const { classifyMigration } = await import('../migrate/migration-safety.mjs');

test('migration safety: contract statements are flagged unless marked', () => {
  const flagged = [
    'ALTER TABLE "posts" DROP COLUMN "title";',
    'DROP TABLE "legacy";',
    'ALTER TABLE "posts" RENAME COLUMN "a" TO "b";',
    'ALTER TABLE "posts" ALTER COLUMN "a" SET DATA TYPE TEXT;',
    'ALTER TABLE "posts" ALTER COLUMN "a" SET NOT NULL;',
  ];
  for (const sql of flagged) {
    const r = classifyMigration(sql);
    assert.ok(r.breaking && r.reasons.length === 1, sql);
    assert.equal(
      classifyMigration(`-- plan:expand-safe column unused since 1.4\n${sql}`).breaking,
      false,
      sql,
    );
    assert.equal(classifyMigration(`-- plan:contract drop after 1.4\n${sql}`).contract, true, sql);
  }
  for (const sql of [
    'CREATE TABLE "t" ("a" TEXT);\nALTER TABLE "t" ALTER COLUMN "a" SET NOT NULL;',
    'ALTER TABLE "posts" ADD COLUMN "b" TEXT;',
    'DROP INDEX "x"; CREATE INDEX "x" ON "posts" ("a");',
    'DROP POLICY IF EXISTS p ON "posts"; CREATE POLICY p ON "posts" USING (true);',
    '-- DROP TABLE "commented";\nSELECT 1;',
  ])
    assert.equal(classifyMigration(sql).breaking, false, sql);
  assert.equal(classifyMigration('-- plan:contract\nSELECT 1;').breaking, true, 'explicit marker');
});

test('migration safety: every shipped migration is expand-only or explicitly marked', () => {
  const dir = join(root, 'packages/database/prisma/migrations');
  const offenders = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => [
      d.name,
      classifyMigration(readFileSync(join(dir, d.name, 'migration.sql'), 'utf8')),
    ])
    .filter(([, r]) => r.reasons.length && !r.contract && !r.expandSafe)
    .map(([name, r]) => `${name}: ${r.reasons.join('; ')}`);
  assert.deepEqual(
    offenders,
    [],
    'backward-incompatible statements need "-- plan:contract <why>" (refused at deploy unless the operator opts in) ' +
      'or "-- plan:expand-safe <reason>" (docs/deployment.md "Migration safety")',
  );
});
