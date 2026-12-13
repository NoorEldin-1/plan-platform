import { PERMISSIONS } from '@plan/permissions';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createSystemDb } from './client.js';
import type { PrismaClient } from './generated/client/client.js';
import { syncPermissionCatalog } from './permission-sync.js';
import { withSystem } from './tenant.js';
import { makePool } from './testing/harness.js';
import './testing/provided.js';

const urls = inject('pgUrls');
let sys: PrismaClient;
let su: pg.Pool;

beforeAll(() => {
  sys = createSystemDb({ connectionString: urls.migrator });
  su = makePool(urls.superuser, 1);
});
afterAll(async () => {
  await Promise.all([sys.$disconnect(), su.end()]);
});

const sync = () => withSystem((tx) => syncPermissionCatalog(tx), { db: sys });
const keys = async (): Promise<string[]> =>
  (await su.query<{ key: string }>('SELECT key FROM permissions ORDER BY key')).rows.map(
    (r) => r.key,
  );

describe('permission catalog sync (migrate, then sync)', () => {
  it('leaves every key of the catalog installed, so a custom role can hold any of them', async () => {
    await sync();
    expect(await keys()).toEqual(expect.arrayContaining([...PERMISSIONS]));
  });

  it('is idempotent and insert-only: a second run adds nothing and keeps existing ids', async () => {
    const before = (await su.query('SELECT id, key FROM permissions ORDER BY key')).rows;
    expect(await sync()).toBe(0);
    expect((await su.query('SELECT id, key FROM permissions ORDER BY key')).rows).toEqual(before);
  });

  it('adds a key that is missing (a catalog key introduced after the last migration) and nothing else', async () => {
    const key = 'ai.use';
    const used = Number(
      (
        await su.query(
          `SELECT count(*) AS n FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE p.key = $1`,
          [key],
        )
      ).rows[0].n,
    );
    // in this database only the seed's legacy keys are held by roles, so a catalog-only key has no references
    expect(used).toBe(0);
    await su.query('DELETE FROM permissions WHERE key = $1', [key]);
    expect(await keys()).not.toContain(key);
    expect(await sync()).toBe(1);
    expect(await keys()).toContain(key);
    expect(await sync()).toBe(0);
  });
});
