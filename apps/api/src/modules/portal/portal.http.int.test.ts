import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, Reflector } from '@nestjs/core';
import { ModulesContainer } from '@nestjs/core/injector/modules-container';
import { withSystem, withTenant, type Tx } from '@plan/database';
import { finalKey } from '@plan/storage';
import { expectUnauthorized, type ActingClient, type UserHandle } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ACCESS_MODE_KEY, PORTAL_ROUTE_KEY } from '../../auth/decorators.js';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0, type Project } from '../sprints/planning.test-support.js';
import type {
  ClientAccessOverviewDto,
  ClientGrantDto,
  ClientShareDto,
} from './portal-access.service.js';
import type {
  PortalApprovalItemDto,
  PortalProjectDto,
  PortalProjectSummaryDto,
} from './portal.service.js';

// Task 3.11: the client portal on the real module stack and a real PostgreSQL (RLS enforced). The suite's job is
// the negative space: a client sees NOTHING that was not explicitly shared, and nothing at all once the access ends.

let h: OrgAccessHarness;
beforeAll(async () => {
  // Presigned download URLs are computed locally; no object store has to run for this suite.
  Object.assign(process.env, {
    S3_ENDPOINT: 'http://127.0.0.1:9',
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'portal-test',
    S3_ACCESS_KEY: 'test-access',
    S3_SECRET_KEY: 'test-secret',
    S3_SIGNED_URL_TTL_SECONDS: '60',
  });
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const k = makeKit(() => h);
const { as, expectErr, mkProject, audit } = k;
const A = (): string => h.fx.orgA.id;
const B = (): string => h.fx.orgB.id;
const pm = (): ActingClient => as('project_manager');
const owner = (): ActingClient => as('owner');

interface Client {
  user: UserHandle;
  membershipId: string;
  api: ActingClient;
}
let seq = 0;
async function mkClient(label = 'Client', o = h.fx.orgA): Promise<Client> {
  const n = ++seq;
  const user = await h.factories.user({
    issuer: h.issuer.issuer,
    displayName: `${label} ${n}`,
    email: `${label.toLowerCase()}${n}-${Date.now()}@clients.test`,
  });
  const membership = await h.factories.membership(o.id, user.id, {});
  await h.factories.grantRole(o.id, membership.id, o.roles.client.id, { type: 'organization' });
  return { user, membershipId: membership.id, api: h.api.as(user, o.id) };
}

/** A client whose only client role on record is revoked: the access grant itself must keep them a client. */
async function mkFormerClient(): Promise<Client> {
  const n = ++seq;
  const user = await h.factories.user({
    issuer: h.issuer.issuer,
    displayName: `Former ${n}`,
    email: `former${n}-${Date.now()}@clients.test`,
  });
  const membership = await h.factories.membership(A(), user.id, {});
  await h.factories.grantRole(
    A(),
    membership.id,
    h.fx.orgA.roles.client.id,
    { type: 'organization' },
    { revokedAt: new Date() },
  );
  return { user, membershipId: membership.id, api: h.api.as(user, A()) };
}

const inOrg = <T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  withSystem(fn, { db: h.systemDb, context: { orgId } });

const say = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function mkMilestone(projectId: string, name: string): Promise<string> {
  const res = await owner().post<{ id: string }>(`projects/${projectId}/milestones`, {
    name,
    dueDate: '2027-01-15',
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}
async function mkDeliverable(
  projectId: string,
  name: string,
  milestoneId: string | null = null,
): Promise<string> {
  const res = await owner().post<{ id: string }>(`projects/${projectId}/deliverables`, {
    name,
    milestoneId,
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}
async function mkComment(projectId: string, text: string): Promise<string> {
  const res = await owner().post<{ id: string }>('comments', {
    resourceType: 'project',
    resourceId: projectId,
    body: say(text),
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}
/** Fixture-only: a finished upload (scan verdict included) without the object store. */
async function mkVersion(
  deliverableId: string,
  versionNo: number,
  status: 'clean' | 'uploaded' = 'clean',
): Promise<{ id: string; fileName: string }> {
  return inOrg(A(), async (tx) => {
    const file = await tx.storedFile.create({
      data: {
        organizationId: A(),
        uploadedByMembershipId: h.fx.orgA.memberships.project_manager.id,
        resourceType: 'deliverable',
        resourceId: deliverableId,
        fileName: `deliverable-v${versionNo}-${deliverableId.slice(0, 6)}.pdf`,
        declaredMime: 'application/pdf',
        detectedMime: 'application/pdf',
        sizeBytes: BigInt(1000 + versionNo),
        sha256: 'a'.repeat(64),
        storageKey: `test/${randomUUID()}`,
        status,
        expiresAt: new Date(Date.now() + 3_600_000),
        completedAt: new Date(),
        ...(status === 'clean' ? { scannedAt: new Date() } : {}),
      },
    });
    await tx.deliverableVersion.create({
      data: {
        organizationId: A(),
        deliverableId,
        versionNo,
        fileId: file.id,
        createdByMembershipId: h.fx.orgA.memberships.project_manager.id,
      },
    });
    return { id: file.id, fileName: file.fileName };
  });
}

const grant = (p: { id: string }, c: Client, body: Record<string, unknown> = {}) =>
  pm().post<ClientGrantDto>(`projects/${p.id}/client-access/grants`, {
    membershipId: c.membershipId,
    ...body,
  });
async function mustGrant(p: { id: string }, c: Client): Promise<ClientGrantDto> {
  const res = await grant(p, c);
  expect(res.status, res.text).toBe(201);
  return res.body;
}
const share = (
  p: { id: string },
  resourceType: string,
  resourceId: string,
  revision?: number,
  to: Client[] = [],
) =>
  pm().put<ClientShareDto>(`projects/${p.id}/client-access/shares`, {
    resourceType,
    resourceId,
    ...(revision !== undefined ? { revision } : {}),
    ...(to.length > 0 ? { audience: 'named', membershipIds: to.map((c) => c.membershipId) } : {}),
  });
async function mustShare(
  p: { id: string },
  resourceType: string,
  resourceId: string,
  revision?: number,
  to: Client[] = [],
): Promise<ClientShareDto> {
  const res = await share(p, resourceType, resourceId, revision, to);
  expect(res.status, res.text).toBe(200);
  return res.body;
}
const view = (c: Client, p: { id: string }) =>
  c.api.get<PortalProjectDto>(`portal/projects/${p.id}`);
const overview = async (p: { id: string }): Promise<ClientAccessOverviewDto> =>
  (await pm().get<ClientAccessOverviewDto>(`projects/${p.id}/client-access`)).body;

/** One project with a mix of shared and secret things, and one client holding access to it. */
async function scenario() {
  const p = await mkProject({ title: 'Portal project', objective: 'SECRET-OBJECTIVE' });
  const client = await mkClient();
  await mustGrant(p, client);
  const m1 = await mkMilestone(p.id, 'Shared milestone');
  const m2 = await mkMilestone(p.id, 'SECRET-MILESTONE');
  const d1 = await mkDeliverable(p.id, 'Shared deliverable', m1);
  const d2 = await mkDeliverable(p.id, 'SECRET-DELIVERABLE');
  const d3 = await mkDeliverable(p.id, 'Shared under a secret milestone', m2);
  const v = {
    d1: [await mkVersion(d1, 1), await mkVersion(d1, 2), await mkVersion(d1, 3)] as const,
    d2: [await mkVersion(d2, 1)] as const,
    d3: [await mkVersion(d3, 1)] as const,
  };
  const c1 = await mkComment(p.id, 'A shared note');
  const c2 = await mkComment(p.id, 'SECRET-COMMENT');
  return { p, client, m1, m2, d1, d2, d3, v, c1, c2 };
}

describe('401 / 400 / 403 / 404', () => {
  it.each([
    ['GET', 'portal/projects'],
    ['GET', `portal/projects/${uuid0}`],
    ['GET', `portal/projects/${uuid0}/deliverables/${uuid0}/download`],
    ['GET', 'portal/approvals'],
    ['POST', `portal/approvals/${uuid0}/decisions`],
    ['GET', `projects/${uuid0}/client-access`],
    ['POST', `projects/${uuid0}/client-access/grants`],
    ['DELETE', `projects/${uuid0}/client-access/grants/${uuid0}`],
    ['PUT', `projects/${uuid0}/client-access/shares`],
    ['DELETE', `projects/${uuid0}/client-access/shares/${uuid0}`],
    ['POST', `projects/${uuid0}/client-access/approvals`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids 404, bad bodies 422', async () => {
    const p = await mkProject();
    const c = await mkClient();
    await expectErr(await owner().get('projects/nope/client-access'), 400, 'INVALID_ID');
    await expectErr(await c.api.get('portal/projects/nope'), 400, 'INVALID_ID');
    await expectErr(
      await c.api.post('portal/approvals/nope/decisions', {
        decision: 'approve',
        resourceRevision: 1,
      }),
      400,
      'INVALID_ID',
    );
    await expectErr(await owner().get(`projects/${uuid0}/client-access`), 404, 'NOT_FOUND');
    await expectErr(await c.api.get(`portal/projects/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(
      await c.api.post(`portal/approvals/${uuid0}/decisions`, {
        decision: 'approve',
        resourceRevision: 1,
      }),
      404,
      'NOT_FOUND',
    );
    await expectErr(
      await owner().post(`projects/${p.id}/client-access/grants`, {}),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await owner().put(`projects/${p.id}/client-access/shares`, {
        resourceType: 'task',
        resourceId: uuid0,
      }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await c.api.post(`portal/approvals/${uuid0}/decisions`, { decision: 'approve' }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('managing access needs client.manage_access on the project (403), not just reading it', async () => {
    const p = await mkProject();
    for (const role of ['employee', 'team_lead', 'publisher']) {
      const api = as(role);
      await expectErr(await api.get(`projects/${p.id}/client-access`), 403, 'FORBIDDEN');
      await expectErr(
        await api.post(`projects/${p.id}/client-access/grants`, { membershipId: uuid0 }),
        403,
        'FORBIDDEN',
      );
      await expectErr(
        await api.put(`projects/${p.id}/client-access/shares`, {
          resourceType: 'milestone',
          resourceId: uuid0,
        }),
        403,
        'FORBIDDEN',
      );
    }
  });
});

describe('a client can reach the portal and nothing else', () => {
  /** Every controller route of the real app, from its decorators (nothing hand-listed that could go stale). */
  function routes() {
    const discovery = new DiscoveryService(h.app.get(ModulesContainer));
    const reflector = new Reflector();
    const out: { method: string; path: string; mode: unknown; portal: boolean }[] = [];
    const first = (v: string | string[] | undefined): string =>
      Array.isArray(v) ? v[0]! : (v ?? '');
    for (const wrapper of discovery.getControllers()) {
      const instance = wrapper.instance as object | undefined;
      if (!instance) continue;
      const ctor = instance.constructor;
      const base = Reflect.getMetadata(PATH_METADATA, ctor) as string | string[] | undefined;
      const proto = Object.getPrototypeOf(instance) as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (typeof handler !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
        if (method === undefined) continue;
        const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        const path = [first(base), first(sub)].filter(Boolean).join('/').replace(/\/+/g, '/');
        out.push({
          method: RequestMethod[method]!,
          path: path.replace(/:[A-Za-z]+/g, uuid0).replace(/^\/+/, ''),
          mode: reflector.getAllAndOverride(ACCESS_MODE_KEY, [handler, ctor]),
          portal: reflector.getAllAndOverride<boolean>(PORTAL_ROUTE_KEY, [handler, ctor]) === true,
        });
      }
    }
    return out;
  }

  it('EVERY internal route refuses a client account (PORTAL_ONLY), whatever it is called with', async () => {
    const c = await mkClient();
    const p = await mkProject();
    await mustGrant(p, c); // even with portal access to a project
    const internal = routes().filter((r) => !r.portal && r.mode === undefined);
    expect(internal.length).toBeGreaterThan(100); // the enumeration is not vacuous
    const failures: string[] = [];
    for (const r of internal) {
      const res = await c.api.request(r.method, r.path, {
        ...(r.method === 'GET' || r.method === 'DELETE' ? {} : { body: {} }),
      });
      const code = (res.body as { error?: { code?: string } } | undefined)?.error?.code;
      if (res.status !== 403 || code !== 'PORTAL_ONLY') {
        failures.push(`${r.method} /${r.path} -> ${res.status} ${code ?? ''}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('the portal routes are refused to staff accounts (STAFF_ONLY)', async () => {
    const portal = routes().filter((r) => r.portal);
    expect(portal.length).toBeGreaterThanOrEqual(5);
    for (const r of portal) {
      const res = await owner().request(r.method, r.path, {
        ...(r.method === 'GET' ? {} : { body: {} }),
      });
      expect(res.status, `${r.method} ${r.path}`).toBe(403);
      expect((res.body as { error: { code: string } }).error.code).toBe('STAFF_ONLY');
    }
  });

  it('a client with NO remaining access is still a client: every internal route stays PORTAL_ONLY', async () => {
    const c = await mkFormerClient();
    const p = await mkProject();
    const g = await mustGrant(p, c);
    expect((await pm().delete(`projects/${p.id}/client-access/grants/${g.id}`)).status).toBe(204);
    // zero active project grants now; the principal must not flip to internal
    const active = await inOrg(A(), (tx) =>
      tx.membershipRoleGrant.count({
        where: { membershipId: c.membershipId, revokedAt: null, scopeType: 'project' },
      }),
    );
    expect(active).toBe(0);

    const internal = routes().filter((r) => !r.portal && r.mode === undefined);
    const failures: string[] = [];
    for (const r of internal) {
      const res = await c.api.request(r.method, r.path, {
        ...(r.method === 'GET' || r.method === 'DELETE' ? {} : { body: {} }),
      });
      const code = (res.body as { error?: { code?: string } } | undefined)?.error?.code;
      if (res.status !== 403 || code !== 'PORTAL_ONLY') {
        failures.push(`${r.method} /${r.path} -> ${res.status} ${code ?? ''}`);
      }
    }
    expect(failures).toEqual([]);
    // the routes that skip the permission check are closed to a client too
    for (const path of [
      'notifications',
      `organizations/${A()}`,
      `organizations/${A()}/invitations`,
    ]) {
      const res = await c.api.get(path);
      expect(res.status, path).toBe(403);
      expect((res.body as { error: { code: string } }).error.code, path).toBe('PORTAL_ONLY');
    }
    // and the portal shows them nothing
    const list = await c.api.get<{ items: PortalProjectSummaryDto[] }>('portal/projects');
    expect(list.body.items).toEqual([]);
    await expectErr(await view(c, p), 404, 'NOT_FOUND');
  });
});

describe('granting and revoking access', () => {
  it('invites a client by e-mail: accepting opens the portal on that project only', async () => {
    const p = await mkProject({ title: 'Invited client project' });
    const other = await mkProject({ title: 'Not for the invited client' });
    const email = `invited-${Date.now()}@clients.test`;
    const sent = await pm().post<{ inviteLink: string; role: { key: string } }>(
      `projects/${p.id}/client-access/invitations`,
      { email: `  ${email.toUpperCase()} ` },
    );
    expect(sent.status, sent.text).toBe(201);
    const token = sent.body.inviteLink.split('/invites/')[1]!;

    const user = await h.factories.user({ issuer: h.issuer.issuer, displayName: 'Invited', email });
    const verified = { claims: { email_verified: true } };
    const accepted = await h.api.as(user, null, verified).post(`invites/${token}/accept`);
    expect(accepted.status, accepted.text).toBe(200);

    const api = h.api.as(user, A(), verified);
    const list = await api.get<{ items: PortalProjectSummaryDto[] }>('portal/projects');
    expect(list.status, list.text).toBe(200);
    expect(list.body.items.map((i) => i.id)).toEqual([p.id]);
    expect((await api.get(`portal/projects/${other.id}`)).status).toBe(404);
    expect((await api.get(`projects/${p.id}`)).status).toBe(403); // a client never reaches the staff API
    expect((await overview(p)).grants.map((g) => g.email)).toContain(email);
  });

  it('only people who manage client access on the project can invite a client', async () => {
    const p = await mkProject({ title: 'Guarded client invites' });
    const res = await as('employee').post(`projects/${p.id}/client-access/invitations`, {
      email: `nope-${Date.now()}@clients.test`,
    });
    expect(res.status).toBe(403);
  });

  it('only a client account can be granted; staff, strangers and other organizations cannot', async () => {
    const p = await mkProject();
    const c = await mkClient();
    const staff = h.fx.orgA.memberships.employee;
    await expectErr(
      await pm().post(`projects/${p.id}/client-access/grants`, { membershipId: staff.id }),
      422,
      'NOT_A_CLIENT',
    );
    await expectErr(
      await pm().post(`projects/${p.id}/client-access/grants`, { membershipId: uuid0 }),
      404,
      'NOT_FOUND',
    );
    const other = await mkClient('Other', h.fx.orgB);
    await expectErr(
      await pm().post(`projects/${p.id}/client-access/grants`, {
        membershipId: other.membershipId,
      }),
      404,
      'NOT_FOUND',
    );
    // another organization's manager cannot see or change this project's access at all
    const bOwner = h.api.as(h.fx.orgB.users.owner, B());
    await expectErr(await bOwner.get(`projects/${p.id}/client-access`), 404, 'NOT_FOUND');
    await expectErr(
      await bOwner.post(`projects/${p.id}/client-access/grants`, { membershipId: c.membershipId }),
      404,
      'NOT_FOUND',
    );
  });

  it('grants once per project; the access is listed, audited, and gives the client a role grant', async () => {
    const p = await mkProject();
    const c = await mkClient();
    const first = await mustGrant(p, c);
    expect(first.membershipId).toBe(c.membershipId);
    await expectErr(await grant(p, c), 409, 'ALREADY_GRANTED');
    const ov = await overview(p);
    expect(ov.grants.map((g) => g.id)).toEqual([first.id]);
    expect(ov.eligibleClients.map((e) => e.membershipId)).not.toContain(c.membershipId);
    expect((await audit(A(), 'client.access.grant')).some((a) => a.resourceId === first.id)).toBe(
      true,
    );
    const roleGrants = await inOrg(A(), (tx) =>
      tx.membershipRoleGrant.findMany({
        where: {
          membershipId: c.membershipId,
          scopeType: 'project',
          scopeId: p.id,
          revokedAt: null,
        },
      }),
    );
    expect(roleGrants).toHaveLength(1);
  });

  it('revoking takes effect on the very next request, everywhere, and is final', async () => {
    const s = await scenario();
    await mustShare(s.p, 'milestone', s.m1);
    await mustShare(s.p, 'deliverable', s.d1);
    const ok = await view(s.client, s.p);
    expect(ok.status, ok.text).toBe(200);
    expect(
      (await s.client.api.get(`portal/projects/${s.p.id}/deliverables/${s.d1}/download`)).status,
    ).toBe(200);

    const grantId = (await overview(s.p)).grants[0]!.id;
    expect((await pm().delete(`projects/${s.p.id}/client-access/grants/${grantId}`)).status).toBe(
      204,
    );

    await expectErr(await view(s.client, s.p), 404, 'NOT_FOUND');
    await expectErr(
      await s.client.api.get(`portal/projects/${s.p.id}/deliverables/${s.d1}/download`),
      404,
      'NOT_FOUND',
    );
    const list = await s.client.api.get<{ items: PortalProjectSummaryDto[] }>('portal/projects');
    expect(list.body.items).toEqual([]);
    await expectErr(
      await pm().delete(`projects/${s.p.id}/client-access/grants/${grantId}`),
      409,
      'GRANT_NOT_ACTIVE',
    );
    // the project role grant created with the access is gone as well
    const left = await inOrg(A(), (tx) =>
      tx.membershipRoleGrant.count({
        where: {
          membershipId: s.client.membershipId,
          scopeType: 'project',
          scopeId: s.p.id,
          revokedAt: null,
        },
      }),
    );
    expect(left).toBe(0);
    expect((await audit(A(), 'client.access.revoke')).some((a) => a.resourceId === grantId)).toBe(
      true,
    );
    // re-granting works and brings the same shares back
    await mustGrant(s.p, s.client);
    expect((await view(s.client, s.p)).status).toBe(200);
  });

  it('an expired access is no access', async () => {
    const s = await scenario();
    await mustShare(s.p, 'milestone', s.m1);
    const g = (await overview(s.p)).grants[0]!;
    expect((await view(s.client, s.p)).status).toBe(200);
    await inOrg(A(), (tx) =>
      tx.clientAccessGrant.updateMany({
        where: { id: g.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      }),
    );
    await expectErr(await view(s.client, s.p), 404, 'NOT_FOUND');
  });

  it('a suspended client membership is refused before anything is read', async () => {
    const s = await scenario();
    await inOrg(A(), (tx) =>
      tx.membership.update({ where: { id: s.client.membershipId }, data: { status: 'suspended' } }),
    );
    const res = await view(s.client, s.p);
    expect(res.status).toBe(403);
  });
});

describe('a client sees nothing that is not shared', () => {
  it('with access but no shares the project is an empty shell, with no staff-side facts', async () => {
    const s = await scenario();
    const res = await view(s.client, s.p);
    expect(res.status, res.text).toBe(200);
    expect(res.body.milestones).toEqual([]);
    expect(res.body.deliverables).toEqual([]);
    expect(res.body.comments).toEqual([]);
    expect(Object.keys(res.body.project).sort()).toEqual([
      'id',
      'startDate',
      'status',
      'targetDate',
      'title',
      'titleAr',
    ]);
    expect(res.text).not.toContain('SECRET');
    expect(res.text).not.toContain(h.fx.orgA.memberships.project_manager.id);
  });

  it('shows exactly the shared milestones, deliverable revisions and comments', async () => {
    const s = await scenario();
    await mustShare(s.p, 'milestone', s.m1);
    await mustShare(s.p, 'deliverable', s.d1, 2); // not the latest revision
    await mustShare(s.p, 'deliverable', s.d3);
    await mustShare(s.p, 'comment', s.c1);
    const res = await view(s.client, s.p);
    expect(res.body.milestones.map((m) => m.id)).toEqual([s.m1]);
    expect(res.body.deliverables.map((d) => d.id).sort()).toEqual([s.d1, s.d3].sort());
    expect(res.body.comments.map((c) => c.id)).toEqual([s.c1]);
    expect(res.body.comments[0]!.text).toBe('A shared note');
    const d1 = res.body.deliverables.find((d) => d.id === s.d1)!;
    expect(d1.revision).toBe(2);
    expect(d1.file?.name).toBe(s.v.d1[1].fileName);
    expect(d1.milestoneId).toBe(s.m1);
    // a deliverable of an UNSHARED milestone does not reveal that milestone
    expect(res.body.deliverables.find((d) => d.id === s.d3)!.milestoneId).toBeNull();
    for (const secret of ['SECRET', s.m2, s.d2, s.c2, s.v.d1[2].fileName, s.v.d1[0].fileName]) {
      expect(res.text, `leaks ${secret}`).not.toContain(secret);
    }
  });

  it('sharing is per item: milestones, deliverables and comments never pull each other in', async () => {
    const s = await scenario();
    await mustShare(s.p, 'deliverable', s.d1);
    let res = await view(s.client, s.p);
    expect(res.body.milestones).toEqual([]); // d1 sits under m1, which is not shared
    expect(res.body.comments).toEqual([]);
    await mustShare(s.p, 'comment', s.c2);
    res = await view(s.client, s.p);
    expect(res.body.comments.map((c) => c.id)).toEqual([s.c2]);
    expect(res.body.deliverables.map((d) => d.id)).toEqual([s.d1]);
  });

  it('a deleted comment disappears even while its share is still on record', async () => {
    const s = await scenario();
    await mustShare(s.p, 'comment', s.c1);
    await inOrg(A(), (tx) =>
      tx.comment.updateMany({ where: { id: s.c1 }, data: { deletedAt: new Date() } }),
    );
    expect((await view(s.client, s.p)).body.comments).toEqual([]);
  });

  it('unsharing hides it at once; re-sharing another revision moves what the client sees', async () => {
    const s = await scenario();
    const m = await mustShare(s.p, 'milestone', s.m1);
    const first = await mustShare(s.p, 'deliverable', s.d1, 1);
    expect((await view(s.client, s.p)).body.deliverables[0]!.revision).toBe(1);
    const again = await mustShare(s.p, 'deliverable', s.d1, 1);
    expect(again.id).toBe(first.id); // idempotent
    const moved = await mustShare(s.p, 'deliverable', s.d1, 3);
    expect(moved.id).not.toBe(first.id);
    expect((await view(s.client, s.p)).body.deliverables[0]!.revision).toBe(3);
    const ov = await overview(s.p);
    expect(ov.deliverables.find((d) => d.id === s.d1)!.share?.revision).toBe(3);

    expect((await pm().delete(`projects/${s.p.id}/client-access/shares/${m.id}`)).status).toBe(204);
    expect((await view(s.client, s.p)).body.milestones).toEqual([]);
    await expectErr(
      await pm().delete(`projects/${s.p.id}/client-access/shares/${m.id}`),
      409,
      'SHARE_NOT_ACTIVE',
    );
    expect((await audit(A(), 'client.share.create')).length).toBeGreaterThan(0);
    expect((await audit(A(), 'client.share.remove')).length).toBeGreaterThan(0);
  });

  it('a client holding access to project A sees nothing of project B, shared or not', async () => {
    const a = await scenario();
    const bProject = await mkProject({ title: 'Other project' });
    const bMilestone = await mkMilestone(bProject.id, 'Other shared milestone');
    const bDeliverable = await mkDeliverable(bProject.id, 'Other deliverable');
    await mkVersion(bDeliverable, 1);
    await mustShare(bProject, 'milestone', bMilestone);
    await mustShare(bProject, 'deliverable', bDeliverable);

    await expectErr(await view(a.client, bProject), 404, 'NOT_FOUND');
    await expectErr(
      await a.client.api.get(
        `portal/projects/${bProject.id}/deliverables/${bDeliverable}/download`,
      ),
      404,
      'NOT_FOUND',
    );
    // ... and a deliverable id of B asked through A's project id is no way in either
    await expectErr(
      await a.client.api.get(`portal/projects/${a.p.id}/deliverables/${bDeliverable}/download`),
      404,
      'NOT_FOUND',
    );
    const list = await a.client.api.get<{ items: PortalProjectSummaryDto[] }>('portal/projects');
    expect(list.body.items.map((i) => i.id)).toEqual([a.p.id]);
  });

  it('another client of the same organization sees nothing of this project', async () => {
    const s = await scenario();
    await mustShare(s.p, 'milestone', s.m1);
    const stranger = await mkClient('Stranger');
    await expectErr(await view(stranger, s.p), 404, 'NOT_FOUND');
    expect((await stranger.api.get<{ items: unknown[] }>('portal/projects')).body.items).toEqual(
      [],
    );
    expect((await stranger.api.get<{ items: unknown[] }>('portal/approvals')).body.items).toEqual(
      [],
    );
  });

  it('another organization: a client token cannot reach this organization, and ids from it are 404', async () => {
    const s = await scenario();
    await mustShare(s.p, 'milestone', s.m1);
    const bClient = await mkClient('Bclient', h.fx.orgB);
    await expectErr(await view(bClient, s.p), 404, 'NOT_FOUND');
    // acting in organization A with an organization B identity is refused before any route runs
    const crossOrg = h.api.as(bClient.user, A());
    expect((await crossOrg.get(`portal/projects/${s.p.id}`)).status).toBe(403);
  });

  it('the share rows themselves are tenant-isolated (RLS) for the application role', async () => {
    const s = await scenario();
    await mustShare(s.p, 'milestone', s.m1);
    const seenFromB = await withTenant(
      B(),
      h.fx.orgB.users.owner.id,
      (tx) => tx.clientShare.findMany({}),
      {
        db: h.db,
      },
    );
    expect(seenFromB).toEqual([]);
    const grantsFromB = await withTenant(
      B(),
      h.fx.orgB.users.owner.id,
      (tx) => tx.clientAccessGrant.findMany({}),
      {
        db: h.db,
      },
    );
    expect(grantsFromB).toEqual([]);
  });

  it('only things that belong to the project can be shared into it', async () => {
    const s = await scenario();
    const other: Project = await mkProject();
    const foreignMilestone = await mkMilestone(other.id, 'Elsewhere');
    await expectErr(await share(s.p, 'milestone', foreignMilestone), 404, 'NOT_FOUND');
    await expectErr(await share(s.p, 'deliverable', uuid0), 404, 'NOT_FOUND');
    await expectErr(await share(s.p, 'comment', await mkComment(other.id, 'x')), 404, 'NOT_FOUND');
    // a revision that does not exist, a deliverable without any version
    await expectErr(await share(s.p, 'deliverable', s.d1, 9), 422, 'REVISION_UNKNOWN');
    const empty = await mkDeliverable(s.p.id, 'Nothing uploaded');
    await expectErr(await share(s.p, 'deliverable', empty), 422, 'DELIVERABLE_HAS_NO_VERSION');
    // tasks and content versions are not shareable here
    await expectErr(await share(s.p, 'task', uuid0), 422, 'VALIDATION_FAILED');
    await expectErr(await share(s.p, 'content_version', uuid0), 422, 'VALIDATION_FAILED');
  });
});

describe('file downloads', () => {
  const keyOf = (url: string): string => decodeURIComponent(new URL(url).pathname);

  it('only the shared revision of a shared deliverable, only while the access lasts', async () => {
    const s = await scenario();
    const dl = (deliverable: string, c = s.client, p = s.p) =>
      c.api.get<{ url: string; fileName: string }>(
        `portal/projects/${p.id}/deliverables/${deliverable}/download`,
      );
    // nothing shared yet
    await expectErr(await dl(s.d1), 404, 'NOT_FOUND');

    await mustShare(s.p, 'deliverable', s.d1, 2);
    const ok = await dl(s.d1);
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.fileName).toBe(s.v.d1[1].fileName);
    expect(keyOf(ok.body.url)).toContain(finalKey(A(), s.v.d1[1].id));
    for (const other of [s.v.d1[0], s.v.d1[2], s.v.d2[0]]) {
      expect(ok.body.url).not.toContain(other.id);
    }
    expect((await audit(A(), 'file.download')).some((a) => a.resourceId === s.v.d1[1].id)).toBe(
      true,
    );

    // the unshared sibling stays closed, as does a stranger
    await expectErr(await dl(s.d2), 404, 'NOT_FOUND');
    await expectErr(await dl(s.d1, await mkClient('Stranger')), 404, 'NOT_FOUND');

    // another revision is shared: the link now leads to that one
    await mustShare(s.p, 'deliverable', s.d1, 3);
    expect(keyOf((await dl(s.d1)).body.url)).toContain(finalKey(A(), s.v.d1[2].id));

    // unshared: gone
    const shareId = (await overview(s.p)).deliverables.find((d) => d.id === s.d1)!.share!.id;
    await pm().delete(`projects/${s.p.id}/client-access/shares/${shareId}`);
    await expectErr(await dl(s.d1), 404, 'NOT_FOUND');
  });

  it('a file that has not passed the virus scan is not downloadable and not revealed', async () => {
    const s = await scenario();
    const raw = await mkDeliverable(s.p.id, 'Unscanned');
    await mkVersion(raw, 1, 'uploaded');
    await mustShare(s.p, 'deliverable', raw);
    await expectErr(
      await s.client.api.get(`portal/projects/${s.p.id}/deliverables/${raw}/download`),
      404,
      'NOT_FOUND',
    );
    const shown = (await view(s.client, s.p)).body.deliverables.find((d) => d.id === raw)!;
    expect(shown.file?.downloadable).toBe(false);
  });

  it('the staff file API refuses the client even for a shared deliverable (PORTAL_ONLY)', async () => {
    const s = await scenario();
    await mustShare(s.p, 'deliverable', s.d1);
    const res = await s.client.api.get(`files/${s.v.d1[2].id}/download`);
    expect(res.status).toBe(403);
    expect((res.body as { error: { code: string } }).error.code).toBe('PORTAL_ONLY');
  });
});

describe('client decisions through the approval engine', () => {
  async function asked(over: { revision?: number } = {}) {
    const s = await scenario();
    await mustShare(s.p, 'milestone', s.m1);
    await mustShare(s.p, 'deliverable', s.d1, over.revision ?? 2);
    const res = await pm().post<{ requestId: string; status: string; revision: number }>(
      `projects/${s.p.id}/client-access/approvals`,
      { deliverableId: s.d1 },
    );
    expect(res.status, res.text).toBe(201);
    return { ...s, requestId: res.body.requestId, revision: res.body.revision };
  }
  const approvalsOf = async (c: Client): Promise<PortalApprovalItemDto[]> =>
    (await c.api.get<{ items: PortalApprovalItemDto[] }>('portal/approvals')).body.items;
  const decide = (c: Client, requestId: string, body: Record<string, unknown>) =>
    c.api.post<{ requestId: string; status: string }>(
      `portal/approvals/${requestId}/decisions`,
      body,
    );

  it('asks for the revision that is shared; nothing can be asked before it is', async () => {
    const s = await scenario();
    await expectErr(
      await pm().post(`projects/${s.p.id}/client-access/approvals`, { deliverableId: s.d1 }),
      422,
      'NOT_SHARED',
    );
    const a = await asked();
    expect(a.revision).toBe(2);
    const items = await approvalsOf(a.client);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      requestId: a.requestId,
      status: 'pending',
      revision: 2,
      current: true,
      canDecide: true,
      project: { id: a.p.id },
      deliverable: { id: a.d1, name: 'Shared deliverable' },
    });
    // the same revision twice is refused by the engine
    await expectErr(
      await pm().post(`projects/${a.p.id}/client-access/approvals`, { deliverableId: a.d1 }),
      409,
      'DUPLICATE_SUBMISSION',
    );
    // and the portal project view carries it next to the deliverable
    const d = (await view(a.client, a.p)).body.deliverables.find((x) => x.id === a.d1)!;
    expect(d.approval).toMatchObject({ requestId: a.requestId, canDecide: true, revision: 2 });
  });

  it('approves the exact shared revision; the decision is final and audited', async () => {
    const a = await asked();
    const res = await decide(a.client, a.requestId, { decision: 'approve', resourceRevision: 2 });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ requestId: a.requestId, status: 'approved' });
    const [item] = await approvalsOf(a.client);
    expect(item).toMatchObject({ status: 'approved', canDecide: false });
    expect(item!.myDecision?.decision).toBe('approve');
    const again = await decide(a.client, a.requestId, { decision: 'approve', resourceRevision: 2 });
    expect(again.status).toBe(409);
    expect(
      (await audit(A(), 'approval.decision.approve')).some((r) => r.resourceId === a.requestId),
    ).toBe(true);
  });

  it('rejects and requests changes with a reason; a reason is required', async () => {
    const a = await asked();
    await expectErr(
      await decide(a.client, a.requestId, { decision: 'reject', resourceRevision: 2 }),
      422,
      'REASON_REQUIRED',
    );
    const res = await decide(a.client, a.requestId, {
      decision: 'request_changes',
      reason: 'Please change the logo',
      resourceRevision: 2,
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ requestId: a.requestId, status: 'changes_requested' });
    expect((await approvalsOf(a.client))[0]!.myDecision).toMatchObject({
      decision: 'request_changes',
      reason: 'Please change the logo',
    });
  });

  it('a decision on a revision the client did not review is refused (stale revision)', async () => {
    const a = await asked();
    await expectErr(
      await decide(a.client, a.requestId, { decision: 'approve', resourceRevision: 1 }),
      409,
      'STALE_REVISION',
    );
    await expectErr(
      await decide(a.client, a.requestId, { decision: 'approve', resourceRevision: 3 }),
      409,
      'STALE_REVISION',
    );
    expect((await approvalsOf(a.client))[0]!.status).toBe('pending');
  });

  it('sharing another revision ends the open request: it can no longer be decided', async () => {
    const a = await asked();
    await mustShare(a.p, 'deliverable', a.d1, 3);
    const res = await decide(a.client, a.requestId, { decision: 'approve', resourceRevision: 2 });
    expect(res.status, res.text).toBe(409);
    expect(await approvalsOf(a.client)).toEqual([]); // cancelled requests are staff bookkeeping
    // the new revision can be put in front of the client again
    const next = await pm().post<{ requestId: string; revision: number }>(
      `projects/${a.p.id}/client-access/approvals`,
      { deliverableId: a.d1 },
    );
    expect(next.status, next.text).toBe(201);
    expect(next.body.revision).toBe(3);
    const items = await approvalsOf(a.client);
    expect(items.map((i) => [i.revision, i.canDecide])).toEqual([[3, true]]);
  });

  it('a share that moved behind the engine is caught by stale-revision protection and supersedes the request', async () => {
    const a = await asked();
    await inOrg(A(), (tx) =>
      tx.clientShare.updateMany({
        where: { resourceId: a.d1, unsharedAt: null },
        data: { revision: 3 },
      }),
    );
    const res = await decide(a.client, a.requestId, { decision: 'approve', resourceRevision: 3 });
    expect(res.status, res.text).toBe(409);
    const row = await inOrg(A(), (tx) =>
      tx.approvalRequest.findUniqueOrThrow({ where: { id: a.requestId } }),
    );
    expect(row.status).toBe('superseded');
  });

  it('unsharing the deliverable, or revoking the client, ends what they can decide', async () => {
    const a = await asked();
    const shareId = (await overview(a.p)).deliverables.find((d) => d.id === a.d1)!.share!.id;
    await pm().delete(`projects/${a.p.id}/client-access/shares/${shareId}`);
    await expectErr(
      await decide(a.client, a.requestId, { decision: 'approve', resourceRevision: 2 }),
      404,
      'NOT_FOUND',
    );
    expect(await approvalsOf(a.client)).toEqual([]);

    const b = await asked();
    const g = (await overview(b.p)).grants[0]!;
    await pm().delete(`projects/${b.p.id}/client-access/grants/${g.id}`);
    await expectErr(
      await decide(b.client, b.requestId, { decision: 'approve', resourceRevision: 2 }),
      404,
      'NOT_FOUND',
    );
    const row = await inOrg(A(), (tx) =>
      tx.approvalRequest.findUniqueOrThrow({ where: { id: b.requestId } }),
    );
    expect(row.status).toBe('pending'); // nothing was decided
  });

  it('only an assigned client WITH access to the project can decide; staff and strangers cannot', async () => {
    const a = await asked();
    const stranger = await mkClient('Stranger');
    // the stranger holds the client role but is no recipient of this request: the portal says no
    await expectErr(
      await decide(stranger, a.requestId, { decision: 'approve', resourceRevision: 2 }),
      404,
      'NOT_FOUND',
    );
    const staff = await owner().post(`portal/approvals/${a.requestId}/decisions`, {
      decision: 'approve',
      resourceRevision: 2,
    });
    expect(staff.status).toBe(403);
    // the internal approvals API is closed to a client, even for its own request
    const internal = await a.client.api.post(`approvals/requests/${a.requestId}/decisions`, {
      decision: 'approve',
      resourceRevision: 2,
    });
    expect(internal.status).toBe(403);
    expect((internal.body as { error: { code: string } }).error.code).toBe('PORTAL_ONLY');
    expect((await approvalsOf(a.client))[0]!.status).toBe('pending');
  });

  it('a request of another organization or another resource type is 404 to a client', async () => {
    const a = await asked();
    const bClient = await mkClient('Bclient', h.fx.orgB);
    await expectErr(
      await decide(bClient, a.requestId, { decision: 'approve', resourceRevision: 2 }),
      404,
      'NOT_FOUND',
    );
    // an ordinary (staff) approval request is no portal request even if the client holds its id
    const ordinary = await inOrg(A(), (tx) =>
      tx.approvalRequest.findFirst({ where: { resourceType: { not: 'client_deliverable' } } }),
    );
    if (ordinary) {
      await expectErr(
        await decide(a.client, ordinary.id, { decision: 'approve', resourceRevision: 1 }),
        404,
        'NOT_FOUND',
      );
    }
  });

  it("the client's approvals list shows only shared deliverables of projects it can still open", async () => {
    const a = await asked();
    expect(await approvalsOf(a.client)).toHaveLength(1);
    const g = (await overview(a.p)).grants[0]!;
    await pm().delete(`projects/${a.p.id}/client-access/grants/${g.id}`);
    expect(await approvalsOf(a.client)).toEqual([]);
  });
});

describe('the staff overview', () => {
  it('lists what can be shared and what is, without leaking other projects', async () => {
    const s = await scenario();
    await mustShare(s.p, 'milestone', s.m1);
    const ov = await overview(s.p);
    expect(ov.milestones.map((m) => [m.id, m.share !== null]).sort()).toEqual(
      [
        [s.m1, true],
        [s.m2, false],
      ].sort(),
    );
    expect(ov.deliverables.find((d) => d.id === s.d1)!.latestRevision).toBe(3);
    expect(ov.comments.map((c) => c.id).sort()).toEqual([s.c1, s.c2].sort());
    const other = await mkProject();
    const otherView = await overview(other);
    expect(otherView.milestones).toEqual([]);
    expect(otherView.grants).toEqual([]);
  });
});

describe('shares are addressed to named clients', () => {
  async function two() {
    const s = await scenario(); // client 1 holds access
    const second = await mkClient('Second');
    await mustGrant(s.p, second);
    return { ...s, second };
  }

  it('a named share is invisible to the other client of the same project', async () => {
    const s = await two();
    await mustShare(s.p, 'milestone', s.m1, undefined, [s.client]);
    await mustShare(s.p, 'deliverable', s.d1, 2); // everyone
    await mustShare(s.p, 'comment', s.c1, undefined, [s.second]);
    const mine = (await view(s.client, s.p)).body;
    const theirs = (await view(s.second, s.p)).body;
    expect(mine.milestones.map((m) => m.id)).toEqual([s.m1]);
    expect(theirs.milestones).toEqual([]);
    expect(mine.deliverables.map((d) => d.id)).toEqual([s.d1]);
    expect(theirs.deliverables.map((d) => d.id)).toEqual([s.d1]);
    expect(mine.comments).toEqual([]);
    expect(theirs.comments.map((c) => c.id)).toEqual([s.c1]);
  });

  it('a named deliverable cannot be downloaded or decided by the client it is not addressed to', async () => {
    const s = await two();
    await mustShare(s.p, 'deliverable', s.d1, 2, [s.client]);
    expect(
      (await s.client.api.get(`portal/projects/${s.p.id}/deliverables/${s.d1}/download`)).status,
    ).toBe(200);
    await expectErr(
      await s.second.api.get(`portal/projects/${s.p.id}/deliverables/${s.d1}/download`),
      404,
      'NOT_FOUND',
    );
    expect((await view(s.second, s.p)).body.deliverables).toEqual([]);
  });

  it('only clients with access to the project can be named; the audience is validated', async () => {
    const s = await scenario();
    const outsider = await mkClient('Outsider');
    await expectErr(await share(s.p, 'milestone', s.m1, undefined, [outsider]), 404, 'NOT_FOUND');
    const bad = await pm().put(`projects/${s.p.id}/client-access/shares`, {
      resourceType: 'milestone',
      resourceId: s.m1,
      audience: 'named',
    });
    expect(bad.status).toBe(422);
    const bad2 = await pm().put(`projects/${s.p.id}/client-access/shares`, {
      resourceType: 'milestone',
      resourceId: s.m1,
      audience: 'all',
      membershipIds: [s.client.membershipId],
    });
    expect(bad2.status).toBe(422);
  });

  it('changing the audience replaces the share and shows in the staff overview', async () => {
    const s = await two();
    const first = await mustShare(s.p, 'milestone', s.m1);
    expect(first).toMatchObject({ audience: 'all', recipientIds: [] });
    const second = await mustShare(s.p, 'milestone', s.m1, undefined, [s.second]);
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ audience: 'named', recipientIds: [s.second.membershipId] });
    expect((await view(s.client, s.p)).body.milestones).toEqual([]);
    expect((await view(s.second, s.p)).body.milestones).toHaveLength(1);
    const o = await overview(s.p);
    expect(o.milestones.find((m) => m.id === s.m1)!.share).toMatchObject({
      audience: 'named',
      recipientIds: [s.second.membershipId],
    });
  });
});

describe('client approvals are decided by the named clients only', () => {
  const approvalsOf = async (c: Client): Promise<PortalApprovalItemDto[]> =>
    (await c.api.get<{ items: PortalApprovalItemDto[] }>('portal/approvals')).body.items;
  const ask = (p: { id: string }, deliverableId: string) =>
    pm().post<{ requestId: string; status: string; revision: number }>(
      `projects/${p.id}/client-access/approvals`,
      { deliverableId },
    );
  // The API only queues the notice (transactional outbox, the worker delivers it): the queued request is the record.
  const notificationsOf = async (userId: string): Promise<{ link: string | null }[]> => {
    const events = await inOrg(A(), (tx) =>
      tx.outboxEvent.findMany({ where: { eventType: 'notification.requested' } }),
    );
    return events
      .map(
        (e) =>
          e.payload as {
            eventType?: string;
            link?: string | null;
            recipients?: { userId: string }[];
          },
      )
      .filter(
        (p) =>
          p.eventType === 'approval.requested' &&
          (p.recipients ?? []).some((r) => r.userId === userId),
      )
      .map((p) => ({ link: p.link ?? null }));
  };

  it('only the addressed client is an approver, gets the notice, and the link points into the portal', async () => {
    const s = await scenario();
    const second = await mkClient('Second');
    await mustGrant(s.p, second);
    const bystander = await mkClient('Bystander'); // holds the client role org-wide, no access to this project
    await mustShare(s.p, 'deliverable', s.d1, 2, [second]);
    const res = await ask(s.p, s.d1);
    expect(res.status, res.text).toBe(201);

    expect(await approvalsOf(second)).toHaveLength(1);
    expect(await approvalsOf(s.client)).toEqual([]);
    expect(await approvalsOf(bystander)).toEqual([]);
    // the other client of the project cannot decide it
    await expectErr(
      await s.client.api.post(`portal/approvals/${res.body.requestId}/decisions`, {
        decision: 'approve',
        resourceRevision: 2,
      }),
      404,
      'NOT_FOUND',
    );
    const rows = await inOrg(A(), (tx) =>
      tx.approvalStepApprover.findMany({ where: { requestId: res.body.requestId } }),
    );
    expect(rows.map((r) => r.membershipId)).toEqual([second.membershipId]);
    expect(rows.every((r) => r.source !== 'exception_owner')).toBe(true);

    const mine = await notificationsOf(second.user.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.link).toBe('/portal/approvals');
    expect(await notificationsOf(s.client.user.id)).toEqual([]);
    expect(await notificationsOf(bystander.user.id)).toEqual([]);
  });

  it('a share for everyone asks every client who holds access to the project, and nobody else', async () => {
    const s = await scenario();
    const second = await mkClient('Second');
    await mustGrant(s.p, second);
    const bystander = await mkClient('Bystander');
    await mustShare(s.p, 'deliverable', s.d1, 2);
    expect((await ask(s.p, s.d1)).status).toBe(201);
    expect(await approvalsOf(s.client)).toHaveLength(1);
    expect(await approvalsOf(second)).toHaveLength(1);
    expect(await approvalsOf(bystander)).toEqual([]);
    expect(await notificationsOf(bystander.user.id)).toEqual([]);
  });

  it('staff cannot stand in for the client: no owner exception, and the public approvals API refuses the type', async () => {
    const s = await scenario();
    await mustShare(s.p, 'deliverable', s.d1, 2);
    const res = await ask(s.p, s.d1);
    expect(res.status, res.text).toBe(201);
    const rows = await inOrg(A(), (tx) =>
      tx.approvalStepApprover.findMany({ where: { requestId: res.body.requestId } }),
    );
    expect(rows.map((r) => r.membershipId)).toEqual([s.client.membershipId]);
    // an owner is not an approver of this request and cannot decide it through the staff API either
    const decided = await owner().post(`approvals/requests/${res.body.requestId}/decisions`, {
      decision: 'approve',
      resourceRevision: 2,
    });
    expect(decided.status).toBeGreaterThanOrEqual(400);
    expect(
      (await inOrg(A(), (tx) =>
        tx.approvalRequest.findFirst({ where: { id: res.body.requestId } }),
      ))!.status,
    ).toBe('pending');
    // submitting the reserved type through the public API is refused
    const direct = await owner().post('approvals/requests', {
      templateKey: 'client-approval',
      resourceType: 'client_deliverable',
      resourceId: s.d1,
      resourceRevision: 2,
    });
    expect(direct.status).toBe(403);
  });

  it('refuses to ask when no client can decide (nobody to address)', async () => {
    const s = await scenario();
    await mustShare(s.p, 'deliverable', s.d1, 2, [s.client]);
    const g = (await overview(s.p)).grants[0]!;
    expect((await pm().delete(`projects/${s.p.id}/client-access/grants/${g.id}`)).status).toBe(204);
    await expectErr(await ask(s.p, s.d1), 422, 'NO_CLIENT_RECIPIENTS');
  });

  it('changing who a deliverable is shared with ends the open request', async () => {
    const s = await scenario();
    const second = await mkClient('Second');
    await mustGrant(s.p, second);
    await mustShare(s.p, 'deliverable', s.d1, 2, [s.client]);
    const res = await ask(s.p, s.d1);
    expect(res.status, res.text).toBe(201);
    await mustShare(s.p, 'deliverable', s.d1, 2, [second]);
    const status = (await inOrg(A(), (tx) =>
      tx.approvalRequest.findFirst({ where: { id: res.body.requestId } }),
    ))!.status;
    expect(status).toBe('cancelled');
    expect(await approvalsOf(s.client)).toEqual([]);
  });
});
