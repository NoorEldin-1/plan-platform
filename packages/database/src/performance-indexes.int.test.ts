import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createOrgFixture,
  createPermission,
  inTx,
  isError,
  makePool,
  probe,
} from './testing/harness.js';
import './testing/provided.js';

// Task 4.9: the performance migration adds indexes and one generated column (audit_logs.project_ref). Every index it declares exists on the table it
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
const declared = [
  ...code.matchAll(/CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?"([^"]+)"\s+ON\s+"([^"]+)"/gi),
].map((m) => ({
  name: m[1]!,
  table: m[2]!,
}));
const tables = [...new Set(declared.map((d) => d.table))];

let su: pg.Pool;
let app: pg.Pool;
let mig: pg.Pool;

beforeAll(() => {
  su = makePool(urls.superuser, 2);
  app = makePool(urls.app, 2);
  mig = makePool(urls.migrator, 1);
});
afterAll(async () => {
  await Promise.all([su.end(), app.end(), mig.end()]);
});

describe('migration 20261214000900_performance_indexes', () => {
  it('only creates indexes and the generated project_ref column (no policy, grant or RLS change)', () => {
    expect(declared.length).toBeGreaterThan(0);
    const statements = code
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of statements)
      expect(s).toMatch(
        /^(CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"|ALTER\s+TABLE\s+"audit_logs"\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+"project_ref"\s+uuid\s+GENERATED\s+ALWAYS\s+AS|SET\s+lock_timeout\s*=\s*'5s'$|RESET\s+lock_timeout$)/i,
      );
  });

  it('bounds lock waits and restores the setting', () => {
    expect(code).toMatch(/^SET lock_timeout = '5s';/m);
    expect(code).toMatch(/^RESET lock_timeout;/m);
    expect(code.indexOf('SET lock_timeout')).toBeLessThan(code.indexOf('CREATE INDEX'));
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
    expect(defs.audit_logs_project_ref_idx).toContain(
      'USING btree (organization_id, project_ref, created_at DESC, id DESC) WHERE (project_ref IS NOT NULL)',
    );
  });

  it('derives audit_logs.project_ref from summary.projectId, readable only inside its own tenant', async () => {
    const perm = await createPermission(mig);
    const a = await createOrgFixture(app, 'perf-a', perm);
    const b = await createOrgFixture(app, 'perf-b', perm);
    const project = randomUUID();
    const insert = (orgId: string, summary: unknown) =>
      inTx(app, { orgId }, (c) =>
        c.query<{ id: string }>(
          `INSERT INTO audit_logs (organization_id, operation, resource_type, summary)
           VALUES ($1, 'perf.test', 'task', $2::jsonb) RETURNING id`,
          [orgId, JSON.stringify(summary)],
        ),
      );
    await insert(a.orgId, { projectId: project });
    await insert(a.orgId, { projectId: 'not-a-uuid' });
    await insert(a.orgId, { projectId: 42 });
    await insert(b.orgId, { projectId: project });
    const refs = (orgId: string) =>
      inTx(app, { orgId }, async (c) => {
        const { rows } = await c.query<{ org: string; ref: string | null }>(
          `SELECT organization_id AS org, project_ref AS ref FROM audit_logs WHERE operation = 'perf.test'
            ORDER BY project_ref NULLS LAST`,
        );
        return rows;
      });
    expect(await refs(a.orgId)).toEqual([
      { org: a.orgId, ref: project },
      { org: a.orgId, ref: null },
      { org: a.orgId, ref: null },
    ]);
    // Same project_ref in two tenants: each tenant sees only its own row.
    expect(await refs(b.orgId)).toEqual([{ org: b.orgId, ref: project }]);
    // Generated: the app can never write it.
    const res = await probe(
      app,
      { orgId: a.orgId },
      `INSERT INTO audit_logs (organization_id, operation, resource_type, project_ref) VALUES ($1, 'x', 'x', $2)`,
      [a.orgId, project],
    );
    expect(isError(res)).toBe(true);
  });

  it('serves the project activity feed (GET /projects/:id/activity) from its index under RLS', async () => {
    const org = randomUUID();
    const plan = await inTx(app, { orgId: org, userId: randomUUID() }, async (c) => {
      await c.query('SET LOCAL enable_seqscan = off');
      const { rows } = await c.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN (COSTS OFF) SELECT * FROM audit_logs
          WHERE organization_id = $1 AND outcome = 'success' AND project_ref = $2
          ORDER BY created_at DESC, id DESC LIMIT 51`,
        [org, randomUUID()],
      );
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    });
    expect(plan).toContain('audit_logs_project_ref_idx');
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
