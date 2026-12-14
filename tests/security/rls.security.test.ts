import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tables } from './inventory/schema.js';
import { DEFINER_FUNCTIONS, type Role } from './ledger/functions.js';
import { EMPTY_AFTER_SEED, EXTRA_POLICIES, TABLE_LEDGER } from './ledger/tables.js';
import { fixtureIds, seedOrgA } from './support/seed.js';
import { bootWorld, suQuery, type World } from './support/world.js';

/**
 * Spec p.13 RLS tests, for EVERY tenant table of the schema, straight on the database as the runtime roles (what a
 * bug, an injection or a forgotten tenant context in the API or the worker would run as):
 * reads and writes from the wrong tenant, no context, garbage context, user-only context, the cross-tenant scan
 * flags of the definer functions, and a pooled connection reused after a tenant transaction.
 */
let w: World;
let A: string;
let B: string;
const pools = {} as Record<Role, pg.Pool>;
/** One physical connection per role: the reuse probe needs to hit the same backend. */
const single = {} as Record<Role, pg.Pool>;
const ROLES: readonly Role[] = ['plan_app', 'plan_worker'];
const schema = tables();
const tenantTables = schema
  .filter((t) => TABLE_LEDGER[t.table]?.kind === 'tenant')
  .map((t) => t.table);
const rowsOfA = new Map<string, number>();
let fixtures = new Map<string, string>();

/** Every transaction-local flag a policy opens a cross-tenant scan with (read from the live catalog). */
let scanFlags: string[] = [];

beforeAll(async () => {
  w = await bootWorld();
  await seedOrgA(w);
  A = w.fx.orgA.id;
  B = w.fx.orgB.id;
  pools.plan_app = new pg.Pool({ connectionString: w.infra.appUrl, max: 2 });
  pools.plan_worker = new pg.Pool({ connectionString: w.infra.workerUrl, max: 2 });
  single.plan_app = new pg.Pool({ connectionString: w.infra.appUrl, max: 1 });
  single.plan_worker = new pg.Pool({ connectionString: w.infra.workerUrl, max: 1 });
  for (const t of tenantTables) {
    const [r] = await suQuery<{ n: string }>(
      w,
      `SELECT count(*)::text AS n FROM "${t}" WHERE organization_id = $1`,
      [A],
    );
    rowsOfA.set(t, Number(r!.n));
  }
  fixtures = await fixtureIds(w, A, [
    ...tenantTables.filter((t) => schema.find((s) => s.table === t)?.hasId),
  ]);
  const flags = await suQuery<{ f: string }>(
    w,
    `SELECT DISTINCT (regexp_matches(coalesce(qual, '') || ' ' || coalesce(with_check, ''), 'current_setting\\(''(app\\.[a-z_]+)''', 'g'))[1] AS f
       FROM pg_policies WHERE schemaname = 'public'`,
  );
  scanFlags = flags
    .map((r) => r.f)
    .filter((f) => !['app.org_id', 'app.user_id', 'app.invite_token_hash'].includes(f));
});

afterAll(async () => {
  await Promise.allSettled([
    ...ROLES.map((r) => pools[r]?.end()),
    ...ROLES.map((r) => single[r]?.end()),
  ]);
  await w?.close();
});

interface Outcome {
  rows: number;
  error?: string;
}

/** Runs `sql` as `role` in ONE transaction with the given settings (transaction-local), always rolled back. */
async function as(
  role: Role,
  settings: Record<string, string>,
  sql: string,
  params: unknown[] = [],
): Promise<Outcome> {
  const c = await pools[role].connect();
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries(settings))
      await c.query(`SELECT set_config($1, $2, true)`, [k, v]);
    const r = await c.query(sql, params);
    const rows =
      r.command === 'SELECT' ? Number(r.rows[0]?.n ?? r.rowCount ?? 0) : (r.rowCount ?? 0);
    return { rows };
  } catch (e) {
    return { rows: 0, error: (e as { code?: string }).code ?? 'error' };
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
    c.release();
  }
}

const countA = (t: string): string =>
  `SELECT count(*)::int AS n FROM "${t}" WHERE organization_id = '${A}'::uuid`;
const countAll = (t: string): string => `SELECT count(*)::int AS n FROM "${t}"`;

describe('fixtures', () => {
  it('every tenant table holds Org A rows to probe (or says why it cannot)', () => {
    const empty = tenantTables.filter((t) => (rowsOfA.get(t) ?? 0) === 0);
    expect(
      empty.filter((t) => !EMPTY_AFTER_SEED[t]),
      'seed these tables or acknowledge them',
    ).toEqual([]);
    expect(
      Object.keys(EMPTY_AFTER_SEED).filter((t) => (rowsOfA.get(t) ?? 0) > 0),
      'stale',
    ).toEqual([]);
  });
});

describe('structure (live catalog)', () => {
  it('every tenant table has RLS enabled AND forced', async () => {
    const rows = await suQuery<{ t: string; on: boolean; forced: boolean }>(
      w,
      `SELECT c.relname AS t, c.relrowsecurity AS on, c.relforcerowsecurity AS forced
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'`,
    );
    const by = new Map(rows.map((r) => [r.t, r]));
    const bad = [...tenantTables, 'organizations'].filter(
      (t) => !by.get(t)?.on || !by.get(t)?.forced,
    );
    expect(bad).toEqual([]);
  });

  it('no tenant table or sequence is granted to PUBLIC', async () => {
    const rows = await suQuery<{ t: string; p: string }>(
      w,
      `SELECT table_name AS t, privilege_type AS p FROM information_schema.role_table_grants
        WHERE table_schema = 'public' AND grantee = 'PUBLIC'`,
    );
    expect(rows.filter((r) => TABLE_LEDGER[r.t]?.kind !== 'global')).toEqual([]);
  });

  it('every policy is anchored to app.org_id or listed with its reason', async () => {
    const rows = await suQuery<{
      t: string;
      name: string;
      roles: string[];
      qual: string | null;
      chk: string | null;
    }>(
      w,
      `SELECT tablename AS t, policyname AS name, roles::text[] AS roles, qual, with_check AS chk
         FROM pg_policies WHERE schemaname = 'public'`,
    );
    const anchored = (s: string | null) => s === null || s.includes("'app.org_id'");
    const unlisted = rows
      .filter((r) => !(anchored(r.qual) && anchored(r.chk) && (r.qual ?? r.chk) !== null))
      .map((r) => `${r.t}.${r.name}`)
      .filter((k) => !EXTRA_POLICIES[k]);
    expect(
      unlisted,
      'cross-tenant capable policies must be in ledger/tables.ts EXTRA_POLICIES',
    ).toEqual([]);
    const live = new Set(rows.map((r) => `${r.t}.${r.name}`));
    expect(
      Object.keys(EXTRA_POLICIES).filter((k) => !live.has(k)),
      'stale',
    ).toEqual([]);
    // A scan policy is only ever for the owner (opened inside a definer function), never for the runtime roles.
    const scans = rows.filter((r) =>
      EXTRA_POLICIES[`${r.t}.${r.name}`]?.startsWith('TO plan_migrator'),
    );
    expect(
      scans.filter((r) => r.roles.join(',') !== 'plan_migrator').map((r) => `${r.t}.${r.name}`),
    ).toEqual([]);
  });

  it('SECURITY DEFINER functions the runtime roles can execute are exactly the listed ones', async () => {
    const rows = await suQuery<{ f: string; app: boolean; worker: boolean }>(
      w,
      `SELECT p.proname AS f,
              bool_or(has_function_privilege('plan_app', p.oid, 'EXECUTE')) AS app,
              bool_or(has_function_privilege('plan_worker', p.oid, 'EXECUTE')) AS worker
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef AND p.prorettype <> 'trigger'::regtype
        GROUP BY p.proname`,
    );
    const live = Object.fromEntries(
      rows
        .map(
          (r) =>
            [r.f, [...(r.app ? ['plan_app'] : []), ...(r.worker ? ['plan_worker'] : [])]] as const,
        )
        .filter(([, roles]) => roles.length > 0),
    );
    const listed = Object.fromEntries(
      Object.entries(DEFINER_FUNCTIONS).map(([k, v]) => [k, [...v.roles].sort()]),
    );
    expect(live).toEqual(listed);
  });
});

describe.each(Object.entries(DEFINER_FUNCTIONS).filter(([, f]) => f.kind === 'tenant'))(
  'definer function %s',
  (name, fn) => {
    it('refuses Org A ids from inside Org B (42501)', async () => {
      if (fn.kind !== 'tenant') return;
      const [sql, params] = fn.probe({ A, id: (t) => fixtures.get(t) ?? randomUUID() });
      for (const role of fn.roles) {
        const r = await as(role, { 'app.org_id': B }, sql, params);
        expect(r.error, `${name} as ${role}`).toBe('42501');
      }
    });
  },
);

describe('connection reuse', () => {
  it.each(ROLES)(
    '%s: a tenant transaction leaves nothing behind on the pooled connection',
    async (role) => {
      const c = await single[role].connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.org_id', $1, true)`, [A]);
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [w.fx.orgA.users.owner.id]);
        await c.query('SELECT count(*) FROM projects');
        await c.query('COMMIT');
        const after = await c.query(
          `SELECT current_setting('app.org_id', true) AS org, current_setting('app.user_id', true) AS usr`,
        );
        expect(after.rows[0].org ?? '').toBe('');
        expect(after.rows[0].usr ?? '').toBe('');
        // A failed transaction does not leak either.
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.org_id', $1, true)`, [A]);
        await c.query('SELECT 1/0').catch(() => undefined);
        await c.query('ROLLBACK');
        const again = await c.query(`SELECT current_setting('app.org_id', true) AS org`);
        expect(again.rows[0].org ?? '').toBe('');
      } finally {
        c.release();
      }
    },
  );
});

describe.each(tenantTables)('%s', (t) => {
  const hasRows = (): boolean => (rowsOfA.get(t) ?? 0) > 0;

  it.each(ROLES)('%s: no context sees nothing and cannot write', async (role) => {
    expect((await as(role, {}, countAll(t))).rows).toBe(0);
    expect((await as(role, {}, `UPDATE "${t}" SET organization_id = organization_id`)).rows).toBe(
      0,
    );
    expect((await as(role, {}, `DELETE FROM "${t}"`)).rows).toBe(0);
  });

  it.each(ROLES)("%s: Org B's context sees and changes none of Org A's rows", async (role) => {
    const ctx = { 'app.org_id': B };
    expect((await as(role, ctx, countA(t))).rows).toBe(0);
    expect(
      (
        await as(
          role,
          ctx,
          `UPDATE "${t}" SET organization_id = organization_id WHERE organization_id = $1`,
          [A],
        )
      ).rows,
    ).toBe(0);
    expect((await as(role, ctx, `UPDATE "${t}" SET organization_id = $1`, [A])).rows).toBe(0);
    expect((await as(role, ctx, `DELETE FROM "${t}" WHERE organization_id = $1`, [A])).rows).toBe(
      0,
    );
  });

  it.each(ROLES)('%s: garbage and user-only contexts match nothing of Org A', async (role) => {
    // memberships.own_memberships_read lets a user list ITS OWN memberships (org switcher): probed with a user
    // that has none in Org A instead.
    const user = t === 'memberships' ? w.fx.orgB.users.owner.id : w.fx.orgA.users.owner.id;
    const contexts: Record<string, string>[] = [
      { 'app.org_id': '' },
      { 'app.org_id': 'not-a-uuid' },
      { 'app.org_id': `${A} ` },
      { 'app.user_id': user },
      { 'app.org_id': B, 'app.user_id': user },
    ];
    for (const ctx of contexts) {
      expect((await as(role, ctx, countA(t))).rows, JSON.stringify(ctx)).toBe(0);
    }
  });

  it.each(ROLES)('%s: setting a cross-tenant scan flag itself opens nothing', async (role) => {
    for (const flag of scanFlags) {
      const value = flag === 'app.automation_intake' ? A : 'on';
      expect((await as(role, { [flag]: value }, countA(t))).rows, flag).toBe(0);
      expect((await as(role, { [flag]: value, 'app.org_id': B }, countA(t))).rows, flag).toBe(0);
    }
  });

  it.each(ROLES)("%s: inserting a row into Org A from Org B's context is refused", async (role) => {
    if (!hasRows()) return;
    const [row] = await suQuery<{ j: Record<string, unknown> }>(
      w,
      `SELECT to_jsonb(x) AS j FROM "${t}" x WHERE organization_id = $1 LIMIT 1`,
      [A],
    );
    const copy = { ...row!.j };
    if ('id' in copy) copy.id = randomUUID();
    const r = await as(
      role,
      { 'app.org_id': B },
      `INSERT INTO "${t}" SELECT * FROM jsonb_populate_record(NULL::"${t}", $1::jsonb)`,
      [JSON.stringify(copy)],
    );
    expect(r.error, 'the insert must fail').toBeDefined();
    expect(r.rows).toBe(0);
  });

  it("Org A's own context sees its rows (positive control for plan_app)", async () => {
    if (!hasRows()) return;
    const note =
      TABLE_LEDGER[t]?.kind === 'tenant' ? ((TABLE_LEDGER[t] as { note?: string }).note ?? '') : '';
    if (/only/.test(note) || /no grant/.test(note)) return; // user-scoped or ungranted: covered by the denials
    const r = await as('plan_app', { 'app.org_id': A }, countA(t));
    if (r.error === '42501') return; // plan_app holds no SELECT on this table at all
    expect(r.error).toBeUndefined();
    expect(r.rows).toBe(rowsOfA.get(t));
  });
});
