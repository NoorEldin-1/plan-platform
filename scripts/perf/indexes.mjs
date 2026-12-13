// Names of the indexes the performance migration creates (read from the migration itself, so the --baseline run and
// the migration test can never disagree with it).
import { readFileSync } from 'node:fs';

export const PERF_MIGRATION = new URL(
  '../../packages/database/prisma/migrations/20261214000900_performance_indexes/migration.sql',
  import.meta.url,
);

export function perfIndexNames(sql = readFileSync(PERF_MIGRATION, 'utf8')) {
  const code = sql
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('--'))
    .join('\n');
  return [
    ...code.matchAll(
      /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF NOT EXISTS\s+)?"([^"]+)"/gi,
    ),
  ].map((m) => m[1]);
}
