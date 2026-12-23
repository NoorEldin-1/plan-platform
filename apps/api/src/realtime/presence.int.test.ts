import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startValkey } from '../testing/valkey-container.js';
import { PresenceService } from './presence.service.js';
import type { RealtimeService } from './realtime.service.js';

// Two API instances share one Valkey: who is connected to either is online for both.

let valkey: Awaited<ReturnType<typeof startValkey>>;
let redis: Redis;
const org = randomUUID();
const [ann, bob] = [randomUUID(), randomUUID()];
const instance = (connection?: Redis) =>
  new PresenceService({ valkey: connection } as unknown as RealtimeService);

beforeAll(async () => {
  valkey = await startValkey();
  redis = new Redis(valkey.url);
  await redis.ping();
});
afterAll(async () => {
  await redis?.quit();
  await valkey?.stop();
});

it('knows the people of every instance, once, and forgets who left', async () => {
  const [a, b] = [instance(redis), instance(redis)];
  a.connected(org, ann);
  a.connected(org, ann);
  b.connected(org, bob);
  await expect.poll(async () => (await a.online(org)).sort()).toEqual([ann, bob].sort());
  expect(await a.online(randomUUID())).toEqual([]);
  a.disconnected(org, ann);
  expect(await b.online(org), 'one of two tabs closed').toContain(ann);
  a.disconnected(org, ann);
  await expect.poll(() => b.online(org)).toEqual([bob]);
});

it('forgets the people of an instance that died', async () => {
  const gone = randomUUID();
  await redis.zadd(`plan:presence:${org}`, Date.now() - 1, gone);
  expect(await instance(redis).online(org)).not.toContain(gone);
});

it('works alone without Valkey', async () => {
  const p = instance();
  p.connected(org, ann);
  expect(await p.online(org)).toEqual([ann]);
  p.disconnected(org, ann);
  p.disconnected(org, ann);
  expect(await p.online(org)).toEqual([]);
});
