// Entrypoint of the api and worker images. Starts dist/main.js; with SCHEMA_WAIT=true (separate services, where nothing
// else orders a rollout) it first waits until the newest migration this image was built with is applied. The container
// stays unhealthy meanwhile, so the previous one keeps serving. The database is asked directly: no other service has
// to be up for a restart.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FINISHED =
  'SELECT 1 FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL';

/** Resolves once `isApplied()` is true. Errors (database restarting, table not readable yet) are retried. */
export async function waitForSchema({ head, isApplied, log, sleep }) {
  let last = '';
  for (;;) {
    let state;
    try {
      if (await isApplied(head)) return;
      state = `waiting for migration ${head}`;
    } catch (err) {
      state = `waiting for the database: ${err.code ?? err.message}`;
    }
    if (state !== last) log(state);
    last = state;
    await sleep(2000);
  }
}

/** The driver belongs to @plan/database, not to the app itself: it is resolved from there. */
export const loadPg = () => createRequire(import.meta.resolve('@plan/database'))('pg');

async function isAppliedIn(url, head) {
  const pg = loadPg();
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  client.on('error', () => {});
  try {
    await client.connect();
    return (await client.query(FINISHED, [head])).rowCount > 0;
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  const here = process.cwd();
  const read = (name) => readFileSync(join(here, name), 'utf8').trim();
  if (!process.env.PLAN_VERSION || process.env.PLAN_VERSION === 'dev')
    process.env.PLAN_VERSION = read('release-version');
  if (process.env.SCHEMA_WAIT === 'true') {
    const url = process.env.DATABASE_URL ?? process.env.WORKER_DATABASE_URL;
    if (!url) throw new Error('SCHEMA_WAIT needs DATABASE_URL or WORKER_DATABASE_URL');
    // PID 1 has no default signal action: without these a stop during the wait would hang until the kill.
    const stop = () => process.exit(0);
    process.once('SIGTERM', stop).once('SIGINT', stop);
    await waitForSchema({
      head: read('schema-head'),
      isApplied: (head) => isAppliedIn(url, head),
      log: (m) => console.log(`[start] ${m}`),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    });
    process.off('SIGTERM', stop).off('SIGINT', stop);
  }
  await import(pathToFileURL(join(here, 'dist/main.js')).href);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((err) => {
    console.error(`[start] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
