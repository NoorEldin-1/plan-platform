import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';

export type Queryable = Pick<pg.PoolClient, 'query'>;

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export function makePool(connectionString: string, max = 5): pg.Pool {
  return new pg.Pool({ connectionString, max });
}

export interface Ctx {
  orgId?: string;
  userId?: string;
  inviteTokenHash?: string;
}

/** Applies transaction-local context with plain SQL (independent of the Prisma helpers). */
export async function applyCtx(c: Queryable, ctx: Ctx): Promise<void> {
  if (ctx.orgId !== undefined)
    await c.query("SELECT set_config('app.org_id', $1, true)", [ctx.orgId]);
  if (ctx.userId !== undefined)
    await c.query("SELECT set_config('app.user_id', $1, true)", [ctx.userId]);
  if (ctx.inviteTokenHash !== undefined) {
    await c.query("SELECT set_config('app.invite_token_hash', $1, true)", [ctx.inviteTokenHash]);
  }
}

/** One transaction with the given context; COMMIT on success, ROLLBACK on throw. */
export async function inTx<T>(
  pool: pg.Pool,
  ctx: Ctx,
  fn: (c: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await applyCtx(c, ctx);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** Runs one statement in its own transaction that is always rolled back (for denial probes). */
export async function probe(
  pool: pg.Pool,
  ctx: Ctx,
  sql: string,
  params: unknown[] = [],
): Promise<
  { rowCount: number | null; rows: Record<string, unknown>[] } | { error: pg.DatabaseError }
> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await applyCtx(c, ctx);
    const res = await c.query(sql, params);
    return { rowCount: res.rowCount, rows: res.rows as Record<string, unknown>[] };
  } catch (e) {
    return { error: e as pg.DatabaseError };
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
    c.release();
  }
}

export function isError(r: unknown): r is { error: pg.DatabaseError } {
  return typeof r === 'object' && r !== null && 'error' in r;
}

export interface OrgFixture {
  label: string;
  orgId: string;
  userId: string;
  otherUserId: string;
  membershipId: string;
  otherMembershipId: string;
  workspaceId: string;
  departmentId: string;
  childDepartmentId: string;
  teamId: string;
  roleId: string;
  permissionId: string;
  grantId: string;
  invitationId: string;
  inviteToken: string;
  inviteHash: string;
  auditId: string;
  outboxId: string;
  idempotencyId: string;
  idempotencyKey: string;
}

/**
 * Creates a whole organization graph as plan_app, under that org's own context
 * (the runtime path for provisioning a tenant). `permissionId` must already exist
 * (global catalogue, written by the migrator).
 */
export async function createOrgFixture(
  appPool: pg.Pool,
  label: string,
  permissionId: string,
): Promise<OrgFixture> {
  const f: OrgFixture = {
    label,
    orgId: randomUUID(),
    userId: randomUUID(),
    otherUserId: randomUUID(),
    membershipId: randomUUID(),
    otherMembershipId: randomUUID(),
    workspaceId: randomUUID(),
    departmentId: randomUUID(),
    childDepartmentId: randomUUID(),
    teamId: randomUUID(),
    roleId: randomUUID(),
    permissionId,
    grantId: randomUUID(),
    invitationId: randomUUID(),
    inviteToken: `token-${randomUUID()}`,
    inviteHash: '',
    auditId: randomUUID(),
    outboxId: randomUUID(),
    idempotencyId: randomUUID(),
    idempotencyKey: `idem-${randomUUID()}`,
  };
  f.inviteHash = sha256(f.inviteToken);

  await inTx(appPool, { orgId: f.orgId, userId: f.userId }, async (c) => {
    for (const [id, email] of [
      [f.userId, `owner-${label}-${f.userId}@${label}.test`],
      [f.otherUserId, `member-${label}-${f.otherUserId}@${label}.test`],
    ] as const) {
      await c.query(
        `INSERT INTO users (id, oidc_issuer, oidc_subject, email, display_name)
         VALUES ($1, 'http://issuer.test', $2, $3, 'Test User')`,
        [id, id, email],
      );
    }
    await c.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)`, [
      f.orgId,
      `Org ${label}`,
      `org-${label}-${f.orgId.slice(0, 8)}`,
    ]);
    await c.query(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'WS')`, [
      f.workspaceId,
      f.orgId,
    ]);
    await c.query(`INSERT INTO departments (id, organization_id, name) VALUES ($1, $2, 'Dept')`, [
      f.departmentId,
      f.orgId,
    ]);
    await c.query(
      `INSERT INTO departments (id, organization_id, parent_id, name) VALUES ($1, $2, $3, 'Child')`,
      [f.childDepartmentId, f.orgId, f.departmentId],
    );
    await c.query(
      `INSERT INTO teams (id, organization_id, department_id, name) VALUES ($1, $2, $3, 'Team')`,
      [f.teamId, f.orgId, f.departmentId],
    );
    await c.query(
      `INSERT INTO memberships (id, organization_id, user_id, department_id) VALUES ($1, $2, $3, $4)`,
      [f.membershipId, f.orgId, f.userId, f.departmentId],
    );
    await c.query(
      `INSERT INTO memberships (id, organization_id, user_id, reports_to_membership_id) VALUES ($1, $2, $3, $4)`,
      [f.otherMembershipId, f.orgId, f.otherUserId, f.membershipId],
    );
    await c.query(
      `INSERT INTO roles (id, organization_id, key, name, is_system) VALUES ($1, $2, 'owner', 'Owner', true)`,
      [f.roleId, f.orgId],
    );
    await c.query(
      `INSERT INTO role_permissions (organization_id, role_id, permission_id) VALUES ($1, $2, $3)`,
      [f.orgId, f.roleId, f.permissionId],
    );
    await c.query(
      `INSERT INTO membership_role_grants (id, organization_id, membership_id, role_id, scope_type)
       VALUES ($1, $2, $3, $4, 'organization')`,
      [f.grantId, f.orgId, f.membershipId, f.roleId],
    );
    await c.query(
      `INSERT INTO invitations (id, organization_id, email, role_id, token_hash, expires_at, invited_by_membership_id)
       VALUES ($1, $2, $3, $4, $5, now() + interval '7 days', $6)`,
      [
        f.invitationId,
        f.orgId,
        `invitee-${label}@${label}.test`,
        f.roleId,
        f.inviteHash,
        f.membershipId,
      ],
    );
    await c.query(
      `INSERT INTO audit_logs (id, organization_id, actor_user_id, operation, resource_type, resource_id)
       VALUES ($1, $2, $3, 'org.created', 'organization', $2)`,
      [f.auditId, f.orgId, f.userId],
    );
    await c.query(
      `INSERT INTO outbox_events (id, organization_id, event_type, resource_id) VALUES ($1, $2, 'org.created', $2)`,
      [f.outboxId, f.orgId],
    );
    await c.query(
      `INSERT INTO idempotency_keys (id, organization_id, key, request_hash, expires_at)
       VALUES ($1, $2, $3, 'h', now() + interval '1 day')`,
      [f.idempotencyId, f.orgId, f.idempotencyKey],
    );
  });
  return f;
}

/** Creates a global catalogue permission as the migrator (plan_app has SELECT only). */
export async function createPermission(migratorPool: pg.Pool): Promise<string> {
  const id = randomUUID();
  await migratorPool.query(
    `INSERT INTO permissions (id, key, description) VALUES ($1, $2, 'test')`,
    [id, `test.perm.${id}`],
  );
  return id;
}
