import { describe, expect, it } from 'vitest';
import { loadRealtimeConfig } from './realtime.config.js';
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
  ])('rejects invalid settings %j', (env) => {
    expect(() => loadRealtimeConfig(env)).toThrow();
  });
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
