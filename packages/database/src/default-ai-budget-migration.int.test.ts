import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createOrgFixture,
  createPermission,
  makePool,
  type OrgFixture,
} from './testing/harness.js';
import './testing/provided.js';

// Organizations without any AI budget get 20 USD a month; a budget somebody chose stays. Rolled back at the end.

const urls = inject('pgUrls');
const sql = readFileSync(
  join(import.meta.dirname, '../prisma/migrations/20270102000300_default_ai_budget/migration.sql'),
  'utf8',
);
let su: pg.Pool;
let app: pg.Pool;
let orgs: OrgFixture[];

beforeAll(async () => {
  su = makePool(urls.superuser, 1);
  app = makePool(urls.app, 1);
  const migrator = makePool(urls.migrator, 1);
  const perm = await createPermission(migrator);
  await migrator.end();
  orgs = [];
  for (const slug of ['budget-none', 'budget-tokens', 'budget-cost'])
    orgs.push(await createOrgFixture(app, slug, perm));
});
afterAll(async () => {
  await Promise.all([su.end(), app.end()]);
});

describe('migration default_ai_budget', () => {
  it('fills only policies without a token and a cost budget, as the migrator', async () => {
    const c = await su.connect();
    try {
      await c.query('BEGIN');
      const values: [number | null, number | null][] = [
        [null, null],
        [1000, null],
        [null, 5_000_000],
      ];
      for (const [i, [tokens, cost]] of values.entries())
        await c.query(
          `INSERT INTO ai_policies (organization_id, monthly_token_budget, monthly_cost_budget_micros)
           VALUES ($1, $2, $3)`,
          [orgs[i]!.orgId, tokens, cost],
        );
      await c.query('SET LOCAL ROLE plan_migrator');
      await c.query(sql);
      await c.query('RESET ROLE');
      const got = await c.query<{ t: string | null; c: string | null }>(
        `SELECT monthly_token_budget AS t, monthly_cost_budget_micros AS c FROM ai_policies
          WHERE organization_id = ANY ($1) ORDER BY array_position($1, organization_id)`,
        [orgs.map((o) => o.orgId)],
      );
      expect(got.rows).toEqual([
        { t: null, c: '20000000' },
        { t: '1000', c: null },
        { t: null, c: '5000000' },
      ]);
      const left = await c.query(
        `SELECT 1 FROM pg_policies WHERE tablename = 'ai_policies' AND policyname LIKE 'default_ai_budget%'`,
      );
      expect(left.rowCount).toBe(0);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
