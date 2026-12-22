import 'reflect-metadata';
import { withSystem } from '@plan/database';
import { expectForbidden, type ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';

// Delivery procedure (v1.2), task 3: the template library, the editor's draft/publish cycle and role defaults.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface Stage {
  code: string;
  weight: number;
}
interface Definition {
  stages: Stage[];
}
interface Template {
  id: string;
  code: string;
  builtIn: boolean;
  latestVersion: number;
  hasDraft: boolean;
  definition: Definition;
  draft: Definition | null;
  versions: { version: number }[];
}
interface ErrBody {
  error: { code: string; details?: { errors?: string[] } };
}

const ownerA = (): ActingClient => h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
const as = (role: keyof typeof h.fx.orgA.users): ActingClient =>
  h.api.as(h.fx.orgA.users[role], h.fx.orgA.id);

const audit = (operation: string) =>
  withSystem((tx) => tx.auditLog.findMany({ where: { operation } }), {
    db: h.systemDb,
    context: { orgId: h.fx.orgA.id },
  });

async function list(api = ownerA()): Promise<Template[]> {
  const res = await api.get<{ items: Template[] }>('procedure-templates');
  expect(res.status, res.text).toBe(200);
  return res.body.items;
}

async function copyOf(code: string): Promise<Template> {
  const src = (await list()).find((t) => t.code === code)!;
  const res = await ownerA().post<Template>(`procedure-templates/${src.id}/copy`, {});
  expect(res.status, res.text).toBe(201);
  return res.body;
}

describe('procedure templates', () => {
  it('lists the five built-ins', async () => {
    const items = await list();
    expect(items.filter((t) => t.builtIn).map((t) => t.code)).toEqual([
      'MASTER',
      'T1',
      'T2',
      'T3',
      'T4',
    ]);
    expect(items.every((t) => t.latestVersion >= 1)).toBe(true);
  });

  it('members can read the library', async () => {
    expect((await list(as('employee'))).length).toBeGreaterThanOrEqual(5);
  });

  it('copy creates an editable custom template at version 1 and is audited', async () => {
    const c = await copyOf('T2');
    expect(c.builtIn).toBe(false);
    expect(c.code).toMatch(/^C\d+$/);
    expect(c.latestVersion).toBe(1);
    expect(c.definition.stages.find((s) => s.code === 'S1')!.weight).toBe(6);
    expect((await audit('procedure.template.copied')).some((a) => a.resourceId === c.id)).toBe(
      true,
    );
  });

  it('a draft is stored; publishing weights of 99 is refused with WEIGHTS_INVALID', async () => {
    const c = await copyOf('T2');
    const def = structuredClone(c.definition);
    def.stages.find((s) => s.code === 'S1')!.weight = 5;
    const saved = await ownerA().put<Template>(`procedure-templates/${c.id}/draft`, {
      definition: def,
    });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.hasDraft).toBe(true);
    expect(saved.body.draft!.stages.find((s) => s.code === 'S1')!.weight).toBe(5);
    expect((await audit('procedure.template.draft_saved')).some((a) => a.resourceId === c.id)).toBe(
      true,
    );

    const res = await ownerA().post(`procedure-templates/${c.id}/publish`, {});
    expect(res.status, res.text).toBe(422);
    const e = (res.body as ErrBody).error;
    expect(e.code).toBe('WEIGHTS_INVALID');
    expect(e.details?.errors).toContain('weights must sum to 100 (got 99)');
  });

  it('a malformed draft is refused with TEMPLATE_INVALID', async () => {
    const c = await copyOf('T1');
    const res = await ownerA().put(`procedure-templates/${c.id}/draft`, {
      definition: { stages: 'nope' },
    });
    expect(res.status, res.text).toBe(422);
    expect((res.body as ErrBody).error.code).toBe('TEMPLATE_INVALID');
  });

  it('a valid publish creates version 2 and leaves version 1 unchanged', async () => {
    const c = await copyOf('T2');
    const def = structuredClone(c.definition);
    def.stages.find((s) => s.code === 'S1')!.weight = 7;
    def.stages.find((s) => s.code === 'S2')!.weight = 5;
    await ownerA().put(`procedure-templates/${c.id}/draft`, { definition: def });
    const res = await ownerA().post<Template>(`procedure-templates/${c.id}/publish`, {});
    expect(res.status, res.text).toBe(200);
    expect(res.body.latestVersion).toBe(2);
    expect(res.body.hasDraft).toBe(false);
    expect(res.body.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(res.body.definition.stages.find((s) => s.code === 'S1')!.weight).toBe(7);
    const v1 = await withSystem(
      (tx) =>
        tx.procedureTemplateVersion.findFirstOrThrow({ where: { templateId: c.id, version: 1 } }),
      { db: h.systemDb, context: { orgId: h.fx.orgA.id } },
    );
    expect(
      (v1.definition as unknown as Definition).stages.find((s) => s.code === 'S1')!.weight,
    ).toBe(6);
    expect((await audit('procedure.template.published')).some((a) => a.resourceId === c.id)).toBe(
      true,
    );
  });

  it('publishing without a draft is a conflict', async () => {
    const c = await copyOf('T3');
    const res = await ownerA().post(`procedure-templates/${c.id}/publish`, {});
    expect(res.status).toBe(409);
    expect((res.body as ErrBody).error.code).toBe('NO_DRAFT');
  });

  it('without procedure.manage the editor is forbidden', async () => {
    const t = (await list())[0]!;
    expectForbidden(await as('employee').post(`procedure-templates/${t.id}/copy`, {}));
    expectForbidden(
      await as('project_manager').put(`procedure-templates/${t.id}/draft`, {
        definition: t.definition,
      }),
    );
    expectForbidden(await as('employee').post(`procedure-templates/${t.id}/publish`, {}));
  });

  it("another organization's template is not found", async () => {
    const t = (await list())[0]!;
    const res = await h.api
      .as(h.fx.orgB.users.owner, h.fx.orgB.id)
      .get(`procedure-templates/${t.id}`);
    expect(res.status).toBe(404);
  });

  it('with the procedures flag off every route is 404 FEATURE_DISABLED', async () => {
    const off = await ownerA().patch('settings/feature-flags', { flags: { procedures: false } });
    expect(off.status, off.text).toBe(200);
    try {
      for (const res of [
        await ownerA().get('procedure-templates'),
        await ownerA().get('organization/procedure-roles'),
      ]) {
        expect(res.status).toBe(404);
        expect((res.body as ErrBody).error.code).toBe('FEATURE_DISABLED');
      }
    } finally {
      await ownerA().patch('settings/feature-flags', { flags: { procedures: true } });
    }
  });
});

interface Roles {
  roles: {
    role: string;
    membershipId: string | null;
    teamId: string | null;
    label: string | null;
  }[];
}

describe('procedure role defaults', () => {
  it('stores a member or a team per role and returns every role', async () => {
    const res = await ownerA().put<Roles>('organization/procedure-roles', {
      roles: [
        { role: 'tech_lead', membershipId: h.fx.orgA.memberships.team_lead.id },
        { role: 'management', teamId: h.fx.orgA.team.id },
      ],
    });
    expect(res.status, res.text).toBe(200);
    const got = await ownerA().get<Roles>('organization/procedure-roles');
    expect(got.body.roles.map((r) => r.role)).toEqual([
      'project_owner',
      'tech_lead',
      'qa',
      'marketing',
      'management',
      'checklist',
    ]);
    expect(got.body.roles.find((r) => r.role === 'tech_lead')!.membershipId).toBe(
      h.fx.orgA.memberships.team_lead.id,
    );
    expect(got.body.roles.find((r) => r.role === 'management')!.teamId).toBe(h.fx.orgA.team.id);
    expect((await audit('procedure.roles.updated')).length).toBeGreaterThan(0);
  });

  it('refuses a member of another organization (404)', async () => {
    const res = await ownerA().put('organization/procedure-roles', {
      roles: [{ role: 'qa', membershipId: h.fx.orgB.memberships.team_lead.id }],
    });
    expect(res.status, res.text).toBe(404);
  });

  it('refuses both a member and a team for one role (422)', async () => {
    const res = await ownerA().put('organization/procedure-roles', {
      roles: [
        { role: 'qa', membershipId: h.fx.orgA.memberships.team_lead.id, teamId: h.fx.orgA.team.id },
      ],
    });
    expect(res.status).toBe(422);
  });

  it('needs procedure.manage to change', async () => {
    expectForbidden(await as('project_manager').put('organization/procedure-roles', { roles: [] }));
  });
});
