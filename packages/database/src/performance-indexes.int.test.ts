import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { inTx, makePool } from './testing/harness.js';
import './testing/provided.js';

// Task 4.9: the performance migration adds indexes and nothing else. Every index it declares exists on the table it
// names, the tables keep FORCE row-level security with their policies, and the planner can serve the query shape the
// index was made for (as plan_app, inside a tenant context, so RLS takes part in the plan).

const urls = inject('pgUrls');
const sql = readFileSync(
  join(
    import.meta.dirname,
    '../prisma/migrations/20261214000900_performance_indexes/migration.sql',
  ),
  'utf8',
);
const code = sql
  .split('\n')
  .filter((l) => !l.trimStart().startsWith('--'))
  .join('\n');
const declared = [...code.matchAll(/CREATE\s+INDEX\s+"([^"]+)"\s+ON\s+"([^"]+)"/gi)].map((m) => ({
  name: m[1]!,
  table: m[2]!,
}));
const tables = [...new Set(declared.map((d) => d.table))];

let su: pg.Pool;
let app: pg.Pool;

beforeAll(() => {
  su = makePool(urls.superuser, 2);
  app = makePool(urls.app, 2);
});
afterAll(async () => {
  await Promise.all([su.end(), app.end()]);
});

describe('migration 20261214000900_performance_indexes', () => {
  it('only creates indexes (no table, policy, grant or RLS change)', () => {
    expect(declared.length).toBeGreaterThan(0);
    const statements = code
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of statements) expect(s).toMatch(/^CREATE\s+INDEX\s+"/i);
  });

  it('every declared index exists on its table and is valid', async () => {
    for (const { name, table } of declared) {
      const { rows } = await su.query<{ table: string; valid: boolean }>(
        `SELECT t.relname AS table, x.indisvalid AS valid
           FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid
          WHERE i.relname = $1 AND i.relnamespace = 'public'::regnamespace`,
        [name],
      );
      expect(rows, name).toEqual([{ table, valid: true }]);
    }
  });

  it('leaves row-level security of the indexed tables in force', async () => {
    for (const table of tables) {
      const { rows } = await su.query<{ rls: boolean; force: boolean; policies: number }>(
        `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname)
                  AS policies
           FROM pg_class c WHERE c.relname = $1 AND c.relnamespace = 'public'::regnamespace`,
        [table],
      );
      expect(rows[0], table).toMatchObject({ rls: true, force: true });
      expect(rows[0]!.policies, table).toBeGreaterThan(0);
    }
  });

  it('has exactly the reviewed definitions (columns, order, expression, partial predicate)', async () => {
    const { rows } = await su.query<{ name: string; def: string }>(
      `SELECT indexname AS name, indexdef AS def FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = ANY($1::text[]) ORDER BY indexname`,
      [declared.map((d) => d.name)],
    );
    const defs = Object.fromEntries(rows.map((r) => [r.name, r.def.replace(/\s+/g, ' ')]));
    expect(defs.publishing_jobs_org_updated_idx).toContain(
      'USING btree (organization_id, updated_at DESC, id)',
    );
    expect(defs.tasks_subtask_counts_idx).toContain(
      'USING btree (organization_id, parent_id, status) WHERE ((parent_id IS NOT NULL) AND (deleted_at IS NULL))',
    );
    expect(defs.task_assignees_task_idx).toContain('USING btree (task_id)');
    expect(defs.audit_logs_project_feed_idx).toContain(
      "USING btree (organization_id, ((summary #> '{projectId}'::text[])), created_at DESC, id DESC)",
    );
  });

  it('serves the publishing queue order (GET /publishing/jobs) from its index under RLS', async () => {
    const plan = await inTx(app, { orgId: randomUUID(), userId: randomUUID() }, async (c) => {
      // Empty table: forbid the alternatives so the test proves the index CAN serve the order (not cost choices).
      await c.query('SET LOCAL enable_seqscan = off');
      await c.query('SET LOCAL enable_sort = off');
      const { rows } = await c.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN (COSTS OFF) SELECT * FROM publishing_jobs
          WHERE organization_id = $1 ORDER BY updated_at DESC, id ASC LIMIT 50`,
        [randomUUID()],
      );
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    });
    expect(plan).toContain('publishing_jobs_org_updated_idx');
    expect(plan).not.toMatch(/\bSort\b/);
  });
});
