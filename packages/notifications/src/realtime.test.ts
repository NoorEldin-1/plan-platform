import { describe, expect, it } from 'vitest';
import {
  REALTIME_CHANNEL,
  createRealtimePublisher,
  parseEnvelope,
  realtimeRooms,
  roomOrganization,
} from './index.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

describe('realtime rooms', () => {
  it('always start with the organization id', () => {
    expect(realtimeRooms.org(ORG)).toBe(`org:${ORG}`);
    expect(realtimeRooms.user(ORG, USER)).toBe(`org:${ORG}:user:${USER}`);
    expect(realtimeRooms.resource(ORG, 'project', USER)).toBe(`org:${ORG}:res:project:${USER}`);
    for (const room of [
      realtimeRooms.org(ORG),
      realtimeRooms.user(ORG, USER),
      realtimeRooms.resource(ORG, 'task', USER),
    ]) {
      expect(roomOrganization(room)).toBe(ORG);
    }
  });

  it('refuses malformed ids and types', () => {
    expect(() => realtimeRooms.org('x')).toThrow();
    expect(() => realtimeRooms.user(ORG, 'a:b')).toThrow();
    expect(() => realtimeRooms.resource(ORG, 'Bad:Type', USER)).toThrow();
  });

  it('roomOrganization rejects rooms that are not org scoped', () => {
    expect(roomOrganization('global')).toBeUndefined();
    expect(roomOrganization('org:not-a-uuid')).toBeUndefined();
  });
});

describe('publisher and envelope', () => {
  it('publishes a JSON envelope on the shared channel', async () => {
    const sent: [string, string][] = [];
    const pub = createRealtimePublisher({ publish: async (c, m) => void sent.push([c, m]) });
    await pub.publish(realtimeRooms.user(ORG, USER), 'notification.created', { id: 1 });
    expect(sent[0]![0]).toBe(REALTIME_CHANNEL);
    expect(parseEnvelope(sent[0]![1])).toEqual({
      room: `org:${ORG}:user:${USER}`,
      event: 'notification.created',
      data: { id: 1 },
    });
  });

  it('refuses rooms outside an organization and bad event names', async () => {
    const pub = createRealtimePublisher({ publish: async () => undefined });
    await expect(pub.publish('everyone', 'a.b', {})).rejects.toThrow();
    await expect(pub.publish(realtimeRooms.org(ORG), 'Bad Event', {})).rejects.toThrow();
  });

  it('drops garbage received from the channel', () => {
    expect(parseEnvelope('not json')).toBeUndefined();
    expect(parseEnvelope('null')).toBeUndefined();
    expect(parseEnvelope(JSON.stringify({ room: 'all', event: 'a.b' }))).toBeUndefined();
    expect(parseEnvelope(JSON.stringify({ room: `org:${ORG}`, event: 'NOPE' }))).toBeUndefined();
  });
});
