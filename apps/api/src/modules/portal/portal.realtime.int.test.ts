import 'reflect-metadata';
import { withSystem } from '@plan/database';
import { realtimeRooms } from '@plan/notifications';
import type { ActingClient, UserHandle } from '@plan/testing';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { RealtimeService } from '../../realtime/index.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { ClientGrantDto, ClientShareDto } from './portal-access.service.js';

// Task 3.11, WebSocket level: an external client gets a live feed of the portal projects it may open, and nothing
// else. It never joins the organization-wide room, can only subscribe to `portal_project`, and loses the feed the
// moment its access is revoked.

let h: OrgAccessHarness;
const sockets: Socket[] = [];
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterEach(() => {
  for (const s of sockets.splice(0)) s.disconnect();
});
afterAll(async () => {
  await h?.close();
});

const k = makeKit(() => h);
const { as, mkProject } = k;
const A = (): string => h.fx.orgA.id;
const B = (): string => h.fx.orgB.id;
const pm = (): ActingClient => as('project_manager');
const origin = (): string => new URL(h.api.baseUrl).origin;

interface Opened {
  socket: Socket;
  events: { event: string; data: unknown }[];
}

async function open(user: UserHandle, orgId = A()): Promise<Opened> {
  const token = await h.issuer.mint({ sub: user.sub, email: user.email, name: user.displayName });
  return new Promise((resolve, reject) => {
    const socket = connect(origin(), {
      path: '/realtime',
      transports: ['websocket'],
      reconnection: false,
      auth: { token, orgId },
    });
    sockets.push(socket);
    const events: Opened['events'] = [];
    socket.onAny((event: string, data: unknown) => events.push({ event, data }));
    socket.once('connect', () => resolve({ socket, events }));
    socket.once('connect_error', (error) => reject(error));
  });
}

const subscribe = (
  socket: Socket,
  type: string,
  id: string,
): Promise<{ ok: boolean; code?: string }> =>
  new Promise((resolve) => socket.emit('subscribe', { type, id }, resolve));
const pause = (ms = 300): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function eventually(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (check()) return;
    await pause(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

let seq = 0;
async function mkClient(orgFx = h.fx.orgA) {
  const n = ++seq;
  const user = await h.factories.user({
    issuer: h.issuer.issuer,
    displayName: `Socket client ${n}`,
    email: `socket-client-${n}-${Date.now()}@clients.test`,
  });
  const membership = await h.factories.membership(orgFx.id, user.id, {});
  await h.factories.grantRole(orgFx.id, membership.id, orgFx.roles.client.id, {
    type: 'organization',
  });
  return { user, membershipId: membership.id };
}
async function granted() {
  const project = await mkProject();
  const client = await mkClient();
  const res = await pm().post<ClientGrantDto>(`projects/${project.id}/client-access/grants`, {
    membershipId: client.membershipId,
  });
  expect(res.status, res.text).toBe(201);
  return { project, client, grantId: res.body.id };
}
const shareMilestone = async (projectId: string): Promise<void> => {
  const m = await as('owner').post<{ id: string }>(`projects/${projectId}/milestones`, {
    name: 'Live milestone',
    dueDate: '2027-01-15',
  });
  expect(m.status, m.text).toBe(201);
  const res = await pm().put<ClientShareDto>(`projects/${projectId}/client-access/shares`, {
    resourceType: 'milestone',
    resourceId: m.body.id,
  });
  expect(res.status, res.text).toBe(200);
};

describe('client sockets', () => {
  it('connect with the same token the REST API takes, but only into their own organization', async () => {
    const { client } = await granted();
    const ok = await open(client.user);
    expect(ok.socket.connected).toBe(true);
    // an identity of organization A cannot open a socket for organization B
    await expect(open(client.user, B())).rejects.toMatchObject({ message: 'FORBIDDEN' });
  });

  it('never join the organization-wide room: staff broadcasts do not reach them', async () => {
    const { client } = await granted();
    const c = await open(client.user);
    const staff = await open(h.fx.orgA.users.owner);
    const realtime = h.app.get(RealtimeService);
    await realtime.publish(realtimeRooms.org(A()), 'org.broadcast', { secret: 'staff only' });
    await eventually(
      () => staff.events.some((e) => e.event === 'org.broadcast'),
      'the staff socket to get the broadcast',
    );
    await pause();
    expect(c.events.map((e) => e.event)).not.toContain('org.broadcast');
  });

  it('a client whose last access was revoked is still a client: no organization room, no feed', async () => {
    // Only a revoked organization-scope client role on record: the grant itself re-creates the client marker.
    const user = await h.factories.user({
      issuer: h.issuer.issuer,
      displayName: 'Former client',
      email: `former-${Date.now()}@clients.test`,
    });
    const membership = await h.factories.membership(A(), user.id, {});
    await h.factories.grantRole(
      A(),
      membership.id,
      h.fx.orgA.roles.client.id,
      { type: 'organization' },
      { revokedAt: new Date() },
    );
    const project = await mkProject();
    const res = await pm().post<ClientGrantDto>(`projects/${project.id}/client-access/grants`, {
      membershipId: membership.id,
    });
    expect(res.status, res.text).toBe(201);
    expect(
      (await pm().delete(`projects/${project.id}/client-access/grants/${res.body.id}`)).status,
    ).toBe(204);

    const c = await open(user);
    const staff = await open(h.fx.orgA.users.owner);
    const realtime = h.app.get(RealtimeService);
    await realtime.publish(realtimeRooms.org(A()), 'org.broadcast', { secret: 'staff only' });
    await eventually(
      () => staff.events.some((e) => e.event === 'org.broadcast'),
      'the staff socket to get the broadcast',
    );
    await pause();
    expect(c.events.map((e) => e.event)).not.toContain('org.broadcast');
    expect(await subscribe(c.socket, 'portal_project', project.id)).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });
  });

  it('are removed from a project room by the shared bus, as every API instance would see it', async () => {
    const { project, client } = await granted();
    const c = await open(client.user);
    expect(await subscribe(c.socket, 'portal_project', project.id)).toEqual({ ok: true });
    // The eviction travels as an envelope on the bus: this is what another instance receives.
    const realtime = h.app.get(RealtimeService);
    await realtime.publish(realtimeRooms.user(A(), client.user.id), 'realtime.evict', {
      room: realtimeRooms.resource(A(), 'portal_project', project.id),
    });
    await pause(500);
    await shareMilestone(project.id);
    await pause(500);
    expect(c.events.map((e) => e.event)).not.toContain('portal.changed');
    // the evict control event itself is never delivered to the socket
    expect(c.events.map((e) => e.event)).not.toContain('realtime.evict');
  });

  it('can subscribe to the portal feed of a project they hold access to, and to nothing else', async () => {
    const { project, client } = await granted();
    const c = await open(client.user);
    expect(await subscribe(c.socket, 'portal_project', project.id)).toEqual({ ok: true });
    // every internal type is refused before its authorizer is even asked; also unknown types
    for (const type of [
      'project',
      'task',
      'comment',
      'deliverable',
      'approval_request',
      'widget',
    ]) {
      expect(await subscribe(c.socket, type, project.id), type).toEqual({
        ok: false,
        code: 'FORBIDDEN',
      });
    }
    // a project they have no access to, and one that does not exist: the same answer
    const other = await mkProject();
    expect(await subscribe(c.socket, 'portal_project', other.id)).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });
    expect(await subscribe(c.socket, 'portal_project', uuid0)).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });
  });

  it('another client of the organization cannot listen to this project', async () => {
    const { project } = await granted();
    const stranger = await mkClient();
    const s = await open(stranger.user);
    expect(await subscribe(s.socket, 'portal_project', project.id)).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });
  });

  it('staff cannot use the portal feed type to listen on a project they were not given elsewhere', async () => {
    const { project } = await granted();
    const emp = await open(h.fx.orgA.users.employee);
    // an employee holds no portal access: the authorizer says no
    expect(await subscribe(emp.socket, 'portal_project', project.id)).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });
  });

  it('receive a content-free change notice when something is shared, and nothing about other projects', async () => {
    const { project, client } = await granted();
    const other = await mkProject();
    const c = await open(client.user);
    expect(await subscribe(c.socket, 'portal_project', project.id)).toEqual({ ok: true });

    await shareMilestone(other.id); // a project this client has nothing to do with
    await shareMilestone(project.id);
    await eventually(
      () => c.events.some((e) => e.event === 'portal.changed'),
      'the portal.changed notice',
    );
    await pause();
    const notices = c.events.filter((e) => e.event === 'portal.changed');
    expect(notices.map((e) => e.data)).toEqual([{ projectId: project.id, kind: 'share' }]);
    expect(JSON.stringify(c.events)).not.toContain('Live milestone');
    expect(JSON.stringify(c.events)).not.toContain(other.id);
  });

  it('lose the feed the moment the access is revoked', async () => {
    const { project, client, grantId } = await granted();
    const c = await open(client.user);
    expect(await subscribe(c.socket, 'portal_project', project.id)).toEqual({ ok: true });

    const revoke = await pm().delete(`projects/${project.id}/client-access/grants/${grantId}`);
    expect(revoke.status).toBe(204);
    await eventually(
      () => c.events.some((e) => e.event === 'portal.access_revoked'),
      'the revocation notice',
    );
    const before = c.events.length;
    await shareMilestone(project.id);
    await pause(500);
    expect(c.events.slice(before).map((e) => e.event)).not.toContain('portal.changed');
    // and the project cannot be re-joined
    expect(await subscribe(c.socket, 'portal_project', project.id)).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });
  });

  it('a suspended client cannot open a socket at all', async () => {
    const { client } = await granted();
    await withSystem(
      (tx) =>
        tx.membership.update({ where: { id: client.membershipId }, data: { status: 'suspended' } }),
      { db: h.systemDb, context: { orgId: A() } },
    );
    await expect(open(client.user)).rejects.toMatchObject({ message: 'FORBIDDEN' });
  });
});
