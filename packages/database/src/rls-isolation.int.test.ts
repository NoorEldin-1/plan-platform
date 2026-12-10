import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  applyCtx,
  createOrgFixture,
  createPermission,
  inTx,
  isError,
  makePool,
  probe,
  sha256,
  type OrgFixture,
  type Queryable,
} from './testing/harness.js';
import './testing/provided.js';

const urls = inject('pgUrls');
let app: pg.Pool;
let migrator: pg.Pool;
let A: OrgFixture;
let B: OrgFixture;

beforeAll(async () => {
  app = makePool(urls.app);
  migrator = makePool(urls.migrator);
  const permissionId = await createPermission(migrator);
  A = await createOrgFixture(app, 'a', permissionId);
  B = await createOrgFixture(app, 'b', permissionId);
});

afterAll(async () => {
  await app.end();
  await migrator.end();
});

// ---------------------------------------------------------------------------
// Table matrix. One entry per tenant-scoped table.
// ---------------------------------------------------------------------------
interface TableSpec {
  table: string;
  /** column holding the tenant id */
  orgCol: string;
  /** WHERE clause + params selecting the fixture row of an org */
  pk: (f: OrgFixture) => [string, unknown[]];
  /** harmless UPDATE assignment ("" if the table has no mutable column) */
  set: string;
  canDelete: boolean;
  /** inserts a brand new valid row claiming `org`, refs taken from fixture `f` */
  insert: (c: Queryable, f: OrgFixture, org: string) => Promise<unknown>;
}

const uniq = (): string => randomUUID().replace(/-/g, '').slice(0, 12);

const TABLES: TableSpec[] = [
  {
    table: 'organizations',
    orgCol: 'id',
    pk: (f) => ['id = $1', [f.orgId]],
    set: "name = 'renamed'",
    canDelete: false,
    insert: (c, _f, org) =>
      c.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'n', $2)`, [
        org,
        `slug-${uniq()}`,
      ]),
  },
  {
    table: 'workspaces',
    orgCol: 'organization_id',
    pk: (f) => ['id = $1', [f.workspaceId]],
    set: "name = 'renamed'",
    canDelete: true,
    insert: (c, _f, org) =>
      c.query(`INSERT INTO workspaces (organization_id, name) VALUES ($1, $2)`, [
        org,
        `ws-${uniq()}`,
      ]),
  },
  {
    table: 'departments',
    orgCol: 'organization_id',
    pk: (f) => ['id = $1', [f.childDepartmentId]],
    set: "name = 'renamed'",
    canDelete: true,
    insert: (c, _f, org) =>
      c.query(`INSERT INTO departments (organization_id, name) VALUES ($1, 'd')`, [org]),
  },
  {
    table: 'teams',
    orgCol: 'organization_id',
    pk: (f) => ['id = $1', [f.teamId]],
    set: "name = 'renamed'",
    canDelete: true,
    insert: (c, _f, org) =>
      c.query(`INSERT INTO teams (organization_id, name) VALUES ($1, 't')`, [org]),
  },
  {
    table: 'memberships',
    orgCol: 'organization_id',
    pk: (f) => ['id = $1', [f.otherMembershipId]],
    set: "status = 'suspended'",
    canDelete: true,
    insert: async (c, _f, org) => {
      const userId = randomUUID();
      await c.query(
        `INSERT INTO users (id, oidc_issuer, oidc_subject, email, display_name)
         VALUES ($1, 'http://issuer.test', $2, $3, 'x')`,
        [userId, userId, `u-${uniq()}@x.test`],
      );
      return c.query(`INSERT INTO memberships (organization_id, user_id) VALUES ($1, $2)`, [
        org,
        userId,
      ]);
    },
  },
  {
    table: 'roles',
    orgCol: 'organization_id',
    pk: (f) => ['id = $1', [f.roleId]],
    set: "name = 'renamed'",
    canDelete: true,
    insert: (c, _f, org) =>
      c.query(`INSERT INTO roles (organization_id, key, name) VALUES ($1, $2, 'r')`, [
        org,
        `k-${uniq()}`,
      ]),
  },
  {
    table: 'role_permissions',
    orgCol: 'organization_id',
    pk: (f) => ['role_id = $1', [f.roleId]],
    set: 'permission_id = permission_id',
    canDelete: true,
    insert: async (c, f, org) => {
      const roleId = randomUUID();
      await c.query(`INSERT INTO roles (id, organization_id, key, name) VALUES ($1, $2, $3, 'r')`, [
        roleId,
        org,
        `k-${uniq()}`,
      ]);
      return c.query(
        `INSERT INTO role_permissions (organization_id, role_id, permission_id) VALUES ($1, $2, $3)`,
        [org, roleId, f.permissionId],
      );
    },
  },
  {
    table: 'membership_role_grants',
    orgCol: 'organization_id',
    pk: (f) => ['id = $1', [f.grantId]],
    set: 'revoked_at = now()',
    canDelete: true,
    insert: (c, f, org) =>
      c.query(
        `INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type, scope_id)
         VALUES ($1, $2, $3, 'organization', NULL)`,
        [org, f.otherMembershipId, f.roleId],
      ),
  },
  {
    table: 'invitations',
    orgCol: 'organization_id',
    pk: (f) => ['id = $1', [f.invitationId]],
    set: 'revoked_at = now()',
    canDelete: true,
    insert: (c, f, org) =>
      c.query(
        `INSERT INTO invitations (organization_id, email, role_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
        [org, `i-${uniq()}@x.test`, f.roleId, sha256(randomUUID())],
      ),
  },
  {
    table: 'audit_logs',
    orgCol: 'organization_id',
    pk: (f) => ['id = $1', [f.auditId]],
    set: "operation = 'tampered'",
    canDelete: false,
    insert: (c, _f, org) =>
      c.query(
        `INSERT INTO audit_logs (organization_id, operation, resource_type) VALUES ($1, 'op', 'x')`,
        [org],
      ),
  },
  {
    table: 'outbox_events',
    orgCol: 'organization_id',
    pk: (f) => ['id = $1', [f.outboxId]],
    set: 'attempts = 1',
    canDelete: true,
    insert: (c, _f, org) =>
      c.query(`INSERT INTO outbox_events (organization_id, event_type) VALUES ($1, 'evt')`, [org]),
  },
  {
    table: 'idempotency_keys',
    orgCol: 'organization_id',
    pk: (f) => ['id = $1', [f.idempotencyId]],
    set: "request_hash = 'z'",
    canDelete: true,
    insert: (c, _f, org) =>
      c.query(
        `INSERT INTO idempotency_keys (organization_id, key, request_hash, expires_at)
         VALUES ($1, $2, 'h', now() + interval '1 day')`,
        [org, `k-${uniq()}`],
      ),
  },
];

/** Runs fn inside a transaction that is always rolled back; returns the error if it threw. */
async function attempt(ctx: Parameters<typeof inTx>[1], fn: (c: Queryable) => Promise<unknown>) {
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    await applyCtx(c, ctx);
    await fn(c);
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: e as pg.DatabaseError };
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
    c.release();
  }
}

describe.each(TABLES)('RLS isolation: $table', (spec) => {
  const isAudit = spec.table === 'audit_logs';
  const ownRows = (f: OrgFixture) => spec.pk(f);

  it('a tenant sees only its own rows', async () => {
    for (const [me, other] of [
      [A, B],
      [B, A],
    ] as const) {
      const rows = await inTx(
        app,
        { orgId: me.orgId, userId: me.userId },
        async (c) =>
          (await c.query(`SELECT ${spec.orgCol} AS org FROM ${spec.table}`)).rows as {
            org: string;
          }[],
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.org === me.orgId)).toBe(true);
      expect(rows.some((r) => r.org === other.orgId)).toBe(false);
    }
  });

  it('a tenant cannot read the other tenant row by primary key', async () => {
    const [where, params] = ownRows(B);
    const res = await probe(
      app,
      { orgId: A.orgId, userId: A.userId },
      `SELECT 1 FROM ${spec.table} WHERE ${where}`,
      params,
    );
    expect(isError(res)).toBe(false);
    expect(!isError(res) && res.rowCount).toBe(0);
    // sanity: its owner can
    const own = await probe(
      app,
      { orgId: B.orgId },
      `SELECT 1 FROM ${spec.table} WHERE ${where}`,
      params,
    );
    expect(!isError(own) && own.rowCount).toBe(1);
  });

  it('no context at all: zero rows visible', async () => {
    const res = await probe(app, {}, `SELECT count(*)::int AS n FROM ${spec.table}`);
    expect(isError(res)).toBe(false);
    expect(!isError(res) && res.rows[0]).toEqual({ n: 0 });
  });

  it('user-only context (no org) exposes no tenant rows of other tables', async () => {
    if (spec.table === 'organizations' || spec.table === 'memberships') return; // covered by dedicated tests
    const res = await probe(
      app,
      { userId: A.userId },
      `SELECT count(*)::int AS n FROM ${spec.table}`,
    );
    expect(!isError(res) && res.rows[0]).toEqual({ n: 0 });
  });

  it('an empty-string / garbage org context never matches', async () => {
    const c = await app.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.org_id', '', true)");
      const res = await c.query(`SELECT count(*)::int AS n FROM ${spec.table}`);
      expect(res.rows[0]).toEqual({ n: 0 });
      await c.query('ROLLBACK');
      // garbage fails closed (error), it is never interpreted as "all tenants"
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.org_id', 'not-a-uuid', true)");
      await expect(c.query(`SELECT count(*) FROM ${spec.table}`)).rejects.toMatchObject({
        code: '22P02',
      });
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      c.release();
    }
  });

  it('can insert a valid row into its own organization', async () => {
    const org = spec.table === 'organizations' ? randomUUID() : A.orgId; // a new tenant is created under its own id
    const res = await attempt({ orgId: org, userId: A.userId }, (c) => spec.insert(c, A, org));
    expect(res.ok, res.ok ? '' : String(res.error)).toBe(true);
  });

  it('insert is denied without context', async () => {
    const res = await attempt({}, (c) => spec.insert(c, A, A.orgId));
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error.code).toBe('42501');
    expect(!res.ok && res.error.message).toMatch(/row-level security/);
  });

  it('insert claiming another organization is denied (WITH CHECK)', async () => {
    const res = await attempt({ orgId: A.orgId, userId: A.userId }, (c) =>
      spec.insert(c, A, B.orgId),
    );
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error.code).toBe('42501');
    expect(!res.ok && res.error.message).toMatch(/row-level security/);
  });

  if (!isAudit) {
    it('cannot update the other tenant row (0 rows) and it stays unchanged', async () => {
      const [where, params] = ownRows(B);
      const res = await probe(
        app,
        { orgId: A.orgId },
        `UPDATE ${spec.table} SET ${spec.set} WHERE ${where}`,
        params,
      );
      expect(!isError(res) && res.rowCount).toBe(0);
    });

    it('cannot move its own row to another organization', async () => {
      const [where, params] = ownRows(A);
      const res = await probe(
        app,
        { orgId: A.orgId },
        `UPDATE ${spec.table} SET ${spec.orgCol} = $${params.length + 1} WHERE ${where}`,
        [...params, B.orgId],
      );
      expect(isError(res)).toBe(true);
      expect(isError(res) && res.error.code).toBe('42501');
    });

    it('can update its own row', async () => {
      const [where, params] = ownRows(A);
      const res = await probe(
        app,
        { orgId: A.orgId },
        `UPDATE ${spec.table} SET ${spec.set} WHERE ${where}`,
        params,
      );
      expect(isError(res) ? String(res.error) : 'ok').toBe('ok');
      expect(!isError(res) && res.rowCount).toBe(1);
    });
  } else {
    it('audit_logs is append-only: UPDATE is denied even in its own tenant', async () => {
      const [where, params] = ownRows(A);
      const res = await probe(
        app,
        { orgId: A.orgId },
        `UPDATE audit_logs SET operation = 'x' WHERE ${where}`,
        params,
      );
      expect(isError(res) && res.error.code).toBe('42501');
    });
  }

  if (spec.canDelete) {
    it('cannot delete the other tenant row (0 rows)', async () => {
      const [where, params] = ownRows(B);
      const res = await probe(
        app,
        { orgId: A.orgId },
        `DELETE FROM ${spec.table} WHERE ${where}`,
        params,
      );
      expect(!isError(res) && res.rowCount).toBe(0);
      const still = await probe(
        app,
        { orgId: B.orgId },
        `SELECT 1 FROM ${spec.table} WHERE ${where}`,
        params,
      );
      expect(!isError(still) && still.rowCount).toBe(1);
    });
  } else {
    it('DELETE is not permitted for the runtime role', async () => {
      const [where, params] = ownRows(A);
      const res = await probe(
        app,
        { orgId: A.orgId },
        `DELETE FROM ${spec.table} WHERE ${where}`,
        params,
      );
      expect(isError(res) && res.error.code).toBe('42501');
    });
  }
});

describe('cross-tenant foreign keys are impossible', () => {
  const ctxA = () => ({ orgId: A.orgId, userId: A.userId });
  const fkViolation = (res: { ok: boolean; error?: pg.DatabaseError }) => {
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('23503');
  };

  it('department.parent in another org', async () => {
    fkViolation(
      await attempt(ctxA(), (c) =>
        c.query(`INSERT INTO departments (organization_id, parent_id, name) VALUES ($1, $2, 'x')`, [
          A.orgId,
          B.departmentId,
        ]),
      ),
    );
  });

  it('department.manager membership in another org', async () => {
    fkViolation(
      await attempt(ctxA(), (c) =>
        c.query(`UPDATE departments SET manager_membership_id = $1 WHERE id = $2`, [
          B.membershipId,
          A.departmentId,
        ]),
      ),
    );
  });

  it('team.department in another org (insert and re-link)', async () => {
    fkViolation(
      await attempt(ctxA(), (c) =>
        c.query(`INSERT INTO teams (organization_id, department_id, name) VALUES ($1, $2, 't')`, [
          A.orgId,
          B.departmentId,
        ]),
      ),
    );
    fkViolation(
      await attempt(ctxA(), (c) =>
        c.query(`UPDATE teams SET department_id = $1 WHERE id = $2`, [B.departmentId, A.teamId]),
      ),
    );
  });

  it('membership.department and reports_to in another org', async () => {
    fkViolation(
      await attempt(ctxA(), (c) =>
        c.query(`UPDATE memberships SET department_id = $1 WHERE id = $2`, [
          B.departmentId,
          A.membershipId,
        ]),
      ),
    );
    fkViolation(
      await attempt(ctxA(), (c) =>
        c.query(`UPDATE memberships SET reports_to_membership_id = $1 WHERE id = $2`, [
          B.membershipId,
          A.otherMembershipId,
        ]),
      ),
    );
  });

  it('role_permissions.role in another org', async () => {
    fkViolation(
      await attempt(ctxA(), (c) =>
        c.query(
          `INSERT INTO role_permissions (organization_id, role_id, permission_id) VALUES ($1, $2, $3)`,
          [A.orgId, B.roleId, A.permissionId],
        ),
      ),
    );
  });

  it('grant.membership / grant.role / grant.granted_by in another org', async () => {
    for (const [m, r, g] of [
      [B.membershipId, A.roleId, null],
      [A.membershipId, B.roleId, null],
      [A.otherMembershipId, A.roleId, B.membershipId],
    ] as const) {
      fkViolation(
        await attempt(ctxA(), (c) =>
          c.query(
            `INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type, granted_by_membership_id)
             VALUES ($1, $2, $3, 'organization', $4)`,
            [A.orgId, m, r, g],
          ),
        ),
      );
    }
  });

  it.each([
    ['workspace', () => B.workspaceId],
    ['department', () => B.departmentId],
    ['workspace', () => randomUUID()],
  ] as const)(
    'grant scope %s pointing at a foreign or missing row is rejected',
    async (scope, id) => {
      fkViolation(
        await attempt(ctxA(), (c) =>
          c.query(
            `INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type, scope_id)
           VALUES ($1, $2, $3, $4, $5)`,
            [A.orgId, A.otherMembershipId, A.roleId, scope, id()],
          ),
        ),
      );
    },
  );

  it('invitation.role / invited_by in another org', async () => {
    fkViolation(
      await attempt(ctxA(), (c) =>
        c.query(
          `INSERT INTO invitations (organization_id, email, role_id, token_hash, expires_at)
           VALUES ($1, 'a@x.test', $2, $3, now() + interval '1 day')`,
          [A.orgId, B.roleId, sha256(randomUUID())],
        ),
      ),
    );
    fkViolation(
      await attempt(ctxA(), (c) =>
        c.query(
          `INSERT INTO invitations (organization_id, email, role_id, token_hash, expires_at, invited_by_membership_id)
           VALUES ($1, 'a@x.test', $2, $3, now() + interval '1 day', $4)`,
          [A.orgId, A.roleId, sha256(randomUUID()), B.membershipId],
        ),
      ),
    );
  });

  it('holds even for a superuser that bypasses RLS: the constraint is structural', async () => {
    const su = makePool(urls.superuser, 1);
    try {
      const res = await probe(
        su,
        {},
        `INSERT INTO teams (organization_id, department_id, name) VALUES ($1, $2, 't')`,
        [A.orgId, B.departmentId],
      );
      expect(isError(res) && res.error.code).toBe('23503');
    } finally {
      await su.end();
    }
  });
});

describe('own-membership / organization switcher policies', () => {
  it('a user-only context lists the user own memberships across orgs, nothing of others', async () => {
    // make A's owner also a member of B (inserted under B context)
    const extraMembership = randomUUID();
    await inTx(app, { orgId: B.orgId, userId: B.userId }, (c) =>
      c.query(`INSERT INTO memberships (id, organization_id, user_id) VALUES ($1, $2, $3)`, [
        extraMembership,
        B.orgId,
        A.userId,
      ]),
    );
    const rows = await inTx(app, { userId: A.userId }, async (c) => ({
      memberships: (await c.query('SELECT id, organization_id, user_id FROM memberships')).rows as {
        id: string;
        organization_id: string;
        user_id: string;
      }[],
      orgs: (await c.query('SELECT id FROM organizations ORDER BY id')).rows as { id: string }[],
    }));
    expect(rows.memberships.every((m) => m.user_id === A.userId)).toBe(true);
    expect(rows.memberships.map((m) => m.organization_id).sort()).toEqual(
      [A.orgId, B.orgId].sort(),
    );
    expect(rows.orgs.map((o) => o.id).sort()).toEqual([A.orgId, B.orgId].sort());

    // suspended membership: the row stays visible to its owner, the organization does not
    await inTx(app, { orgId: B.orgId }, (c) =>
      c.query(`UPDATE memberships SET status = 'suspended' WHERE id = $1`, [extraMembership]),
    );
    const after = await inTx(app, { userId: A.userId }, async (c) => ({
      memberships: (await c.query('SELECT organization_id FROM memberships')).rowCount,
      orgs: (await c.query('SELECT id FROM organizations')).rows as { id: string }[],
    }));
    expect(after.memberships).toBe(2);
    expect(after.orgs.map((o) => o.id)).toEqual([A.orgId]);
  });

  it('a user-only context cannot write anything', async () => {
    const res = await probe(
      app,
      { userId: A.userId },
      `UPDATE memberships SET status = 'suspended' WHERE user_id = $1`,
      [A.userId],
    );
    expect(!isError(res) && res.rowCount).toBe(0);
    const ins = await probe(
      app,
      { userId: A.userId },
      `UPDATE organizations SET name = 'pwn' WHERE id = $1`,
      [A.orgId],
    );
    expect(!isError(ins) && ins.rowCount).toBe(0);
  });

  it('another users id grants nothing', async () => {
    const res = await probe(
      app,
      { userId: randomUUID() },
      `SELECT count(*)::int AS n FROM memberships`,
    );
    expect(!isError(res) && res.rows[0]).toEqual({ n: 0 });
  });
});

describe('invitation token lookup policy', () => {
  it('exposes exactly the invitation whose hash is presented, read-only', async () => {
    const found = await probe(
      app,
      { inviteTokenHash: A.inviteHash },
      `SELECT id, organization_id FROM invitations`,
    );
    expect(!isError(found) && found.rows).toEqual([
      { id: A.invitationId, organization_id: A.orgId },
    ]);

    const upd = await probe(
      app,
      { inviteTokenHash: A.inviteHash },
      `UPDATE invitations SET accepted_at = now() WHERE id = $1`,
      [A.invitationId],
    );
    expect(!isError(upd) && upd.rowCount).toBe(0);
    const del = await probe(
      app,
      { inviteTokenHash: A.inviteHash },
      `DELETE FROM invitations WHERE id = $1`,
      [A.invitationId],
    );
    expect(!isError(del) && del.rowCount).toBe(0);
  });

  it('an unknown hash or a non-token context matches nothing', async () => {
    const none = await probe(
      app,
      { inviteTokenHash: sha256('nope') },
      `SELECT count(*)::int AS n FROM invitations`,
    );
    expect(!isError(none) && none.rows[0]).toEqual({ n: 0 });
    const tables = await probe(
      app,
      { inviteTokenHash: A.inviteHash },
      `SELECT (SELECT count(*) FROM memberships) + (SELECT count(*) FROM roles) + (SELECT count(*) FROM organizations) AS n`,
    );
    expect(!isError(tables) && Number(tables.rows[0]?.n)).toBe(0);
  });

  it('with an org context, a foreign token reveals only that single invitation', async () => {
    const res = await probe(
      app,
      { orgId: A.orgId, inviteTokenHash: B.inviteHash },
      `SELECT organization_id FROM invitations`,
    );
    const orgs = !isError(res) ? res.rows.map((r) => r.organization_id) : [];
    expect(orgs.filter((o) => o === B.orgId)).toHaveLength(1);
    expect(orgs.filter((o) => o !== A.orgId && o !== B.orgId)).toHaveLength(0);
  });
});
