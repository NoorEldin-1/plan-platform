import { realtimeRooms } from '@plan/notifications';
import type { Server } from 'socket.io';
import { describe, expect, it } from 'vitest';
import { loadRealtimeConfig } from './realtime.config.js';
import { RealtimeService } from './realtime.service.js';
import { ResourceAuthorizers } from './resource-authorizers.js';

describe('loadRealtimeConfig', () => {
  it('has safe defaults: no origins, no Valkey, the /realtime path', () => {
    expect(loadRealtimeConfig({})).toEqual({
      valkeyUrl: undefined,
      allowedOrigins: [],
      path: '/realtime',
      maxSocketsPerUser: 10,
      revalidateSeconds: 60,
    });
  });

  it('reads origins and Valkey, trimming blanks', () => {
    const c = loadRealtimeConfig({
      ALLOWED_ORIGINS: 'http://localhost:3000, https://app.example.com ,',
      VALKEY_URL: ' redis://v:6379 ',
    });
    expect(c.allowedOrigins).toEqual(['http://localhost:3000', 'https://app.example.com']);
    expect(c.valkeyUrl).toBe('redis://v:6379');
  });

  it.each([
    [{ ALLOWED_ORIGINS: 'localhost:3000' }],
    [{ ALLOWED_ORIGINS: 'https://app.example.com/path' }],
    [{ REALTIME_MAX_SOCKETS_PER_USER: '0' }],
    [{ REALTIME_REVALIDATE_SECONDS: 'abc' }],
    [{ NODE_ENV: 'production', REALTIME_REVALIDATE_SECONDS: '121' }],
  ])('rejects invalid settings %j', (env) => {
    expect(() => loadRealtimeConfig(env)).toThrow();
  });
});

it('the longest check interval in production is two minutes; elsewhere an hour', () => {
  const at = (env: NodeJS.ProcessEnv) => loadRealtimeConfig(env).revalidateSeconds;
  expect(at({ NODE_ENV: 'production', REALTIME_REVALIDATE_SECONDS: '120' })).toBe(120);
  expect(at({ REALTIME_REVALIDATE_SECONDS: '3600' })).toBe(3600);
});

describe('ResourceAuthorizers', () => {
  it('is deny by default and registers a type once', async () => {
    const registry = new ResourceAuthorizers();
    expect(registry.get('project')).toBeUndefined();
    registry.register('project', async () => true);
    expect(registry.types()).toEqual(['project']);
    expect(await registry.get('project')!({ type: 'project' } as never)).toBe(true);
    expect(() => registry.register('project', async () => false)).toThrow(/already registered/);
    expect(() => registry.register('Bad-Type', async () => false)).toThrow(/lower_snake_case/);
  });
});

describe('RealtimeService.deliver (shared by the Valkey subscriber and the in-process path)', () => {
  const ORG = '3b241101-e2bb-4255-8caf-4136c566a962';
  const USER = '5f8a2a40-6a8f-4b6e-8f36-0d6c4b2f9c11';
  const PROJECT = '9d1c2f3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

  function fakeIo() {
    const log: string[] = [];
    const io = {
      to: (room: string) => ({ emit: (event: string) => log.push(`emit ${room} ${event}`) }),
      in: (room: string) => ({
        socketsLeave: (r: string) => log.push(`leave ${room} ${r}`),
        disconnectSockets: (close: boolean) => log.push(`disconnect ${room} ${close}`),
      }),
    } as unknown as Server;
    return { io, log };
  }
  async function bound() {
    const service = new RealtimeService({
      valkeyUrl: undefined,
      allowedOrigins: [],
      path: '/realtime',
      maxSocketsPerUser: 10,
      revalidateSeconds: 60,
    });
    const fake = fakeIo();
    await service.bind(fake.io);
    return { service, log: fake.log };
  }

  it('emits an ordinary event to its room', async () => {
    const { service, log } = await bound();
    service.deliver({ room: realtimeRooms.org(ORG), event: 'org.broadcast', data: {} });
    expect(log).toEqual([`emit ${realtimeRooms.org(ORG)} org.broadcast`]);
  });

  it('turns the eviction control event into a room leave, never an emit', async () => {
    const { service, log } = await bound();
    const room = realtimeRooms.resource(ORG, 'portal_project', PROJECT);
    service.deliver({
      room: realtimeRooms.user(ORG, USER),
      event: 'realtime.evict',
      data: { room },
    });
    expect(log).toEqual([`leave ${realtimeRooms.user(ORG, USER)} ${room}`]);
  });

  it('the in-process publish path evicts too (no Valkey)', async () => {
    const { service, log } = await bound();
    const room = realtimeRooms.resource(ORG, 'portal_project', PROJECT);
    await service.publish(realtimeRooms.user(ORG, USER), 'realtime.evict', { room });
    expect(log).toEqual([`leave ${realtimeRooms.user(ORG, USER)} ${room}`]);
  });

  it('the disconnect and re-check control events act on the room and are never emitted', async () => {
    const { service, log } = await bound();
    service.onRevalidate((room) => log.push(`recheck ${room}`));
    service.deliver({
      room: realtimeRooms.user(ORG, USER),
      event: 'realtime.disconnect',
      data: {},
    });
    service.deliver({ room: realtimeRooms.org(ORG), event: 'realtime.revalidate', data: {} });
    expect(log).toEqual([
      `disconnect ${realtimeRooms.user(ORG, USER)} true`,
      `recheck ${realtimeRooms.org(ORG)}`,
    ]);
  });

  it('disconnectUser, revalidateUser and revalidateOrganization act on this instance without Valkey', async () => {
    const { service, log } = await bound();
    service.onRevalidate((room) => log.push(`recheck ${room}`));
    service.disconnectUser(ORG, USER);
    service.revalidateUser(ORG, USER);
    service.revalidateOrganization(ORG);
    expect(log).toEqual([
      `disconnect ${realtimeRooms.user(ORG, USER)} true`,
      `recheck ${realtimeRooms.user(ORG, USER)}`,
      `recheck ${realtimeRooms.org(ORG)}`,
    ]);
  });

  it('drops a malformed eviction payload without emitting it', async () => {
    const { service, log } = await bound();
    service.deliver({ room: realtimeRooms.user(ORG, USER), event: 'realtime.evict', data: {} });
    expect(log).toEqual([]);
  });
});
