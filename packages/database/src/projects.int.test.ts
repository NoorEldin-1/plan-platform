import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createOrgFixture,
  createPermission,
  inTx,
  isError,
  makePool,
  probe,
  type OrgFixture,
  type Queryable,
} from './testing/harness.js';
import './testing/provided.js';

// Task 2.1: schema-level guarantees of the projects tables (RLS, grants, constraints, archive read-only).

const urls = inject('pgUrls');
let app: pg.Pool;
let migrator: pg.Pool;
let A: OrgFixture;
let B: OrgFixture;

const TABLES = [
  'projects',
  'project_members',
  'project_phases',
  'milestones',
  'deliverables',
  'project_templates',
] as const;

interface Graph {
  project: string;
  member: string;
  phase: string;
  milestone: string;
  deliverable: string;
  template: string;
}
let GA: Graph;
let GB: Graph;

const code = (r: unknown): string | undefined => (isError(r) ? r.error.code : undefined);
const ctx = (f: OrgFixture) => ({ orgId: f.orgId, userId: f.userId });

async function insertProject(
  c: Queryable,
  f: OrgFixture,
  over: Partial<{ id: string; code: string; status: string; archived: boolean }> = {},
): Promise<string> {
  const id = over.id ?? randomUUID();
  const status = over.status ?? 'draft';
  await c.query(
    `INSERT INTO projects (id, organization_id, code, title, owner_membership_id, start_date, target_date, status, archived_at)
     VALUES ($1, $2, $3, 'Title', $4, '2026-12-14', '2027-03-31', $5::project_status, $6)`,
    [
      id,
      f.orgId,
      over.code ?? `P${Math.floor(1000 + Math.random() * 9000)}`,
      f.membershipId,
      status,
      status === 'archived' ? new Date() : null,
    ],
  );
  return id;
}

async function buildGraph(f: OrgFixture): Promise<Graph> {
  const g: Graph = {
    project: randomUUID(),
    member: randomUUID(),
    phase: randomUUID(),
    milestone: randomUUID(),
    deliverable: randomUUID(),
    template: randomUUID(),
  };
  await inTx(app, ctx(f), async (c) => {
    await insertProject(c, f, { id: g.project, code: `T${f.label.toUpperCase()}1` });
    await c.query(
      `INSERT INTO project_members (id, organization_id, project_id, membership_id, role)
       VALUES ($1, $2, $3, $4, 'manager')`,
      [g.member, f.orgId, g.project, f.membershipId],
    );
    await c.query(
      `INSERT INTO project_phases (id, organization_id, project_id, name, position) VALUES ($1, $2, $3, 'Design', 0)`,
      [g.phase, f.orgId, g.project],
    );
    await c.query(
      `INSERT INTO milestones (id, organization_id, project_id, phase_id, name, due_date)
       VALUES ($1, $2, $3, $4, 'M1', '2027-01-01')`,
      [g.milestone, f.orgId, g.project, g.phase],
    );
    await c.query(
      `INSERT INTO deliverables (id, organization_id, project_id, milestone_id, name) VALUES ($1, $2, $3, $4, 'D1')`,
      [g.deliverable, f.orgId, g.project, g.milestone],
    );
    await c.query(
      `INSERT INTO project_templates (id, organization_id, name, definition) VALUES ($1, $2, 'Tpl', '{}')`,
      [g.template, f.orgId],
    );
  });
  return g;
}

beforeAll(async () => {
  app = makePool(urls.app);
  migrator = makePool(urls.migrator);
  const permissionId = await createPermission(migrator);
  A = await createOrgFixture(app, 'a', permissionId);
  B = await createOrgFixture(app, 'b', permissionId);
  GA = await buildGraph(A);
  GB = await buildGraph(B);
});

afterAll(async () => {
  await app.end();
  await migrator.end();
});

const idOf = (t: (typeof TABLES)[number], g: Graph): string =>
  ({
    projects: g.project,
    project_members: g.member,
    project_phases: g.phase,
    milestones: g.milestone,
    deliverables: g.deliverable,
    project_templates: g.template,
  })[t];

describe('row-level security', () => {
  it.each(TABLES)('%s: RLS is enabled and forced, with a tenant policy', async (table) => {
    const { rows } = await migrator.query(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1 AND relnamespace = 'public'::regnamespace`,
      [table],
    );
    expect(rows[0]).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    const pol = await migrator.query(`SELECT 1 FROM pg_policies WHERE tablename = $1`, [table]);
    expect(pol.rowCount).toBeGreaterThan(0);
  });

  it.each(TABLES)('%s: an organization sees only its own rows', async (table) => {
    const own = await probe(app, ctx(A), `SELECT id FROM ${table}`);
    expect(isError(own)).toBe(false);
    if (isError(own)) return;
    const ids = own.rows.map((r) => r.id);
    expect(ids).toContain(idOf(table, GA));
    expect(ids).not.toContain(idOf(table, GB));
  });

  it.each(TABLES)('%s: a foreign row cannot be read, updated or deleted by id', async (table) => {
    const read = await probe(app, ctx(A), `SELECT id FROM ${table} WHERE id = $1`, [
      idOf(table, GB),
    ]);
    expect(isError(read) ? -1 : read.rowCount).toBe(0);
    const upd = await probe(app, ctx(A), `UPDATE ${table} SET created_at = now() WHERE id = $1`, [
      idOf(table, GB),
    ]);
    expect(isError(upd) ? -1 : upd.rowCount).toBe(0);
    if (table !== 'projects') {
      const del = await probe(app, ctx(A), `DELETE FROM ${table} WHERE id = $1`, [idOf(table, GB)]);
      expect(isError(del) ? -1 : del.rowCount).toBe(0);
    }
  });

  it.each(TABLES)('%s: no tenant context means no rows', async (table) => {
    const res = await probe(app, {}, `SELECT id FROM ${table}`);
    expect(isError(res) ? -1 : res.rowCount).toBe(0);
  });

  it('a project cannot be inserted for another organization (RLS check)', async () => {
    const res = await probe(
      app,
      ctx(A),
      `INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date)
       VALUES ($1, 'XORG', 'x', $2, '2026-12-14', '2026-12-15')`,
      [B.orgId, B.membershipId],
    );
    expect(code(res)).toBe('42501');
  });

  it('a project cannot point at an owner or department of another organization (composite FK)', async () => {
    const owner = await probe(
      app,
      ctx(A),
      `INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date)
       VALUES ($1, 'XOWN', 'x', $2, '2026-12-14', '2026-12-15')`,
      [A.orgId, B.membershipId],
    );
    expect(code(owner)).toBe('23503');
    const dept = await probe(
      app,
      ctx(A),
      `INSERT INTO projects (organization_id, code, title, owner_membership_id, department_id, start_date, target_date)
       VALUES ($1, 'XDEP', 'x', $2, $3, '2026-12-14', '2026-12-15')`,
      [A.orgId, A.membershipId, B.departmentId],
    );
    expect(code(dept)).toBe('23503');
  });
});

describe('grants', () => {
  it('plan_app has no DELETE on projects and no TRUNCATE/REFERENCES/TRIGGER anywhere', async () => {
    for (const table of TABLES) {
      const { rows } = await migrator.query(
        `SELECT privilege_type FROM information_schema.role_table_grants
          WHERE grantee = 'plan_app' AND table_name = $1 ORDER BY privilege_type`,
        [table],
      );
      const privs = rows.map((r) => r.privilege_type as string);
      expect(privs, table).toEqual(
        table === 'projects'
          ? ['INSERT', 'SELECT', 'UPDATE']
          : ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
      );
    }
  });

  it('PUBLIC has no privileges on the new tables', async () => {
    const { rows } = await migrator.query(
      `SELECT table_name FROM information_schema.role_table_grants
        WHERE grantee = 'PUBLIC' AND table_name = ANY($1)`,
      [[...TABLES]],
    );
    expect(rows).toEqual([]);
  });

  it('a project cannot be deleted by the runtime role', async () => {
    const res = await probe(app, ctx(A), `DELETE FROM projects WHERE id = $1`, [GA.project]);
    expect(code(res)).toBe('42501');
  });
});

describe('integrity constraints', () => {
  it('code format is enforced (upper-case, 2-6 chars, starts with a letter)', async () => {
    for (const bad of ['a', 'ab', 'ABCDEFG', '1ABC', 'AB-C']) {
      const res = await probe(
        app,
        ctx(A),
        `INSERT INTO projects (organization_id, owner_membership_id, start_date, target_date, code, title)
         VALUES ($1, $2, '2026-12-14', '2026-12-15', $3, 'x')`,
        [A.orgId, A.membershipId, bad],
      );
      expect(code(res), bad).toBe('23514');
    }
  });

  it('code is unique per organization but reusable across organizations', async () => {
    const dup = await probe(
      app,
      ctx(A),
      `INSERT INTO projects (organization_id, owner_membership_id, start_date, target_date, code, title)
       SELECT organization_id, owner_membership_id, start_date, target_date, code, 'dup' FROM projects WHERE id = $1`,
      [GA.project],
    );
    expect(code(dup)).toBe('23505');
    const sameCodeOtherOrg = await probe(
      app,
      ctx(B),
      `INSERT INTO projects (organization_id, owner_membership_id, start_date, target_date, code, title)
       VALUES ($1, $2, '2026-12-14', '2026-12-15', (SELECT code FROM projects WHERE id = $3 AND organization_id = $1), 'x')`,
      [B.orgId, B.membershipId, GB.project],
    );
    // GB's own code already exists in B: a duplicate inside B is rejected too
    expect(code(sameCodeOtherOrg)).toBe('23505');
    await inTx(app, ctx(B), async (c) => {
      await insertProject(c, B, { code: 'TA1' }); // TA1 is the code org A already uses
    });
  });

  it('target date must not precede the start date', async () => {
    const res = await probe(
      app,
      ctx(A),
      `INSERT INTO projects (organization_id, owner_membership_id, start_date, target_date, code, title)
       VALUES ($1, $2, '2026-12-15', '2026-12-14', 'DATE', 'x')`,
      [A.orgId, A.membershipId],
    );
    expect(code(res)).toBe('23514');
  });

  it('budget needs a currency, a currency needs a budget, and a budget is never negative', async () => {
    const run = (budget: string | null, currency: string | null) =>
      probe(
        app,
        ctx(A),
        `INSERT INTO projects (organization_id, owner_membership_id, start_date, target_date, code, title, budget, currency)
         VALUES ($1, $2, '2026-12-14', '2026-12-15', 'BUD', 'x', $3, $4)`,
        [A.orgId, A.membershipId, budget, currency],
      );
    expect(code(await run('10.00', null))).toBe('23514');
    expect(code(await run(null, 'EGP'))).toBe('23514');
    expect(code(await run('-1.00', 'EGP'))).toBe('23514');
    expect(code(await run('10.00', 'egp'))).toBe('23514');
    expect(isError(await run('1234567890123.45', 'EGP'))).toBe(false);
  });

  it('status and archived_at agree', async () => {
    const res = await probe(
      app,
      ctx(A),
      `INSERT INTO projects (organization_id, owner_membership_id, start_date, target_date, code, title, status)
       VALUES ($1, $2, '2026-12-14', '2026-12-15', 'ARCH', 'x', 'archived')`,
      [A.orgId, A.membershipId],
    );
    expect(code(res)).toBe('23514');
  });

  it('a milestone cannot use a phase of another project, a deliverable not a milestone of another project', async () => {
    const other = randomUUID();
    await inTx(app, ctx(A), (c) => insertProject(c, A, { id: other, code: 'OTH1' }));
    const ms = await probe(
      app,
      ctx(A),
      `INSERT INTO milestones (organization_id, project_id, phase_id, name, due_date)
       VALUES ($1, $2, $3, 'bad', '2027-01-01')`,
      [A.orgId, other, GA.phase],
    );
    expect(code(ms)).toBe('23503');
    const dl = await probe(
      app,
      ctx(A),
      `INSERT INTO deliverables (organization_id, project_id, milestone_id, name) VALUES ($1, $2, $3, 'bad')`,
      [A.orgId, other, GA.milestone],
    );
    expect(code(dl)).toBe('23503');
    const okPhaseless = await probe(
      app,
      ctx(A),
      `INSERT INTO milestones (organization_id, project_id, name, due_date) VALUES ($1, $2, 'ok', '2027-01-01')`,
      [A.orgId, other],
    );
    expect(isError(okPhaseless)).toBe(false);
  });

  it('children cannot reference a project of another organization (composite FK)', async () => {
    const res = await probe(
      app,
      ctx(A),
      `INSERT INTO project_phases (organization_id, project_id, name, position) VALUES ($1, $2, 'x', 0)`,
      [A.orgId, GB.project],
    );
    expect(code(res)).toBe('23503');
  });

  it('a member appears once per project', async () => {
    const res = await probe(
      app,
      ctx(A),
      `INSERT INTO project_members (organization_id, project_id, membership_id) VALUES ($1, $2, $3)`,
      [A.orgId, GA.project, A.membershipId],
    );
    expect(code(res)).toBe('23505');
  });
});

describe('project-scoped grants', () => {
  const grant = (f: OrgFixture, scopeId: string, c: pg.Pool = app) =>
    probe(
      c,
      ctx(f),
      `INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type, scope_id)
       VALUES ($1, $2, $3, 'project', $4)`,
      [f.orgId, f.otherMembershipId, f.roleId, scopeId],
    );

  it('accepts a project of the same organization', async () => {
    expect(isError(await grant(A, GA.project))).toBe(false);
  });

  it('rejects a project that does not exist or lives in another organization', async () => {
    expect(code(await grant(A, randomUUID()))).toBe('23503');
    expect(code(await grant(A, GB.project))).toBe('23503');
  });
});

describe('archive is read-only in the database', () => {
  let archived: Graph;
  beforeAll(async () => {
    archived = {
      project: randomUUID(),
      member: randomUUID(),
      phase: randomUUID(),
      milestone: randomUUID(),
      deliverable: randomUUID(),
      template: randomUUID(),
    };
    await inTx(app, ctx(A), async (c) => {
      await insertProject(c, A, { id: archived.project, code: 'ARC1' });
      await c.query(
        `INSERT INTO project_phases (id, organization_id, project_id, name, position) VALUES ($1, $2, $3, 'P', 0)`,
        [archived.phase, A.orgId, archived.project],
      );
      await c.query(
        `INSERT INTO milestones (id, organization_id, project_id, name, due_date) VALUES ($1, $2, $3, 'M', '2027-01-01')`,
        [archived.milestone, A.orgId, archived.project],
      );
      await c.query(
        `INSERT INTO deliverables (id, organization_id, project_id, name) VALUES ($1, $2, $3, 'D')`,
        [archived.deliverable, A.orgId, archived.project],
      );
      await c.query(
        `INSERT INTO project_members (id, organization_id, project_id, membership_id) VALUES ($1, $2, $3, $4)`,
        [archived.member, A.orgId, archived.project, A.membershipId],
      );
      await c.query(`UPDATE projects SET status = 'archived', archived_at = now() WHERE id = $1`, [
        archived.project,
      ]);
    });
  });

  it('rejects every write on the project row itself', async () => {
    const res = await probe(app, ctx(A), `UPDATE projects SET title = 'changed' WHERE id = $1`, [
      archived.project,
    ]);
    expect(code(res)).toBe('55000');
  });

  it('rejects inserts, updates and deletes on every child table', async () => {
    const attempts: [string, string, unknown[]][] = [
      [
        'phase insert',
        `INSERT INTO project_phases (organization_id, project_id, name, position) VALUES ($1, $2, 'n', 1)`,
        [A.orgId, archived.project],
      ],
      ['phase update', `UPDATE project_phases SET name = 'n' WHERE id = $1`, [archived.phase]],
      ['phase delete', `DELETE FROM project_phases WHERE id = $1`, [archived.phase]],
      [
        'milestone insert',
        `INSERT INTO milestones (organization_id, project_id, name, due_date) VALUES ($1, $2, 'n', '2027-01-01')`,
        [A.orgId, archived.project],
      ],
      ['milestone update', `UPDATE milestones SET name = 'n' WHERE id = $1`, [archived.milestone]],
      ['milestone delete', `DELETE FROM milestones WHERE id = $1`, [archived.milestone]],
      [
        'deliverable insert',
        `INSERT INTO deliverables (organization_id, project_id, name) VALUES ($1, $2, 'n')`,
        [A.orgId, archived.project],
      ],
      [
        'deliverable update',
        `UPDATE deliverables SET name = 'n' WHERE id = $1`,
        [archived.deliverable],
      ],
      ['deliverable delete', `DELETE FROM deliverables WHERE id = $1`, [archived.deliverable]],
      [
        'member insert',
        `INSERT INTO project_members (organization_id, project_id, membership_id) VALUES ($1, $2, $3)`,
        [A.orgId, archived.project, A.otherMembershipId],
      ],
      [
        'member update',
        `UPDATE project_members SET role = 'viewer' WHERE id = $1`,
        [archived.member],
      ],
      ['member delete', `DELETE FROM project_members WHERE id = $1`, [archived.member]],
    ];
    for (const [name, sql, params] of attempts) {
      expect(code(await probe(app, ctx(A), sql, params)), name).toBe('55000');
    }
  });

  it('the owner role (migrator) is bound by the same triggers', async () => {
    const c = await migrator.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.org_id', $1, true)", [A.orgId]);
      await expect(
        c.query(`UPDATE project_phases SET name = 'n' WHERE id = $1`, [archived.phase]),
      ).rejects.toMatchObject({ code: '55000' });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('restoring the project makes it writable again', async () => {
    await inTx(app, ctx(A), async (c) => {
      await c.query(`UPDATE projects SET status = 'active', archived_at = NULL WHERE id = $1`, [
        archived.project,
      ]);
      const r = await c.query(`UPDATE project_phases SET name = 'renamed' WHERE id = $1`, [
        archived.phase,
      ]);
      expect(r.rowCount).toBe(1);
    });
  });

  it('plan_assert_project_writable is callable by the runtime role and by nobody else', async () => {
    const ok = await probe(app, ctx(A), `SELECT plan_assert_project_writable($1, $2)`, [
      A.orgId,
      GA.project,
    ]);
    expect(isError(ok)).toBe(false);
    const { rows } = await migrator.query(
      `SELECT has_function_privilege('public', 'plan_assert_project_writable(uuid, uuid)', 'EXECUTE') AS pub`,
    );
    expect(rows[0]?.pub).toBe(false);
  });
});
