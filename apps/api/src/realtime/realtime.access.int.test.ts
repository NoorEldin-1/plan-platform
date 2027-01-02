import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createDb, createSystemDb, type PrismaClient } from '@plan/database';
import { realtimeRooms } from '@plan/notifications';
import {
  createApiClient,
  createFactories,
  createTestIssuer,
  seedTwoOrgs,
  type ActingClient,
  type Factories,
  type TestIssuer,
  type TwoOrgsFixture,
  type UserHandle,
} from '@plan/testing';
import type { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { AUTH_CONFIG } from '../auth/auth.config.js';
import { DB } from '../database/database.module.js';
import { startValkey } from '../testing/valkey-container.js';
import { REALTIME_CONFIG } from './realtime.config.js';
import { RealtimeGateway } from './realtime.gateway.js';
import { RealtimeService } from './realtime.service.js';

// Access changes reach open sockets at once, on every instance. Two API instances share one Valkey, and the periodic
// check is an hour away: whatever these tests see was not its work. Changes go to the first instance, sockets are open
// on both.

const infra = inject('infra');
let valkey: Awaited<ReturnType<typeof startValkey>>;
let issuer: TestIssuer;
let db: PrismaClient;
let systemDb: PrismaClient;
let factories: Factories;
let fx: TwoOrgsFixture;
const apps: { app: INestApplication; url: string }[] = [];
const sockets: Socket[] = [];

const SOON = { timeout: 2000, interval: 25 };

beforeAll(async () => {
  valkey = await startValkey();
  issuer = await createTestIssuer();
  db = createDb({ connectionString: infra.appUrl, max: 8 });
  systemDb = createSystemDb({ connectionString: infra.migratorUrl, max: 4 });
  factories = createFactories(systemDb);
  fx = await seedTwoOrgs(factories, { issuer: issuer.issuer });
  for (let n = 0; n < 2; n += 1) {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DB)
      .useValue(db)
      .overrideProvider(AUTH_CONFIG)
      .useValue({ issuer: issuer.issuer, audience: issuer.audience, clockToleranceSeconds: 5 })
      .overrideProvider(REALTIME_CONFIG)
      .useValue({
        valkeyUrl: valkey.url,
        allowedOrigins: [],
        path: '/realtime',
        maxSocketsPerUser: 10,
        revalidateSeconds: 3600,
      })
      .compile();
    const app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    apps.push({ app, url: (await app.getUrl()).replace('[::1]', '127.0.0.1') });
  }
  // Flags of the organization: chat is off by default.
  const on = await owner().patch('/api/v1/settings/feature-flags', { flags: { chat: true } });
  expect(on.status, on.text).toBe(200);
  // The second instance listens on the bus: an event published on the first arrives there.
  const probe = await open(1, fx.orgA.users.owner);
  let arrived = false;
  probe.on('test.ready', () => (arrived = true));
  // (`expect.poll` only works inside a test.)
  const until = Date.now() + 15_000;
  while (!arrived && Date.now() < until) {
    await apps[0]!.app
      .get(RealtimeService)
      .publish(realtimeRooms.org(fx.orgA.id), 'test.ready', {});
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!arrived) throw new Error('the second instance never received an event from the bus');
});

afterEach(() => {
  for (const s of sockets.splice(0)) s.disconnect();
});

afterAll(async () => {
  for (const { app } of apps) await app.close();
  await Promise.allSettled([db?.$disconnect(), systemDb?.$disconnect(), issuer?.close()]);
  await valkey?.stop();
});

const owner = (): ActingClient =>
  createApiClient(apps[0]!.url, { issuer }).as(fx.orgA.users.owner, fx.orgA.id, {
    claims: { email_verified: true },
  });

async function open(instance: 0 | 1, user: UserHandle): Promise<Socket> {
  const token = await issuer.mint({ sub: user.sub, email: user.email, name: user.displayName });
  return new Promise((resolve, reject) => {
    const socket = connect(apps[instance]!.url, {
      path: '/realtime',
      transports: ['websocket'],
      reconnection: false,
      auth: { token, orgId: fx.orgA.id },
    });
    sockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

/** An employee of Org A's department with one socket on each instance. */
async function employeeOnBoth() {
  const user = await factories.user({ issuer: issuer.issuer });
  const membership = await factories.membership(fx.orgA.id, user.id);
  const grant = await factories.grantRole(fx.orgA.id, membership.id, 'employee', {
    type: 'department',
    id: fx.orgA.department.id,
  });
  return { user, membership, grant, sockets: [await open(0, user), await open(1, user)] };
}

/** How many sockets of an instance are in a room. */
const inRoom = (instance: 0 | 1, room: string): number => {
  const { io } = apps[instance]!.app.get(RealtimeGateway) as unknown as { io: Server };
  return io.sockets.adapter.rooms.get(room)?.size ?? 0;
};

describe('access changes reach open sockets at once', () => {
  it('suspending a member disconnects their sockets immediately', async () => {
    const e = await employeeOnBoth();
    const other = await open(1, fx.orgA.users.owner);
    const res = await owner().post(`/api/v1/members/${e.membership.id}/suspend`, {});
    expect(res.status, res.text).toBe(200);
    await expect.poll(() => e.sockets.map((s) => s.connected), SOON).toEqual([false, false]);
    expect(other.connected).toBe(true);
    await expect(open(1, e.user)).rejects.toThrow('FORBIDDEN');
  });

  it('removing a member disconnects their sockets immediately', async () => {
    const e = await employeeOnBoth();
    const res = await owner().delete(`/api/v1/members/${e.membership.id}`, { body: {} });
    expect(res.status, res.text).toBe(204);
    await expect.poll(() => e.sockets.map((s) => s.connected), SOON).toEqual([false, false]);
  });

  it('revoking project read leaves the project channel room without waiting for the interval', async () => {
    const e = await employeeOnBoth();
    const code = `RT${Date.now().toString(36).slice(-5)}`.toUpperCase();
    const project = await owner().post<{ id: string }>('/api/v1/projects', {
      title: 'Realtime access',
      code,
      departmentId: fx.orgA.department.id,
      ownerMembershipId: fx.orgA.memberships.owner.id,
      startDate: '2027-01-04',
      targetDate: '2027-02-04',
    });
    expect(project.status, project.text).toBe(201);
    const added = await owner().post(`/api/v1/projects/${project.body.id}/members`, {
      membershipId: e.membership.id,
      role: 'contributor',
    });
    expect(added.status, added.text).toBe(201);
    // The channel of a project comes into being when somebody's list is read.
    const list =
      await owner().get<{ id: string; projectId: string | null }[]>('/api/v1/chat/channels');
    const channel = list.body.find((c) => c.projectId === project.body.id)!;
    expect(channel, list.text).toBeDefined();
    const room = realtimeRooms.resource(fx.orgA.id, 'chat_channel', channel.id);
    for (const s of e.sockets) {
      expect(
        await s.timeout(5000).emitWithAck('subscribe', { type: 'chat_channel', id: channel.id }),
      ).toEqual({ ok: true });
    }
    expect([inRoom(0, room), inRoom(1, room)]).toEqual([1, 1]);

    const revoked = await owner().delete(
      `/api/v1/memberships/${e.membership.id}/grants/${e.grant.id}`,
    );
    expect(revoked.status, revoked.text).toBe(204);
    await expect.poll(() => [inRoom(0, room), inRoom(1, room)], SOON).toEqual([0, 0]);
    // They are still a member: the connection itself stays.
    expect(e.sockets.map((s) => s.connected)).toEqual([true, true]);
  });
});
