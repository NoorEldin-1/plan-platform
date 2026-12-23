// The `release` service: the same migrate image, long running. It does what deploy.sh does around a migration, for a
// platform that builds and starts each service on its own:
//   1. check-migrations.mjs (database ahead of the image, failed migration, contract migration without opt-in: stop)
//   2. pending migrations on an existing database: ask the backup service for a backup and wait for it
//   3. prisma migrate deploy, permission catalog sync
//   4. let the runtime roles read which migrations are applied (start.mjs of the api and worker waits for them)
// and then answers /health. A failure exits 1: the service never becomes healthy, and new api and worker containers
// keep waiting while the previous ones serve.
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const log = (m) => console.log(`[release] ${m}`);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Leaves `request-<id>` in the shared folder and waits for `result-<id>` (infrastructure/backup/serve.sh). */
export async function requestBackup(dir, { timeoutMs, sleep = pause, now = Date.now }) {
  const id = randomUUID();
  const result = join(dir, `result-${id}`);
  const deadline = now() + timeoutMs;
  let asked = false;
  while (now() < deadline) {
    if (!asked) {
      try {
        writeFileSync(join(dir, `request-${id}`), '');
        asked = true;
      } catch {
        // The backup service prepares the folder when it starts; it may still be starting.
      }
    } else if (existsSync(result)) {
      const text = readFileSync(result, 'utf8').trim();
      if (text === 'ok') return;
      if (text) throw new Error('the pre-deploy backup failed; nothing was changed');
    }
    await sleep(1000);
  }
  rmSync(join(dir, `request-${id}`), { force: true });
  throw new Error('no answer from the backup service; nothing was changed');
}

function run(command, args) {
  const { status } = spawnSync(command, args, { cwd: here, stdio: 'inherit' });
  if (status !== 0) throw new Error(`${args.at(-1)} failed`);
}

async function main() {
  const { default: pg } = await import('pg');
  const url = process.env.DATABASE_MIGRATION_URL;
  const backupDir = process.env.BACKUP_REQUEST_DIR;
  if (!url || !backupDir)
    throw new Error('DATABASE_MIGRATION_URL and BACKUP_REQUEST_DIR are required');
  run(process.execPath, ['check-migrations.mjs']);

  const query = async (text) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      return (await client.query(text)).rows;
    } finally {
      await client.end();
    }
  };
  const [{ exists }] = await query(
    `SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS exists`,
  );
  if (exists) {
    const rows = await query(
      'SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    );
    const applied = new Set(rows.map((r) => r.name));
    const pending = readdirSync(join(here, 'prisma', 'migrations'), { withFileTypes: true }).filter(
      (d) => d.isDirectory() && !applied.has(d.name),
    );
    if (pending.length) {
      log(`${pending.length} pending migration(s): backup first`);
      await requestBackup(backupDir, { timeoutMs: 30 * 60_000 });
      log('backup done');
    }
  }
  run('node_modules/.bin/prisma', ['migrate', 'deploy']);
  run(process.execPath, ['dist/sync-permissions-cli.js']);
  await query('GRANT SELECT ON _prisma_migrations TO plan_app, plan_worker');

  const server = createServer((req, res) => {
    res.writeHead(req.url === '/health' ? 200 : 404).end();
  }).listen(Number(process.env.RELEASE_PORT ?? 4200));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
  log('schema ready');
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((err) => {
    console.error(`[release] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
