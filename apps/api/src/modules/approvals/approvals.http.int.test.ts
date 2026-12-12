import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { ActingClient } from '@plan/testing';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import {
  buildWorld,
  def,
  newResourceId,
  outboxOf,
  person,
  stepOf,
  sys,
  type Person,
  type World,
} from './approvals.test-support.js';

// The HTTP surface of the approval engine: status codes of every error path, the authorization matrix
// per persona, and cross-tenant isolation of every endpoint.

let h: OrgAccessHarness;
let A: World;
let B: World;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  A = await buildWorld(h);
  B = await buildWorld(h);
});
afterAll(async () => {
  await h?.close();
});

const as = (w: World, p: Person): ActingClient => h.api.as(p.user, w.orgId);
const errorOf = (body: unknown) =>
  (body as { error: { code: string; message: string; details?: unknown; correlationId: string } })
    .error;
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

async function templateViaHttp(
  w: World,
  definition?: Record<string, unknown>,
  resourceType = `http-${Math.random().toString(36).slice(2, 8)}`,
) {
  const key = `k-${Math.random().toString(36).slice(2, 10)}`;
  const res = await as(w, w.owner).post<{ id: string; key: string }>('approvals/templates', {
    key,
    name: 'HTTP template',
    resourceType,
    definition: definition ?? def(w, [stepOf('a', [person(w.manager.id)])]),
  });
  expect(res.status).toBe(201);
  return { id: res.body.id, key, resourceType };
}

async function requestViaHttp(
  w: World,
  tpl: { id: string; resourceType: string },
  by: Person = w.requester,
) {
  const res = await as(w, by).post<{ id: string; resourceId: string }>('approvals/requests', {
    templateId: tpl.id,
    resourceType: tpl.resourceType,
    resourceId: newResourceId(),
    resourceRevision: 1,
    data: {},
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

describe('happy path over HTTP', () => {
  it('template -> request -> inbox -> decision -> history', async () => {
    const tpl = await templateViaHttp(A);
    const got = await as(A, A.owner).get<{
      id: string;
      latest: { version: number };
      versions: unknown[];
    }>(`approvals/templates/${tpl.id}`);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ id: tpl.id, latest: { version: 1 } });

    const list = await as(A, A.requester).get<{ items: { id: string }[] }>('approvals/templates', {
      query: { resourceType: tpl.resourceType },
    });
    expect(list.status).toBe(200);
    expect(list.body.items.map((t) => t.id)).toEqual([tpl.id]);

    const req = await requestViaHttp(A, tpl);
    const inbox = await as(A, A.manager).get<{
      items: { request: { id: string }; step: { id: string } }[];
    }>('approvals/inbox', { query: { resourceType: tpl.resourceType } });
    expect(inbox.status).toBe(200);
    expect(inbox.body.items.map((i) => i.request.id)).toEqual([req.id]);

    const decided = await as(A, A.manager).post<{
      status: string;
      decisions: { decision: string }[];
    }>(`approvals/requests/${req.id}/decisions`, {
      decision: 'approve',
      resourceRevision: 1,
      stepId: inbox.body.items[0]?.step.id,
    });
    expect(decided.status).toBe(200);
    expect(decided.body).toMatchObject({
      status: 'approved',
      decisions: [{ decision: 'approve' }],
    });

    const mine = await as(A, A.requester).get<{ items: { id: string; status: string }[] }>(
      'approvals/requests',
      { query: { scope: 'mine', status: 'approved', resourceType: tpl.resourceType } },
    );
    expect(mine.body.items.map((r) => r.id)).toEqual([req.id]);
  });

  it('versions, archive, delegations and timers have the documented status codes', async () => {
    const tpl = await templateViaHttp(A);
    const v2 = await as(A, A.owner).post<{ latestVersion: number }>(
      `approvals/templates/${tpl.id}/versions`,
      {
        definition: def(A, [stepOf('b', [person(A.ceo.id)])]),
        expectedLatestVersion: 1,
      },
    );
    expect(v2.status).toBe(201);
    expect(v2.body.latestVersion).toBe(2);
    const arch = await as(A, A.owner).post<{ archivedAt: string | null }>(
      `approvals/templates/${tpl.id}/archive`,
    );
    expect(arch.status).toBe(200);
    expect(arch.body.archivedAt).not.toBeNull();

    const d = await as(A, A.fin1).post<{ id: string; active: boolean }>('approvals/delegations', {
      delegateMembershipId: A.delegate.id,
      endsAt: inAnHour(),
    });
    expect(d.status).toBe(201);
    expect(d.body.active).toBe(true);
    const list = await as(A, A.fin1).get<{ items: { id: string }[] }>('approvals/delegations', {
      query: { activeOnly: 'true' },
    });
    expect(list.body.items.map((x) => x.id)).toContain(d.body.id);
    const rev = await as(A, A.fin1).post<{ active: boolean }>(
      `approvals/delegations/${d.body.id}/revoke`,
    );
    expect(rev.status).toBe(200);
    expect(rev.body.active).toBe(false);
    expect((await as(A, A.fin1).post(`approvals/delegations/${d.body.id}/revoke`)).status).toBe(
      409,
    );

    const timers = await as(A, A.owner).post<{ processed: number }>('approvals/maintenance/timers');
    expect(timers.status).toBe(200);
    expect(timers.body).toEqual({
      processed: expect.any(Number),
      reminders: expect.any(Number),
      escalations: expect.any(Number),
    });
  });

  it('cancel over HTTP', async () => {
    const tpl = await templateViaHttp(A);
    const req = await requestViaHttp(A, tpl);
    const res = await as(A, A.requester).post<{ status: string }>(
      `approvals/requests/${req.id}/cancel`,
      { reason: 'oops' },
    );
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
  });
});

describe('request validation (400 / 401 / 403 / 404 / 409 / 422)', () => {
  it('401 without a token and 403 for an organization the user is not a member of', async () => {
    expect((await h.api.anonymous(A.orgId).get('approvals/inbox')).status).toBe(401);
    expect((await h.api.anonymous(A.orgId).post('approvals/requests', {})).status).toBe(401);
    expect((await h.api.as(A.requester.user, B.orgId).get('approvals/requests')).status).toBe(403);
    expect(
      (await h.api.as(A.requester.user, null).get('approvals/requests')).status,
    ).toBeGreaterThanOrEqual(400);
  });

  it('400 for malformed ids and cursors', async () => {
    const c = as(A, A.owner);
    for (const path of [
      'approvals/templates/not-a-uuid',
      'approvals/requests/123',
      'approvals/delegations/x/revoke',
    ]) {
      const res = path.endsWith('revoke') ? await c.post(path) : await c.get(path);
      expect(res.status, path).toBe(400);
      expect(errorOf(res.body).code).toBe('INVALID_ID');
    }
    expect(
      (
        await c.post('approvals/requests/xyz/decisions', {
          decision: 'approve',
          resourceRevision: 1,
        })
      ).status,
    ).toBe(400);
    expect((await c.post('approvals/requests/xyz/cancel', {})).status).toBe(400);
    expect((await c.get('approvals/requests', { query: { cursor: '!!!' } })).status).toBe(400);
  });

  it('422 with field errors for bad bodies and queries; unknown properties are refused', async () => {
    const tpl = await templateViaHttp(A);
    const r = as(A, A.requester);
    const bad = [
      {},
      { resourceType: 'x' },
      { resourceType: 'x', resourceId: 'nope', resourceRevision: 1 },
      { resourceType: 'x', resourceId: newResourceId(), resourceRevision: 0 },
      { resourceType: 'x', resourceId: newResourceId(), resourceRevision: 1.5 },
      { resourceType: 'x', resourceId: newResourceId(), resourceRevision: 1, extra: true },
      {
        resourceType: 'x',
        resourceId: newResourceId(),
        resourceRevision: 1,
        templateId: tpl.id,
        templateKey: tpl.key,
      },
      {
        resourceType: 'x',
        resourceId: newResourceId(),
        resourceRevision: 1,
        data: { blob: 'x'.repeat(40_000) },
      },
    ];
    for (const body of bad) {
      const res = await r.post('approvals/requests', body);
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(422);
      expect(errorOf(res.body).code).toBe('VALIDATION_FAILED');
    }
    const decide = as(A, A.manager);
    const req = await requestViaHttp(A, tpl);
    for (const body of [
      {},
      { decision: 'maybe', resourceRevision: 1 },
      { decision: 'approve' },
      { decision: 'approve', resourceRevision: 1, onBehalfOf: 'nope' },
      { decision: 'approve', resourceRevision: 1, extra: 1 },
    ]) {
      const res = await decide.post(`approvals/requests/${req.id}/decisions`, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
    expect((await decide.get('approvals/inbox', { query: { limit: '0' } })).status).toBe(422);
    expect((await decide.get('approvals/inbox', { query: { limit: '101' } })).status).toBe(422);
    expect((await decide.get('approvals/inbox', { query: { surprise: '1' } })).status).toBe(422);
    expect(
      (
        await as(A, A.fin1).post('approvals/delegations', {
          delegateMembershipId: 'nope',
          endsAt: 'soon',
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await as(A, A.owner).post('approvals/templates', {
          key: 'Bad Key',
          name: '',
          resourceType: '',
          definition: {},
        })
      ).status,
    ).toBe(422);
  });

  it('422 INVALID_TEMPLATE lists every problem; references must exist in the organization', async () => {
    const o = as(A, A.owner);
    const invalid = await o.post<unknown>('approvals/templates', {
      key: `bad-${Date.now()}`,
      name: 'Bad',
      resourceType: 'bad',
      definition: {
        exceptionOwner: person(A.boss.id),
        steps: [
          stepOf('same', [person(A.manager.id)]),
          stepOf('same', [person(A.manager.id)], { escalation: { escalateAfterHours: 2 } }),
        ],
      },
    });
    expect(invalid.status).toBe(422);
    expect(errorOf(invalid.body).code).toBe('INVALID_TEMPLATE');
    expect(JSON.stringify(errorOf(invalid.body).details)).toContain('duplicate step key');
    expect(JSON.stringify(errorOf(invalid.body).details)).toContain('requires escalateTo');

    const foreignPerson = await o.post<unknown>('approvals/templates', {
      key: `fp-${Date.now()}`,
      name: 'x',
      resourceType: 'x',
      definition: def(A, [stepOf('a', [person(B.manager.id)])]),
    });
    expect(foreignPerson.status).toBe(422);
    expect(errorOf(foreignPerson.body).code).toBe('REFERENCE_INVALID');
    const unknownRole = await o.post<unknown>('approvals/templates', {
      key: `ur-${Date.now()}`,
      name: 'x',
      resourceType: 'x',
      definition: def(A, [stepOf('a', [{ type: 'role', roleKey: 'no-such-role' }])]),
    });
    expect(errorOf(unknownRole.body).code).toBe('REFERENCE_INVALID');
    const foreignOwner = await o.post<unknown>('approvals/templates', {
      key: `fo-${Date.now()}`,
      name: 'x',
      resourceType: 'x',
      definition: {
        exceptionOwner: person(B.boss.id),
        steps: [stepOf('a', [person(A.manager.id)])],
      },
    });
    expect(errorOf(foreignOwner.body).code).toBe('REFERENCE_INVALID');
  });

  it('409 for a duplicate template key and for a stale template version', async () => {
    const tpl = await templateViaHttp(A);
    const dup = await as(A, A.owner).post<unknown>('approvals/templates', {
      key: tpl.key,
      name: 'again',
      resourceType: 'x',
      definition: def(A, [stepOf('a', [person(A.manager.id)])]),
    });
    expect(dup.status).toBe(409);
    expect(errorOf(dup.body).code).toBe('TEMPLATE_KEY_TAKEN');
    const stale = await as(A, A.owner).post<unknown>(`approvals/templates/${tpl.id}/versions`, {
      definition: def(A, [stepOf('b', [person(A.ceo.id)])]),
      expectedLatestVersion: 7,
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body).code).toBe('STALE_VERSION');
    const missing = await as(A, A.owner).post<unknown>(
      `approvals/templates/${newResourceId()}/versions`,
      { definition: def(A, [stepOf('b', [person(A.ceo.id)])]) },
    );
    expect(missing.status).toBe(404);
    expect(errorOf(missing.body).code).toBe('TEMPLATE_NOT_FOUND');
    await as(A, A.owner).post(`approvals/templates/${tpl.id}/archive`);
    const archived = await as(A, A.owner).post<unknown>(`approvals/templates/${tpl.id}/versions`, {
      definition: def(A, [stepOf('b', [person(A.ceo.id)])]),
    });
    expect(errorOf(archived.body).code).toBe('TEMPLATE_ARCHIVED');
    expect(
      (await as(A, A.owner).post(`approvals/templates/${newResourceId()}/archive`)).status,
    ).toBe(404);
  });

  it('concurrent creation of the same template key: one wins, the other gets 409', async () => {
    const key = `race-${Date.now()}`;
    const body = {
      key,
      name: 'Race',
      resourceType: 'race',
      definition: def(A, [stepOf('a', [person(A.manager.id)])]),
    };
    const results = await Promise.all([
      as(A, A.owner).post('approvals/templates', body),
      as(A, A.owner).post('approvals/templates', body),
      as(A, A.owner).post('approvals/templates', body),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('error bodies carry the standard envelope with a correlation id', async () => {
    const res = await as(A, A.owner).get('approvals/requests/' + newResourceId());
    expect(res.status).toBe(404);
    expect(errorOf(res.body)).toMatchObject({
      code: 'NOT_FOUND',
      correlationId: expect.any(String),
    });
    expect(res.headers.get('x-correlation-id')).toBe(errorOf(res.body).correlationId);
  });
});

describe('authorization matrix (deny by default)', () => {
  it.each([
    [
      'owner',
      (w: World) => w.owner,
      {
        tplCreate: 201,
        tplList: 200,
        submit: 201,
        list: 200,
        inbox: 200,
        timers: 200,
        delegations: 200,
      },
    ],
    [
      'requester (approval.request)',
      (w: World) => w.requester,
      {
        tplCreate: 403,
        tplList: 200,
        submit: 201,
        list: 200,
        inbox: 403,
        timers: 403,
        delegations: 403,
      },
    ],
    [
      'approver (decide + read)',
      (w: World) => w.manager,
      {
        tplCreate: 403,
        tplList: 200,
        submit: 403,
        list: 200,
        inbox: 200,
        timers: 403,
        delegations: 200,
      },
    ],
    [
      'reader (approval.read)',
      (w: World) => w.reader,
      {
        tplCreate: 403,
        tplList: 200,
        submit: 403,
        list: 200,
        inbox: 403,
        timers: 403,
        delegations: 403,
      },
    ],
    [
      'nobody (no approval permission)',
      (w: World) => w.nobody,
      {
        tplCreate: 403,
        tplList: 403,
        submit: 403,
        list: 403,
        inbox: 403,
        timers: 403,
        delegations: 403,
      },
    ],
  ] as const)('%s', async (_name, pick, expected) => {
    const p = pick(A);
    const c = as(A, p);
    const tpl = await templateViaHttp(A);
    const checks = {
      tplCreate: (
        await c.post('approvals/templates', {
          key: `m-${Math.random().toString(36).slice(2, 9)}`,
          name: 'm',
          resourceType: `m-${Math.random().toString(36).slice(2, 7)}`,
          definition: def(A, [stepOf('a', [person(A.manager.id)])]),
        })
      ).status,
      tplList: (await c.get('approvals/templates')).status,
      submit: (
        await c.post('approvals/requests', {
          templateId: tpl.id,
          resourceType: tpl.resourceType,
          resourceId: newResourceId(),
          resourceRevision: 1,
        })
      ).status,
      list: (await c.get('approvals/requests')).status,
      inbox: (await c.get('approvals/inbox')).status,
      timers: (await c.post('approvals/maintenance/timers')).status,
      delegations: (await c.get('approvals/delegations')).status,
    };
    expect(checks).toEqual(expected);
  });

  it('every endpoint refuses an organization the caller is not in, and a suspended member', async () => {
    const tpl = await templateViaHttp(A);
    const req = await requestViaHttp(A, tpl);
    const outsider = h.api.as(B.owner.user, A.orgId); // owner of ANOTHER organization, acting in A
    for (const [method, path, body] of [
      ['get', 'approvals/templates', undefined],
      ['get', `approvals/templates/${tpl.id}`, undefined],
      ['post', 'approvals/templates', {}],
      ['get', 'approvals/requests', undefined],
      ['get', `approvals/requests/${req.id}`, undefined],
      [
        'post',
        `approvals/requests/${req.id}/decisions`,
        { decision: 'approve', resourceRevision: 1 },
      ],
      ['post', `approvals/requests/${req.id}/cancel`, {}],
      ['get', 'approvals/inbox', undefined],
      ['get', 'approvals/delegations', undefined],
      ['post', 'approvals/maintenance/timers', undefined],
    ] as const) {
      const res = method === 'get' ? await outsider.get(path) : await outsider.post(path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    const sus = await A.person(['approver', 'requester'], {
      label: 'Suspended',
      status: 'suspended',
    });
    expect((await as(A, sus).get('approvals/inbox')).status).toBe(403);
  });
});

describe('cross-tenant isolation', () => {
  it("another organization never sees, changes or references this one's approvals", async () => {
    const tplA = await templateViaHttp(A);
    const reqA = await requestViaHttp(A, tplA);
    const delA = await as(A, A.fin1).post<{ id: string }>('approvals/delegations', {
      delegateMembershipId: A.delegate.id,
      endsAt: inAnHour(),
    });
    const ownerB = as(B, B.owner);

    expect((await ownerB.get(`approvals/templates/${tplA.id}`)).status).toBe(404);
    expect((await ownerB.get(`approvals/requests/${reqA.id}`)).status).toBe(404);
    expect(
      (
        await ownerB.post(`approvals/requests/${reqA.id}/decisions`, {
          decision: 'approve',
          resourceRevision: 1,
        })
      ).status,
    ).toBe(404);
    expect((await ownerB.post(`approvals/requests/${reqA.id}/cancel`, {})).status).toBe(404);
    expect((await ownerB.post(`approvals/delegations/${delA.body.id}/revoke`)).status).toBe(404);
    expect((await ownerB.post(`approvals/templates/${tplA.id}/archive`)).status).toBe(404);
    expect(
      (
        await ownerB.post(`approvals/templates/${tplA.id}/versions`, {
          definition: def(B, [stepOf('a', [person(B.manager.id)])]),
        })
      ).status,
    ).toBe(404);

    // submitting against A's template, or naming A's people, is refused
    const submit = await ownerB.post<unknown>('approvals/requests', {
      templateId: tplA.id,
      resourceType: tplA.resourceType,
      resourceId: newResourceId(),
      resourceRevision: 1,
    });
    expect(submit.status).toBe(404);
    expect(errorOf(submit.body).code).toBe('TEMPLATE_NOT_FOUND');
    const delegation = await as(B, B.fin1).post<unknown>('approvals/delegations', {
      delegateMembershipId: A.delegate.id,
      endsAt: inAnHour(),
    });
    expect(delegation.status).toBe(422);
    expect(errorOf(delegation.body).code).toBe('DELEGATE_INELIGIBLE');
    const stepRef = await ownerB.post<unknown>('approvals/templates', {
      key: `x-${Date.now()}`,
      name: 'x',
      resourceType: 'x',
      definition: def(B, [stepOf('a', [person(A.manager.id)])]),
    });
    expect(errorOf(stepRef.body).code).toBe('REFERENCE_INVALID');

    // lists contain only the caller's organization
    for (const path of ['approvals/templates', 'approvals/requests', 'approvals/delegations']) {
      const res = await ownerB.get<{ items: { id: string }[] }>(path, {
        query: {
          scope: path.endsWith('requests') ? 'all' : undefined,
          ...(path.endsWith('delegations') ? { scope: 'all' } : {}),
        },
      });
      expect(res.status, path).toBe(200);
      const ids = res.body.items.map((i) => i.id);
      expect(ids).not.toContain(tplA.id);
      expect(ids).not.toContain(reqA.id);
      expect(ids).not.toContain(delA.body.id);
    }
    expect(
      (await as(B, B.manager).get<{ items: unknown[] }>('approvals/inbox')).body.items,
    ).toEqual([]);

    // and the data really is untouched
    const stillPending = await as(A, A.requester).get<{ status: string }>(
      `approvals/requests/${reqA.id}`,
    );
    expect(stillPending.body.status).toBe('pending');
  });

  it('rows of one organization are invisible to the runtime role under another tenant context, and outbox rows keep their organization', async () => {
    const tplA = await templateViaHttp(A);
    const reqA = await requestViaHttp(A, tplA);
    const asB = await sys(h, B.orgId, (tx) =>
      tx.approvalRequest.findMany({ where: { id: reqA.id } }),
    );
    expect(asB).toEqual([]);
    const { withTenant } = await import('@plan/database');
    const appView = await withTenant(
      B.orgId,
      B.owner.userId,
      async (tx) => ({
        requests: await tx.approvalRequest.count({ where: { id: reqA.id } }),
        steps: await tx.approvalRequestStep.count({ where: { requestId: reqA.id } }),
        approvers: await tx.approvalStepApprover.count({ where: { requestId: reqA.id } }),
        decisions: await tx.approvalDecision.count({ where: { requestId: reqA.id } }),
        templates: await tx.approvalTemplate.count({ where: { id: tplA.id } }),
        versions: await tx.approvalTemplateVersion.count({ where: { templateId: tplA.id } }),
        delegations: await tx.approvalDelegation.count({ where: { organizationId: A.orgId } }),
      }),
      { db: h.db },
    );
    expect(appView).toEqual({
      requests: 0,
      steps: 0,
      approvers: 0,
      decisions: 0,
      templates: 0,
      versions: 0,
      delegations: 0,
    });
    const events = await outboxOf(h, A.orgId, reqA.id);
    expect(events.length).toBeGreaterThan(0);
    expect(new Set(events.map((e) => e.organizationId))).toEqual(new Set([A.orgId]));
    expect(await outboxOf(h, B.orgId, reqA.id)).toEqual([]);
  });
});
