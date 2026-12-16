import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit } from '../sprints/planning.test-support.js';

// Project-scoped roles (for example Project manager) can only be granted on a project, so Manage roles must
// accept a project as the scope; before, the role could not be given to anyone from the interface.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const k = makeKit(() => h);

describe('granting a role on one project', () => {
  it('an owner grants Project manager on a project, and can revoke it', async () => {
    const p = await k.mkProject({ title: 'Grant target' });
    const fx = h.fx.orgA;
    const owner = h.api.as(fx.users.owner, fx.id);
    const url = `memberships/${fx.memberships.employee.id}/grants`;

    const onDept = await owner.post(url, {
      roleId: fx.roles.project_manager.id,
      scopeType: 'department',
      scopeId: fx.department.id,
    });
    expect(onDept.status).toBe(403); // a project role is never granted on a whole department

    const granted = await owner.post<{ id: string; scopeType: string; scopeId: string }>(url, {
      roleId: fx.roles.project_manager.id,
      scopeType: 'project',
      scopeId: p.id,
    });
    expect(granted.status, granted.text).toBe(201);
    expect(granted.body).toMatchObject({ scopeType: 'project', scopeId: p.id });

    expect((await owner.delete(`${url}/${granted.body.id}`)).status).toBe(204);
  });

  it('refuses a project that does not exist (422)', async () => {
    const fx = h.fx.orgA;
    const res = await h.api
      .as(fx.users.owner, fx.id)
      .post(`memberships/${fx.memberships.employee.id}/grants`, {
        roleId: fx.roles.project_manager.id,
        scopeType: 'project',
        scopeId: '00000000-0000-4000-8000-000000000000',
      });
    expect(res.status).toBe(422);
  });
});
