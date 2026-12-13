// Static checks of the production packaging (task 4.10). Run: node --test infrastructure/prod/tests/
// (the CI `prod-like` job runs them before building anything).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8').replace(/\r\n/g, '\n');
const TEMPLATES = ['.env.production.example', '.env.staging.example'];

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
]);

const declared = (template) =>
  new Set([...template.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
const assigned = (template) => {
  const out = new Map();
  for (const m of template.matchAll(/^([A-Z][A-Z0-9_]+)=(.*)$/gm)) out.set(m[1], m[2]);
  return out;
};

test('every variable read by the applications appears in both deployment templates', () => {
  const vars = variablesReadByApps();
  assert.ok(
    vars.size > 60,
    `expected the scan to find the application variables (found ${vars.size})`,
  );
  for (const file of TEMPLATES) {
    const names = declared(read(file));
    const missing = [...vars]
      .filter(([name]) => !NOT_DEPLOYMENT_CONFIG.has(name) && !names.has(name))
      .map(([name, where]) => `${name} (read in ${where})`);
    assert.deepEqual(missing, [], `${file} is missing variables`);
  }
});

test('the templates never enable a test double or a dev surface', () => {
  for (const file of TEMPLATES) {
    const values = assigned(read(file));
    for (const mock of [
      'AI_MOCK_URL',
      'AI_MOCK_INPROCESS',
      'AI_MOCK_ALLOW_PRODUCTION',
      'SOCIAL_MOCK_PROVIDER_URL',
      'AUTOMATION_OUTBOUND_ALLOW_PRIVATE',
      'AUTOMATION_OUTBOUND_ALLOW_PRIVATE_IN_PRODUCTION',
    ])
      assert.ok(!values.has(mock), `${file} sets ${mock}`);
    assert.equal(values.get('NODE_ENV'), 'production', `${file} NODE_ENV`);
    assert.equal(values.get('NEXT_PUBLIC_ENABLE_DEV_TOOLS'), 'false', `${file} dev tools`);
    assert.equal(values.get('PLAN_SKIP_PREDEPLOY_BACKUP'), 'false', `${file} pre-deploy backup`);
    for (const [name, value] of values)
      assert.ok(
        !/dev-only|change-me|_dev\b/.test(value),
        `${file}: ${name} carries a development value`,
      );
  }
});

test('every variable docker-compose.prod.yml interpolates is in both templates', () => {
  const compose = read('infrastructure/docker-compose.prod.yml')
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('#'))
    .join('\n');
  const used = new Set(
    [...compose.matchAll(/\$\{([A-Z][A-Z0-9_]+)(?::?[-?][^}]*)?\}/g)].map((m) => m[1]),
  );
  assert.ok(used.has('PLAN_IMAGE_TAG') && used.has('BACKUP_DESTINATION'));
  for (const file of TEMPLATES) {
    const names = declared(read(file));
    const missing = [...used].filter((n) => !names.has(n));
    assert.deepEqual(missing, [], `${file} lacks compose variables`);
  }
});

test('staging and production templates have the same variables', () => {
  const [prod, staging] = TEMPLATES.map((f) => [...declared(read(f))].sort());
  assert.deepEqual(staging, prod);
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
  const compose = read('infrastructure/docker-compose.prod.yml');
  assert.match(compose, /DATABASE_URL: postgresql:\/\/plan_app:/);
  assert.match(compose, /WORKER_DATABASE_URL: postgresql:\/\/plan_worker:/);
  assert.match(svc.get('postgres'), /image: pgvector\/pgvector:pg16/);
  assert.match(
    read('infrastructure/prod/postgres/bootstrap.sql'),
    /CREATE EXTENSION IF NOT EXISTS vector;/,
  );
  for (const name of ['api', 'worker', 'web', 'migrate'])
    assert.doesNotMatch(svc.get(name), /plan_migrator.*\n.*plan_app/);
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

// ---------------------------------------------------------------------------------------------------------------------
// Keycloak production realm.

test('production realm: no demo users, strict redirect URIs, TLS required, required actions', () => {
  const realm = JSON.parse(read('infrastructure/keycloak/realm-prod.json'));
  assert.equal(realm.users, undefined, 'no users in the production realm');
  assert.equal(realm.sslRequired, 'all');
  assert.equal(realm.registrationAllowed, false);
  assert.equal(realm.verifyEmail, true);
  assert.ok(realm.bruteForceProtected);
  const web = realm.clients.find((c) => c.clientId === 'plan-web');
  assert.deepEqual(web.redirectUris, ['${APP_URL}/auth/callback']);
  assert.deepEqual(web.webOrigins, ['${APP_URL}']);
  assert.equal(web.attributes['post.logout.redirect.uris'], '${APP_URL}/login');
  assert.equal(web.attributes['pkce.code.challenge.method'], 'S256');
  assert.equal(web.secret, '${OIDC_CLIENT_SECRET}');
  for (const c of realm.clients) {
    assert.equal(c.directAccessGrantsEnabled, false, `${c.clientId}: no password grant`);
    for (const uri of c.redirectUris ?? [])
      assert.doesNotMatch(uri, /\*|localhost/, `${c.clientId}: ${uri}`);
  }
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
  assert.match(web.slice(web.indexOf('location /auth/ {')), /limit_req zone=plan_signin/);
  assert.match(
    web.slice(web.indexOf('location /api/v1/webhooks/ {')),
    /limit_req zone=plan_webhooks/,
  );
  assert.match(read('infrastructure/nginx/snippets/proxy.conf'), /X-Forwarded-For \$remote_addr;/);
  const compose = read('infrastructure/docker-compose.prod.yml');
  const filter = /NGINX_ENVSUBST_FILTER: \^\(([^)]+)\)/.exec(compose)[1].split('|');
  const templated = new Set([...conf.matchAll(/\$\{([A-Z_]+)\}/g)].map((m) => m[1]));
  assert.deepEqual(
    [...templated].sort(),
    [...filter].sort(),
    'every template variable is substituted',
  );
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
