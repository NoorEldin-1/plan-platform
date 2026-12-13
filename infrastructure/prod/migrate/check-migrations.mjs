// Pre-migration compatibility check, run by the `migrate` image before `prisma migrate deploy` (task 4.10).
//
// Refuses to continue (exit 1) when:
//   - the database records a migration this image does not ship (the database is AHEAD of the image: deploying an
//     older image over a newer schema needs the documented recovery path, never an automatic migrate), or
//   - a migration is recorded as started but neither finished nor rolled back (a failed migration needs an operator).
// Prints the pending migrations otherwise. A fresh database (no _prisma_migrations table) is fine.
// Connects as DATABASE_MIGRATION_URL (plan_migrator); reads only Prisma's bookkeeping table.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const url = process.env.DATABASE_MIGRATION_URL;
if (!url) {
  console.error('[check-migrations] DATABASE_MIGRATION_URL is required');
  process.exit(1);
}

const shipped = readdirSync(join(here, 'prisma', 'migrations'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const exists = await client.query(
    `SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS ok`,
  );
  if (!exists.rows[0].ok) {
    console.log(`[check-migrations] fresh database: ${shipped.length} migration(s) to apply`);
    process.exit(0);
  }
  const { rows } = await client.query(
    'SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name',
  );
  const known = new Set(shipped);
  const unknown = rows.filter((r) => !known.has(r.migration_name) && !r.rolled_back_at);
  const failed = rows.filter((r) => !r.finished_at && !r.rolled_back_at);
  if (unknown.length) {
    console.error(
      `[check-migrations] the database has migrations this image does not ship (database newer than image): ${unknown
        .map((r) => r.migration_name)
        .join(', ')}. Deploy a compatible image or follow the schema recovery runbook.`,
    );
    process.exit(1);
  }
  if (failed.length) {
    console.error(
      `[check-migrations] unfinished migration(s): ${failed.map((r) => r.migration_name).join(', ')}. Resolve before deploying.`,
    );
    process.exit(1);
  }
  const applied = new Set(rows.filter((r) => r.finished_at).map((r) => r.migration_name));
  const pending = shipped.filter((m) => !applied.has(m));
  console.log(
    `[check-migrations] ${applied.size} applied, ${pending.length} pending${pending.length ? `: ${pending.join(', ')}` : ''}`,
  );
} finally {
  await client.end();
}
