/* eslint-disable @typescript-eslint/no-explicit-any */
import { roomOrganization } from '@plan/notifications';
import type { UserHandle } from '@plan/testing';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { RealtimeService } from '../../apps/api/src/realtime/realtime.service.js';
import { ResourceAuthorizers } from '../../apps/api/src/realtime/resource-authorizers.js';
import { REALTIME_EVENTS, REALTIME_TYPES } from './ledger/realtime.js';
import { fixtureIds, seedOrgA } from './support/seed.js';
import { bootWorld, type World } from './support/world.js';

/**
 * Spec p.17 (WebSocket subscriptions cannot reach the other organization) and p.14 (the realtime check runs before
 * anything is broadcast): the handshake, every subscribable resource type of the live registry, and the delivery of
 * every event the API produced while the suite ran.
 */
let w: World;
let fixtures = new Map<string, string>();
const sockets: Socket[] = [];
const bus: { room: string; event: string; data: unknown }[] = [];

beforeAll(async () => {
  w = await bootWorld();
  await seedOrgA(w);
  fixtures = await fixtureIds(
    w,
    w.fx.orgA.id,
    Object.values(REALTIME_TYPES)
      .map((t) => t.table)
      .filter((t) => t !== 'organizations'),
  );
  // Every envelope that reaches this API instance's sockets (both the Valkey and the in-process path end here).
  const svc = w.api.app.get(RealtimeService);
  const deliver = svc.deliver.bind(svc);
  svc.deliver = (e) => {
    bus.push(e);
    deliver(e);
  };
});
afterEach(() => {
  for (const s of sockets.splice(0)) s.disconnect();
});
afterAll(async () => {
  await w?.close();
});

const claims = (u: UserHandle) => ({
  sub: u.sub,
  email: u.email,
  name: u.displayName,
  email_verified: true,
});

interface Opened {
  socket?: Socket;
  error?: string;
  events: { event: string; data: unknown }[];
}

function open(token: string | undefined, orgId: string | undefined): Promise<Opened> {
  return new Promise((resolve) => {
    const socket = connect(w.api.baseUrl, {
      path: '/realtime',
      transports: ['websocket'],
      reconnection: false,
      auth: { ...(token ? { token } : {}), ...(orgId ? { orgId } : {}) },
    });
    sockets.push(socket);
    const events: Opened['events'] = [];
    socket.onAny((event, data) => events.push({ event, data }));
    socket.on('connect', () => resolve({ socket, events }));
    socket.on('connect_error', (e: Error & { data?: { code?: string } }) =>
      resolve({ error: e.data?.code ?? e.message, events }),
    );
  });
}
const as = async (u: UserHandle, orgId: string): Promise<Opened> =>
  open(await w.idp.mint(claims(u)), orgId);

const subscribe = (s: Socket, type: string, id: string): Promise<any> =>
  new Promise((resolve) => s.emit('subscribe', { type, id }, resolve));

/** Org A's row of a table; the organization group is addressed by the organization itself. */
const idOf = (table: string): string | undefined =>
  table === 'organizations' ? w.fx.orgA.id : fixtures.get(table);

const settle = (ms = 600) => new Promise((r) => setTimeout(r, ms));

describe('handshake', () => {
  it('no token: UNAUTHENTICATED', async () => {
    expect((await open(undefined, w.fx.orgA.id)).error).toBe('UNAUTHENTICATED');
  });

  it('forged, expired, foreign-audience and alg=none tokens: UNAUTHENTICATED', async () => {
    const c = claims(w.fx.orgA.users.owner);
    for (const token of [
      await w.idp.mintExpired(c),
      await w.idp.mintWrongAudience(c),
      await w.idp.mintWrongIssuer(c),
      await w.idp.mintBadSignature(c),
      await w.idp.mintAlgNone(c),
    ])
      expect((await open(token, w.fx.orgA.id)).error).toBe('UNAUTHENTICATED');
  });

  it('a member of Org B naming Org A: FORBIDDEN (owner and employee alike)', async () => {
    expect((await as(w.fx.orgB.users.owner, w.fx.orgA.id)).error).toBe('FORBIDDEN');
    expect((await as(w.fx.orgB.users.employee, w.fx.orgA.id)).error).toBe('FORBIDDEN');
  });

  it('no or malformed organization: ORG_REQUIRED', async () => {
    const token = await w.idp.mint(claims(w.fx.orgA.users.owner));
    expect((await open(token, undefined)).error).toBe('ORG_REQUIRED');
    expect((await open(token, 'not-a-uuid')).error).toBe('ORG_REQUIRED');
  });
});

describe('subscribable resource types (live registry)', () => {
  it('are exactly the ledger types', () => {
    expect(w.api.app.get(ResourceAuthorizers).types()).toEqual(Object.keys(REALTIME_TYPES).sort());
  });

  describe.each(Object.entries(REALTIME_TYPES))('%s', (type, { table, staff }) => {
    it("Org B's owner cannot subscribe to Org A's resource", async () => {
      const id = idOf(table);
      expect(id, `no Org A ${table} row`).toBeDefined();
      const b = await as(w.fx.orgB.users.owner, w.fx.orgB.id);
      expect(await subscribe(b.socket!, type, id!)).toEqual({ ok: false, code: 'FORBIDDEN' });
    });

    it('an Org A member without any permission cannot subscribe either (staff groups: may)', async () => {
      const id = idOf(table)!;
      const bare = await as(w.bare.user, w.fx.orgA.id);
      expect(await subscribe(bare.socket!, type, id)).toEqual(
        staff ? { ok: true } : { ok: false, code: 'FORBIDDEN' },
      );
    });
  });

  it('an unknown type is refused (deny by default)', async () => {
    const a = await as(w.fx.orgA.users.owner, w.fx.orgA.id);
    expect(await subscribe(a.socket!, 'no_such_type', w.fx.orgA.id)).toEqual({
      ok: false,
      code: 'UNKNOWN_RESOURCE_TYPE',
    });
  });

  it('positive control: the owner of Org A subscribes to its own task', async () => {
    const a = await as(w.fx.orgA.users.owner, w.fx.orgA.id);
    expect(await subscribe(a.socket!, 'task', fixtures.get('tasks')!)).toEqual({ ok: true });
  });
});

describe('delivery', () => {
  it("activity in Org A reaches Org A's authorized subscriber only", async () => {
    const taskId = fixtures.get('tasks')!;
    const owner = await as(w.fx.orgA.users.owner, w.fx.orgA.id);
    expect(await subscribe(owner.socket!, 'task', taskId)).toEqual({ ok: true });
    const bOwner = await as(w.fx.orgB.users.owner, w.fx.orgB.id);
    const bare = await as(w.bare.user, w.fx.orgA.id);
    // B tries the task anyway (refused) and stays connected to listen.
    await subscribe(bOwner.socket!, 'task', taskId);

    const o = w.ownerA();
    const doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'rt' }] }],
    };
    const c = await o.post('/api/v1/comments', {
      resourceType: 'task',
      resourceId: taskId,
      body: doc,
    });
    expect(c.status, c.text).toBe(201);
    const task = (await o.get(`/api/v1/tasks/${taskId}`)).body as any;
    const emp = w.as(w.fx.orgA.users.employee, w.fx.orgA.id);
    await emp.post(`/api/v1/tasks/${taskId}/transitions`, {
      to: 'in_progress',
      expectedVersion: task.version,
    });
    await o.post('/api/v1/notifications/read-all');
    await settle();

    expect(owner.events.map((e) => e.event)).toContain('comment.created');
    expect(bOwner.events, 'Org B received an Org A event').toEqual([]);
    expect(
      bare.events.filter((e) => e.event.startsWith('comment.') || e.event.startsWith('task.')),
    ).toEqual([]);
  });

  it('every event on the bus is a ledger event addressed to a room of a known organization', () => {
    expect(bus.length).toBeGreaterThan(0);
    const unknown = [...new Set(bus.map((e) => e.event))].filter((e) => !REALTIME_EVENTS[e]);
    expect(unknown, 'add to ledger/realtime.ts REALTIME_EVENTS').toEqual([]);
    const orgs = new Set([w.fx.orgA.id, w.fx.orgB.id]);
    expect(bus.filter((e) => !orgs.has(roomOrganization(e.room) ?? '')).map((e) => e.room)).toEqual(
      [],
    );
  });

  it("no event payload carries another organization's id", () => {
    const leaks = bus.filter((e) => {
      const org = roomOrganization(e.room);
      const other = org === w.fx.orgA.id ? w.fx.orgB.id : w.fx.orgA.id;
      return JSON.stringify(e.data).includes(other);
    });
    expect(leaks).toEqual([]);
  });
});
