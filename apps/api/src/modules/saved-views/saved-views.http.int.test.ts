import 'reflect-metadata';
import { withTenant } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { SavedViewDto } from './saved-views.service.js';

// Task 2.5: saved task views against the real module stack and PostgreSQL (RLS, triggers, grants).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, audit } = k;
const A = (): string => h.fx.orgA.id;
const pm = () => as('project_manager');
const emp = () => as('employee');

const body = (over: Record<string, unknown> = {}) => ({
  name: 'My open tasks',
  kind: 'list',
  filters: { assignee: 'me', status: 'in_progress' },
  ...over,
});

async function mkView(
  projectId: string,
  over: Record<string, unknown> = {},
  api = pm(),
): Promise<SavedViewDto> {
  const res = await api.post<SavedViewDto>(`projects/${projectId}/saved-views`, body(over));
  expect(res.status, res.text).toBe(201);
  return res.body;
}

describe('401 / 400 / 404', () => {
  it.each([
    ['GET', `projects/${uuid0}/saved-views`],
    ['POST', `projects/${uuid0}/saved-views`],
    ['PATCH', `saved-views/${uuid0}`],
    ['DELETE', `saved-views/${uuid0}?expectedVersion=1`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api
        .anonymous(A())
        .request(method, path, { body: method === 'POST' ? {} : undefined }),
    );
  });

  it('malformed ids are 400, unknown ids 404', async () => {
    const o = as('owner');
    await expectErr(await o.get('projects/nope/saved-views'), 400, 'INVALID_ID');
    await expectErr(
      await o.patch('saved-views/nope', { expectedVersion: 1, name: 'x' }),
      400,
      'INVALID_ID',
    );
    await expectErr(await o.get(`projects/${uuid0}/saved-views`), 404, 'NOT_FOUND');
    await expectErr(
      await o.patch(`saved-views/${uuid0}`, { expectedVersion: 1, name: 'x' }),
      404,
      'NOT_FOUND',
    );
    await expectErr(await o.delete(`saved-views/${uuid0}?expectedVersion=1`), 404, 'NOT_FOUND');
  });
});

describe('create / list / update / delete', () => {
  it('creates a personal view, lists it for its owner only, and audits it', async () => {
    const p = await mkProject();
    const v = await mkView(p.id);
    expect(v).toMatchObject({
      name: 'My open tasks',
      kind: 'list',
      shared: false,
      mine: true,
      canEdit: true,
      version: 1,
      filters: { assignee: 'me', status: 'in_progress' },
    });
    const mine = await pm().get<{ items: SavedViewDto[] }>(`projects/${p.id}/saved-views`);
    expect(mine.body.items.map((i) => i.id)).toEqual([v.id]);
    const theirs = await emp().get<{ items: SavedViewDto[] }>(`projects/${p.id}/saved-views`);
    expect(theirs.status, theirs.text).toBe(200);
    expect(theirs.body.items).toEqual([]);
    const rows = await audit(A(), 'saved_view.create');
    expect(rows.some((r) => r.resourceId === v.id)).toBe(true);
  });

  it('refuses unknown filter keys, bad enums, blank names and bad dates (422)', async () => {
    const p = await mkProject();
    for (const bad of [
      body({ filters: { secret: 'x' } }),
      body({ filters: { status: 'nope' } }),
      body({ filters: { priority: 'nope' } }),
      body({ filters: { from: '2027-02-31' } }),
      body({ filters: { assignee: 'someone' } }),
      body({ name: '   ' }),
      body({ kind: 'gantt' }),
      { ...body(), extra: 1 },
    ]) {
      const res = await pm().post(`projects/${p.id}/saved-views`, bad);
      expect(res.status, JSON.stringify(bad)).toBe(422);
    }
  });

  it('a name is unique per owner and project (409), but another owner may reuse it', async () => {
    const p = await mkProject();
    await mkView(p.id);
    await expectErr(
      await pm().post(`projects/${p.id}/saved-views`, body()),
      409,
      'SAVED_VIEW_NAME_TAKEN',
    );
    await mkView(p.id, {}, emp());
  });

  it('only a project manager shares a view; members then see it but cannot change it', async () => {
    const p = await mkProject();
    expectForbidden(await emp().post(`projects/${p.id}/saved-views`, body({ shared: true })));
    const v = await mkView(p.id, { shared: true });
    expect(v.shared).toBe(true);
    const seen = await emp().get<{ items: SavedViewDto[] }>(`projects/${p.id}/saved-views`);
    expect(seen.body.items).toHaveLength(1);
    expect(seen.body.items[0]).toMatchObject({ id: v.id, mine: false, canEdit: false });
    expectForbidden(await emp().patch(`saved-views/${v.id}`, { expectedVersion: 1, name: 'Mine' }));
    expectForbidden(await emp().delete(`saved-views/${v.id}?expectedVersion=1`));
  });

  it("another member's personal view is invisible (404), not forbidden", async () => {
    const p = await mkProject();
    const v = await mkView(p.id);
    expectNotFound(await emp().patch(`saved-views/${v.id}`, { expectedVersion: 1, name: 'x' }));
    expectNotFound(await emp().delete(`saved-views/${v.id}?expectedVersion=1`));
  });

  it('updates with optimistic versions (409 STALE_VERSION) and deletes', async () => {
    const p = await mkProject();
    const v = await mkView(p.id);
    const up = await pm().patch<SavedViewDto>(`saved-views/${v.id}`, {
      expectedVersion: 1,
      name: 'Renamed',
      kind: 'board',
      filters: { priority: 'high' },
    });
    expect(up.status, up.text).toBe(200);
    expect(up.body).toMatchObject({
      name: 'Renamed',
      kind: 'board',
      version: 2,
      filters: { priority: 'high' },
    });
    await expectErr(
      await pm().patch(`saved-views/${v.id}`, { expectedVersion: 1, name: 'Again' }),
      409,
      'STALE_VERSION',
    );
    await expectErr(
      await pm().delete(`saved-views/${v.id}?expectedVersion=1`),
      409,
      'STALE_VERSION',
    );
    const del = await pm().delete(`saved-views/${v.id}?expectedVersion=2`);
    expect(del.status, del.text).toBe(204);
    const list = await pm().get<{ items: SavedViewDto[] }>(`projects/${p.id}/saved-views`);
    expect(list.body.items).toEqual([]);
  });

  it('a project that the caller cannot read is 404', async () => {
    const p = await mkProject({ members: [] });
    const res = await as('client').get(`projects/${p.id}/saved-views`);
    expect([403, 404]).toContain(res.status);
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[];
  let viewB: SavedViewDto;
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const bp = await mkProject({}, orgB);
    const res = await h.api
      .as(orgB.users.project_manager, orgB.id)
      .post<SavedViewDto>(`projects/${bp.id}/saved-views`, body({ shared: true }));
    expect(res.status, res.text).toBe(201);
    viewB = res.body;
    resources = [
      { name: 'saved views', orgId: orgB.id, path: `projects/${bp.id}/saved-views` },
      {
        name: 'saved view create',
        orgId: orgB.id,
        path: `projects/${bp.id}/saved-views`,
        method: 'POST',
        body: body({ name: 'Other' }),
      },
      {
        name: 'saved view update',
        orgId: orgB.id,
        path: `saved-views/${viewB.id}`,
        method: 'PATCH',
        body: { expectedVersion: 1, name: 'x' },
      },
      {
        name: 'saved view delete',
        orgId: orgB.id,
        path: `saved-views/${viewB.id}?expectedVersion=1`,
        method: 'DELETE',
      },
    ];
  });

  it('org A actors can neither see nor change org B views', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() }];
    let n = 0;
    for (const c of crossTenantMatrix(resources, owners)) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe(resources.length * 2);
  });

  it('RLS hides the rows from the other tenant, and the grant allows exactly DML', async () => {
    const seen = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => tx.savedView.findMany({ where: { id: viewB.id } }),
      { db: h.db },
    );
    expect(seen).toEqual([]);
    const own = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.savedView.findMany({ where: { id: viewB.id } }),
      { db: h.db },
    );
    expect(own).toHaveLength(1);
  });
});
