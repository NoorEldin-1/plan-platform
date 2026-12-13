#!/usr/bin/env node
// Upgrade drill (CI job `recovery`): a database backed up by an OLDER release restores and migrates to head.
//
//   1. Check out the release tag (UPGRADE_FROM_REF, default v0.2.0; when that tag does not exist yet, the newest
//      v0.* tag, logged loudly) into a temporary git worktree; install it; migrate and seed a fresh PostgreSQL
//      with THAT release's migrations and seed.
//   2. backup.sh (db component) in the backup image; remove the database container and volume.
//   3. restore.sh into a fresh PostgreSQL; then run THIS checkout's migrations to head (prisma migrate deploy).
//   4. prisma migrate status is clean, and no row of the old release was lost (every old table keeps its count).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { asRunner, backupImage, check, composeOf, log, psql, root, run } from './lib.mjs';

const stack = composeOf('plan-upgrade', ['infrastructure/docker-compose.dev.yml']);
const PG = stack.container('postgres');
const WORK = mkdtempSync(join(process.env.RUNNER_TEMP ?? '/tmp', 'plan-upgrade-'));
const OLD = join(WORK, 'old');
const dbEnv = {
  ...process.env,
  DATABASE_URL: 'postgresql://plan_app:plan_app_dev@localhost:5432/plan',
  DATABASE_MIGRATION_URL: 'postgresql://plan_migrator:plan_migrator_dev@localhost:5432/plan',
  WORKER_DATABASE_URL: 'postgresql://plan_worker:plan_worker_dev@localhost:5432/plan',
  PLAN_SKIP_DOTENV: '1',
};
const backupEnv = {
  BACKUP_DESTINATION: '/work/backups',
  BACKUP_ENCRYPTION_KEY_FILE: '/work/keys/age.key',
  BACKUP_RETENTION_DAYS: '7',
  BACKUP_TEXTFILE_DIR: '/work/textfile',
  BACKUP_COMPONENTS: 'db',
  BACKUP_DATABASE_URL: 'postgresql://postgres:postgres_dev@localhost:5432/plan',
};

function resolveRef() {
  if (process.env.UPGRADE_FROM_REF) return process.env.UPGRADE_FROM_REF;
  const tags = run('git', ['tag', '--list', 'v0.*', '--sort=-v:refname'], { quiet: true })
    .split('\n')
    .filter(Boolean);
  if (tags.includes('v0.2.0')) return 'v0.2.0';
  if (!tags.length)
    throw new Error('no v0.* release tag to upgrade from (fetch tags: fetch-depth 0)');
  console.warn(
    `::warning title=Upgrade drill::tag v0.2.0 does not exist yet; upgrading from ${tags[0]} instead`,
  );
  return tags[0];
}

const counts = (sql = '') =>
  Object.fromEntries(
    psql(
      PG,
      `SELECT tablename || E'\\t' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', tablename), false, true, '')))[1]::text
       FROM pg_tables WHERE schemaname = 'public' ${sql} ORDER BY 1;`,
    )
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split('\t'))
      .map(([t, n]) => [t, Number(n)]),
  );

async function main() {
  const ref = resolveRef();
  log(`upgrade drill from ${ref}`);
  for (const d of ['backups', 'keys', 'textfile']) mkdirSync(join(WORK, d), { recursive: true });
  run('docker', [
    'run',
    '--rm',
    ...asRunner,
    '-v',
    `${WORK}:/work`,
    process.env.RECOVERY_BACKUP_IMAGE ?? 'plan-backup:ci',
    'sh',
    '-c',
    'umask 077 && age-keygen -o /work/keys/age.key',
  ]);

  // 1. the old release, on a fresh database
  run('git', ['worktree', 'add', '--detach', OLD, ref]);
  run('pnpm', ['install', '--frozen-lockfile', '--filter', '@plan/database...'], {
    cwd: OLD,
    env: { ...dbEnv, HUSKY: '0' },
  });
  // Build the database package and everything it depends on, exactly as that release's own scripts expect (its
  // migrate script may run compiled helpers from dist/, e.g. the permission catalog sync since v0.2.0).
  run('pnpm', ['--filter', '@plan/database...', '--if-present', 'run', 'build'], {
    cwd: OLD,
    env: dbEnv,
  });
  stack.run(['up', '-d', '--wait', 'postgres']);
  run('pnpm', ['--filter', '@plan/database', 'migrate'], { cwd: OLD, env: dbEnv });
  run('pnpm', ['--filter', '@plan/database', 'seed'], { cwd: OLD, env: dbEnv });
  const old = counts();
  check(old.organizations > 0 && old.users > 0 && old.memberships > 0, `${ref} seeded`);
  const oldHead = psql(PG, `SELECT max(migration_name) FROM _prisma_migrations;`);

  // 2. backup with the current scripts, then lose the database
  const name = backupImage('backup.sh', [], backupEnv, WORK).split('\n').pop();
  stack.run(['rm', '--stop', '--force', 'postgres']);
  run('docker', ['volume', 'rm', stack.volume('plan_pgdata')]);
  stack.run(['up', '-d', '--wait', 'postgres']);

  // 3. restore, then migrate to head with this checkout
  backupImage('restore.sh', ['--set', name], backupEnv, WORK);
  check(
    psql(PG, `SELECT max(migration_name) FROM _prisma_migrations;`) === oldHead,
    `restored at ${oldHead}`,
  );
  run('pnpm', ['db:migrate'], { env: dbEnv });
  run('pnpm', ['--filter', '@plan/database', 'exec', 'prisma', 'migrate', 'status'], {
    env: dbEnv,
  });
  const head = psql(PG, `SELECT max(migration_name) FROM _prisma_migrations;`);
  // Right after a release the previous tag can already be at head (no migration since): then the upgrade is a
  // no-op, still proven by the restore + `migrate status` above. Never may the head go backwards.
  check(head >= oldHead, `migrated from ${oldHead} to ${head}`);
  if (head === oldHead) log(`no migration since ${ref}: the upgrade step was a no-op`);

  // 4. nothing of the old release was lost
  const now = counts();
  for (const [table, n] of Object.entries(old)) {
    if (table === '_prisma_migrations') continue;
    check(table in now, `table ${table} still exists`);
    check(now[table] >= n, `${table}: ${now[table]} rows after upgrade, ${n} before`);
  }
}

let code = 1;
try {
  await main();
  log('UPGRADE DRILL PASSED');
  code = 0;
} catch (err) {
  console.error(`\n[recovery] UPGRADE DRILL FAILED: ${err instanceof Error ? err.stack : err}`);
} finally {
  try {
    stack.run(['down', '-v', '--remove-orphans']);
  } catch (err) {
    console.error(`[recovery] teardown failed: ${err.message}`);
  }
  try {
    run('git', ['worktree', 'remove', '--force', OLD], { cwd: root });
  } catch {
    rmSync(OLD, { recursive: true, force: true });
  }
}
process.exit(code);
