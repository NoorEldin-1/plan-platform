import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  createDb,
  createSystemDb,
  withSystem,
  withTenant,
  type PrismaClient,
} from '@plan/database';
import { REALTIME_CHANNEL, realtimeRooms } from '@plan/notifications';
import {
  createFactories,
  createTestIssuer,
  seedTwoOrgs,
  type TestIssuer,
  type TwoOrgsFixture,
  type UserHandle,
} from '@plan/testing';
import { Redis } from 'ioredis';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { AUTH_CONFIG } from '../auth/auth.config.js';
import { DB } from '../database/database.module.js';
import { startValkey } from '../testing/valkey-container.js';
import { REALTIME_CONFIG, type RealtimeConfig } from './realtime.config.js';
import { RealtimeService } from './realtime.service.js';
import { ResourceAuthorizers } from './resource-authorizers.js';

const infra = inject('infra');
let valkey: Awaited<ReturnType<typeof startValkey>>;
let issuer: TestIssuer;
let db: PrismaClient;
let systemDb: PrismaClient;
let fx: TwoOrgsFixture;
let app: INestApplication;
let baseUrl: string;
let bus: Redis;
const sockets: Socket[] = [];

const config = (): RealtimeConfig => ({
  valkeyUrl: valkey.url,
  allowedOrigins: [],
  path: '/realtime',
  maxSocketsPerUser: 3,
  revalidateSeconds: 1,
});

beforeAll(async () => {
  valkey = await startValkey();
  issuer = await createTestIssuer();
  db = createDb({ connectionString: infra.appUrl, max: 8 });
  systemDb = createSystemDb({ connectionString: infra.migratorUrl, max: 4 });
  fx = await seedTwoOrgs(createFactories(systemDb), { issuer: issuer.issuer });

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(DB)
    .useValue(db)
    .overrideProvider(AUTH_CONFIG)
    .useValue({ issuer: issuer.issuer, audience: issuer.audience, clockToleranceSeconds: 5 })
    .overrideProvider(REALTIME_CONFIG)
    .useValue(config())
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  bus = new Redis(valkey.url);

  // A resource type the way a feature module registers one: readable only inside the caller's organization.
  const authorizers = app.get(ResourceAuthorizers);
  authorizers.register('widget', async (ctx) => {
    const row = await withTenant(
      ctx.organizationId,
      ctx.userId,
      (tx) =>
        tx.workspace.findFirst({
          where: { id: ctx.resourceId, organizationId: ctx.organizationId },
        }),
      { db },
    );
    return row !== null;
  });
});

afterEach(() => {
  for (const s of sockets.splice(0)) s.disconnect();
});

afterAll(async () => {
  bus?.disconnect();
  await app?.close();
  await Promise.allSettled([db?.$disconnect(), systemDb?.$disconnect(), issuer?.close()]);
  await valkey?.stop();
});

const claimsOf = (user: UserHandle) => ({
  sub: user.sub,
  email: user.email,
  name: user.displayName,
});
const tokenFor = (user: UserHandle, over: { expiresIn?: number } = {}): Promise<string> =>
  issuer.mint(claimsOf(user), over);

interface Opened {
  socket: Socket;
  events: { event: string; data: unknown }[];
}

function open(token: string | undefined, orgId: string | undefined): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const socket = connect(baseUrl, {
      path: '/realtime',
      transports: ['websocket'],
      reconnection: false,
      auth: { ...(token ? { token } : {}), ...(orgId ? { orgId } : {}) },
    });
    sockets.push(socket);
    const events: Opened['events'] = [];
    socket.onAny((event: string, data: unknown) => events.push({ event, data }));
    socket.once('connect', () => resolve({ socket, events }));
    socket.once('connect_error', (error) => reject(error));
  });
}

const rejection = async (token: string | undefined, orgId: string | undefined): Promise<string> => {
  try {
    await open(token, orgId);
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code ?? (error as Error).message;
  }
  throw new Error('the socket connected but must have been rejected');
};

const ack = <T>(socket: Socket, event: string, payload: unknown): Promise<T> =>
  socket.timeout(5000).emitWithAck(event, payload) as Promise<T>;

/** Waits (polling, no fixed sleep) until `events` holds one matching entry. */
const received = (o: Opened, event: string) =>
  expect.poll(() => o.events.filter((e) => e.event === event), { timeout: 10_000, interval: 25 });

/** Round trip through the bus: once its canary arrives, everything published before it has been delivered. */
async function flush(o: Opened & { who: { orgId: string; userId: string } }): Promise<void> {
  const canary = `canary.${Math.random().toString(36).slice(2, 8)}`;
  await app.get(RealtimeService).publish(realtimeRooms.user(o.who.orgId, o.who.userId), canary, {});
  await received(o, canary).toHaveLength(1);
}

/** Negative assertion: nothing named `event` reached the socket (a canary proves the bus was flowing). */
async function expectSilence(
  o: Opened & { who: { orgId: string; userId: string } },
  event: string,
): Promise<void> {
  await flush(o);
  expect(o.events.filter((e) => e.event === event)).toEqual([]);
}

async function openAs(
  user: UserHandle,
  orgId: string,
): Promise<Opened & { who: { orgId: string; userId: string } }> {
  const o = await open(await tokenFor(user), orgId);
  return Object.assign(o, { who: { orgId, userId: user.id } });
}

describe('handshake authentication (same OIDC token as the REST API)', () => {
  it('accepts a valid token for an organization the user is an active member of', async () => {
    const { socket } = await openAs(fx.orgA.users.owner, fx.orgA.id);
    expect(socket.connected).toBe(true);
  });

  it.each([
    ['no token', async () => rejection(undefined, fx.orgA.id), 'UNAUTHENTICATED'],
    [
      'an expired token',
      async () => rejection(await issuer.mintExpired(claimsOf(fx.orgA.users.owner)), fx.orgA.id),
      'UNAUTHENTICATED',
    ],
    [
      'a token for the wrong audience',
      async () =>
        rejection(await issuer.mintWrongAudience(claimsOf(fx.orgA.users.owner)), fx.orgA.id),
      'UNAUTHENTICATED',
    ],
    [
      'a token signed by an unknown key',
      async () =>
        rejection(await issuer.mintBadSignature(claimsOf(fx.orgA.users.owner)), fx.orgA.id),
      'UNAUTHENTICATED',
    ],
    [
      'an unsigned token',
      async () => rejection(await issuer.mintAlgNone(claimsOf(fx.orgA.users.owner)), fx.orgA.id),
      'UNAUTHENTICATED',
    ],
    [
      'no organization',
      async () => rejection(await tokenFor(fx.orgA.users.owner), undefined),
      'ORG_REQUIRED',
    ],
    [
      'a malformed organization id',
      async () => rejection(await tokenFor(fx.orgA.users.owner), 'not-a-uuid'),
      'ORG_REQUIRED',
    ],
  ])('rejects %s', async (_name, run, code) => {
    expect(await run()).toBe(code);
  });

  it("rejects a user asking for ANOTHER organization's socket (not a member there)", async () => {
    expect(await rejection(await tokenFor(fx.orgB.users.owner), fx.orgA.id)).toBe('FORBIDDEN');
    expect(await rejection(await tokenFor(fx.orgA.users.owner), fx.orgB.id)).toBe('FORBIDDEN');
  });

  it('rejects a suspended member', async () => {
    const f = createFactories(systemDb);
    const user = await f.user({ issuer: issuer.issuer });
    const m = await f.membership(fx.orgA.id, user.id, { status: 'suspended' });
    expect(m.status).toBe('suspended');
    expect(await rejection(await tokenFor(user), fx.orgA.id)).toBe('FORBIDDEN');
  });
});

describe('tenant isolation of rooms and events', () => {
  it('delivers an event only to the sockets in the addressed room', async () => {
    const a = await openAs(fx.orgA.users.owner, fx.orgA.id);
    const a2 = await openAs(fx.orgA.users.employee, fx.orgA.id);
    const b = await openAs(fx.orgB.users.owner, fx.orgB.id);
    const rt = app.get(RealtimeService);

    await rt.publish(
      realtimeRooms.user(fx.orgA.id, fx.orgA.users.owner.id),
      'notification.created',
      { n: 1 },
    );
    await received(a, 'notification.created').toHaveLength(1);
    await expectSilence(a2, 'notification.created'); // same org, other user
    await expectSilence(b, 'notification.created'); // other org

    await rt.publish(realtimeRooms.org(fx.orgB.id), 'announcement.posted', { n: 2 });
    await received(b, 'announcement.posted').toHaveLength(1);
    await expectSilence(a, 'announcement.posted');
    await expectSilence(a2, 'announcement.posted');
  });

  it('a user can never join a room of another organization: raw room names, foreign ids and tricks all fail', async () => {
    const a = await openAs(fx.orgA.users.owner, fx.orgA.id);
    const foreignWorkspace = fx.orgB.workspace.id;
    const rt = app.get(RealtimeService);

    // 1. clients cannot name rooms: only typed resources are accepted
    for (const bad of [
      { room: realtimeRooms.org(fx.orgB.id) },
      { type: 'org', id: fx.orgB.id },
      { type: 'widget' }, // no id
      { type: 'Widget', id: foreignWorkspace }, // bad type shape
      { type: 'widget', id: 'not-a-uuid' },
      `org:${fx.orgB.id}`,
      null,
    ]) {
      const r = await ack<{ ok: boolean; code?: string }>(a.socket, 'subscribe', bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
    // 2. an unregistered resource type is refused (deny by default)
    expect(
      await ack(a.socket, 'subscribe', { type: 'secret_thing', id: fx.orgA.workspace.id }),
    ).toEqual({ ok: false, code: 'UNKNOWN_RESOURCE_TYPE' });
    // 3. a registered type, but the resource belongs to the other organization: the authorizer (RLS) says no
    expect(await ack(a.socket, 'subscribe', { type: 'widget', id: foreignWorkspace })).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });
    // 4. socket.io internals the client controls do not make it a member of anything
    a.socket.emit('join', realtimeRooms.org(fx.orgB.id));
    a.socket.emit('join', [realtimeRooms.user(fx.orgB.id, fx.orgB.users.owner.id)]);

    for (const room of [
      realtimeRooms.org(fx.orgB.id),
      realtimeRooms.user(fx.orgB.id, fx.orgB.users.owner.id),
      realtimeRooms.resource(fx.orgB.id, 'widget', foreignWorkspace),
    ]) {
      await rt.publish(room, 'leak.attempt', { room });
    }
    await expectSilence(a, 'leak.attempt');
  });

  it("a resource subscription is bound to the socket's own organization, even for an id that exists elsewhere", async () => {
    const a = await openAs(fx.orgA.users.owner, fx.orgA.id);
    const b = await openAs(fx.orgB.users.owner, fx.orgB.id);
    const rt = app.get(RealtimeService);

    expect(await ack(a.socket, 'subscribe', { type: 'widget', id: fx.orgA.workspace.id })).toEqual({
      ok: true,
    });
    await rt.publish(
      realtimeRooms.resource(fx.orgA.id, 'widget', fx.orgA.workspace.id),
      'widget.updated',
      { v: 1 },
    );
    await received(a, 'widget.updated').toHaveLength(1);
    await expectSilence(b, 'widget.updated');

    // B subscribing to A's workspace id is refused (RLS hides it) and gets nothing
    expect(await ack(b.socket, 'subscribe', { type: 'widget', id: fx.orgA.workspace.id })).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });

    expect(
      await ack(a.socket, 'unsubscribe', { type: 'widget', id: fx.orgA.workspace.id }),
    ).toEqual({ ok: true });
    await rt.publish(
      realtimeRooms.resource(fx.orgA.id, 'widget', fx.orgA.workspace.id),
      'widget.updated',
      { v: 2 },
    );
    await flush(a);
    expect(a.events.filter((e) => e.event === 'widget.updated')).toHaveLength(1); // still only v1
  });

  it('events published by ANOTHER process on the Valkey channel reach the right room; garbage is dropped', async () => {
    const a = await openAs(fx.orgA.users.owner, fx.orgA.id);
    const b = await openAs(fx.orgB.users.owner, fx.orgB.id);
    const envelope = (room: string, event: string) =>
      JSON.stringify({ room, event, data: { via: 'worker' } });

    await bus.publish(REALTIME_CHANNEL, 'not json');
    await bus.publish(REALTIME_CHANNEL, envelope('everyone', 'global.shout')); // not an org room
    await bus.publish(REALTIME_CHANNEL, envelope(realtimeRooms.org(fx.orgA.id), 'NOT VALID'));
    await bus.publish(
      REALTIME_CHANNEL,
      envelope(realtimeRooms.user(fx.orgA.id, fx.orgA.users.owner.id), 'notification.created'),
    );

    await received(a, 'notification.created').toHaveLength(1);
    expect(a.events.find((e) => e.event === 'notification.created')?.data).toEqual({
      via: 'worker',
    });
    await expectSilence(b, 'notification.created');
    expect(a.events.filter((e) => ['global.shout', 'NOT VALID'].includes(e.event))).toEqual([]);
  });

  it("REST read-state changes reach the user's own sockets (all tabs) and nobody else", async () => {
    const owner = fx.orgA.users.owner;
    const other = fx.orgA.users.employee;
    const tab1 = await openAs(owner, fx.orgA.id);
    const tab2 = await openAs(owner, fx.orgA.id);
    const colleague = await openAs(other, fx.orgA.id);
    const n = await withSystem(
      (tx) =>
        tx.notification.create({
          data: {
            organizationId: fx.orgA.id,
            recipientUserId: owner.id,
            eventType: 'task.assigned',
            category: 'task',
            dedupKey: `k-${Date.now()}`,
            title: { en: 'x' },
          },
        }),
      { db: systemDb, context: { orgId: fx.orgA.id, userId: owner.id } },
    );
    const res = await fetch(`${baseUrl}/api/v1/notifications/${n.id}/read`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await tokenFor(owner)}`, 'x-org-id': fx.orgA.id },
    });
    expect(res.status).toBe(200);
    await received(tab1, 'notification.read').toHaveLength(1);
    await received(tab2, 'notification.read').toHaveLength(1);
    expect(tab1.events.find((e) => e.event === 'notification.read')?.data).toMatchObject({
      id: n.id,
      unreadCount: 0,
    });
    await expectSilence(colleague, 'notification.read');
  });
});

describe('connection lifecycle', () => {
  it('ends the socket when the member is suspended (membership is re-checked while connected)', async () => {
    const f = createFactories(systemDb);
    const user = await f.user({ issuer: issuer.issuer });
    const m = await f.membership(fx.orgA.id, user.id);
    const o = await openAs(user, fx.orgA.id);
    const closed = new Promise<string>((resolve) => o.socket.once('disconnect', resolve));
    await withSystem(
      (tx) => tx.membership.update({ where: { id: m.id }, data: { status: 'suspended' } }),
      { db: systemDb, context: { orgId: fx.orgA.id } },
    );
    expect(await closed).toBe('io server disconnect');
  });

  it('ends the socket when its token expires', async () => {
    const o = await open(await tokenFor(fx.orgA.users.owner, { expiresIn: 2 }), fx.orgA.id);
    const closed = new Promise<string>((resolve) => o.socket.once('disconnect', resolve));
    expect(await closed).toBe('io server disconnect');
  });

  it('keeps at most maxSocketsPerUser sockets per user (the oldest is dropped)', async () => {
    const f = createFactories(systemDb);
    const user = await f.user({ issuer: issuer.issuer });
    await f.membership(fx.orgA.id, user.id);
    const first = await openAs(user, fx.orgA.id);
    const dropped = new Promise<void>((resolve) =>
      first.socket.once('disconnect', () => resolve()),
    );
    await openAs(user, fx.orgA.id);
    await openAs(user, fx.orgA.id);
    await openAs(user, fx.orgA.id);
    await dropped;
    expect(first.socket.connected).toBe(false);
  });
});
