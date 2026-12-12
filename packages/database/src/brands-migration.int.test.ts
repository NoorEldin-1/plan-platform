import { randomUUID } from 'node:crypto';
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

// Task 3.1: the foreign key on social_accounts.brand_id (migration ...000250) must apply to a database where
// 3.4 already stored brand ids that name no brand. Everything runs in a transaction that is rolled back.

const urls = inject('pgUrls');
const sql = readFileSync(
  join(
    import.meta.dirname,
    '../prisma/migrations/20261213000250_brands_social_account_fk/migration.sql',
  ),
  'utf8',
);
let su: pg.Pool;
let migrator: pg.Pool;
let app: pg.Pool;
let A: OrgFixture;
let B: OrgFixture;

beforeAll(async () => {
  su = makePool(urls.superuser, 2);
  migrator = makePool(urls.migrator, 1);
  app = makePool(urls.app, 2);
  const perm = await createPermission(migrator);
  A = await createOrgFixture(app, 'mig-a', perm);
  B = await createOrgFixture(app, 'mig-b', perm);
});
afterAll(async () => {
  await Promise.all([su.end(), migrator.end(), app.end()]);
});

const FK = 'social_accounts_organization_id_brand_id_fkey';

async function insertAccount(
  c: pg.PoolClient,
  f: OrgFixture,
  brandId: string | null,
): Promise<string> {
  const id = randomUUID();
  await c.query(
    `INSERT INTO social_accounts (id, organization_id, provider, account_type, provider_account_id, display_name,
                                  test_mode, brand_id, connected_by_membership_id)
     VALUES ($1, $2, 'mock', 'business', $3, 'Account', true, $4, $5)`,
    [id, f.orgId, `acct-${id}`, brandId, f.membershipId],
  );
  return id;
}

describe('migration 000250 (social_accounts.brand_id foreign key)', () => {
  it('clears orphan brand ids, keeps valid ones, and adds the constraint', async () => {
    const c = await su.connect();
    try {
      await c.query('BEGIN');
      // the state 3.4 shipped: no foreign key yet
      await c.query(`ALTER TABLE social_accounts DROP CONSTRAINT ${FK}`);
      const brandId = randomUUID();
      await c.query(
        `INSERT INTO brands (id, organization_id, name, timezone, created_by_membership_id)
         VALUES ($1, $2, 'Real brand', 'UTC', $3)`,
        [brandId, A.orgId, A.membershipId],
      );
      const otherOrgBrand = randomUUID();
      await c.query(
        `INSERT INTO brands (id, organization_id, name, timezone, created_by_membership_id)
         VALUES ($1, $2, 'Other org brand', 'UTC', $3)`,
        [otherOrgBrand, B.orgId, B.membershipId],
      );
      const valid = await insertAccount(c, A, brandId);
      const nonexistent = await insertAccount(c, A, randomUUID());
      const crossOrg = await insertAccount(c, A, otherOrgBrand);
      const unassigned = await insertAccount(c, A, null);

      await c.query(sql); // must not throw

      const { rows } = await c.query<{ id: string; brand_id: string | null }>(
        `SELECT id, brand_id FROM social_accounts WHERE id = ANY($1)`,
        [[valid, nonexistent, crossOrg, unassigned]],
      );
      const byId = Object.fromEntries(rows.map((r) => [r.id, r.brand_id]));
      expect(byId[valid]).toBe(brandId);
      expect(byId[nonexistent]).toBeNull();
      expect(byId[crossOrg]).toBeNull();
      expect(byId[unassigned]).toBeNull();
      const fk = await c.query(`SELECT 1 FROM pg_constraint WHERE conname = $1`, [FK]);
      expect(fk.rowCount).toBe(1);
      // and it now holds
      await c.query('SAVEPOINT s');
      await expect(insertAccount(c, A, randomUUID())).rejects.toMatchObject({ code: '23503' });
      await c.query('ROLLBACK TO SAVEPOINT s');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
