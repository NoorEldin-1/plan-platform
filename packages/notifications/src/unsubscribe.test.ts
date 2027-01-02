import { describe, expect, it } from 'vitest';
import { deriveSealKey, seal } from './seal.js';
import {
  UNSUBSCRIBE_SEAL_PURPOSE,
  UNSUBSCRIBE_TTL_DAYS,
  canUnsubscribe,
  makeUnsubscribeToken,
  readUnsubscribeToken,
  type UnsubscribeTarget,
} from './unsubscribe.js';

const SECRET = 'a-secret-that-is-long-enough-for-a-test';
const key = deriveSealKey(SECRET, UNSUBSCRIBE_SEAL_PURPOSE);
const target: UnsubscribeTarget = {
  organizationId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
  category: 'mention',
};
const NOW = new Date('2027-01-02T00:00:00Z');
const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

describe('unsubscribe token', () => {
  it('comes back as it went in, and shows nothing of it', () => {
    const token = makeUnsubscribeToken(key, target, NOW);
    expect(readUnsubscribeToken(key, token, NOW)).toEqual(target);
    for (const part of token.split('.'))
      expect(Buffer.from(part, 'base64url').toString('latin1')).not.toMatch(/mention|1111|2222/);
  });

  it('works until it expires', () => {
    const token = makeUnsubscribeToken(key, target, NOW);
    expect(readUnsubscribeToken(key, token, later(UNSUBSCRIBE_TTL_DAYS - 1))).toEqual(target);
    expect(readUnsubscribeToken(key, token, later(UNSUBSCRIBE_TTL_DAYS))).toBeNull();
  });

  it('refuses forged, changed and foreign values', () => {
    const token = makeUnsubscribeToken(key, target, NOW);
    const other = deriveSealKey(SECRET, 'invitation-token');
    const sealed = (value: unknown) => seal(key, JSON.stringify(value), 'unsubscribe:v1');
    const exp = NOW.getTime() / 1000 + 60;
    const ids = { o: target.organizationId, u: target.userId };
    for (const bad of [
      undefined,
      ['x'],
      '',
      'v1.a.b.c',
      `${token.slice(0, -2)}AA`,
      'x'.repeat(5000),
      makeUnsubscribeToken(other, target, NOW),
      seal(key, JSON.stringify({ ...ids, c: 'mention', exp }), 'another:purpose'),
      seal(key, 'not json', 'unsubscribe:v1'),
      sealed(null),
      sealed({ ...ids, c: 'mention' }),
      sealed({ ...ids, c: 'nope', exp }),
      sealed({ ...ids, c: 'security', exp }),
      sealed({ o: 'x', u: target.userId, c: 'mention', exp }),
    ])
      expect(readUnsubscribeToken(key, bad, NOW), String(bad).slice(0, 40)).toBeNull();
  });

  it('required categories have no link', () => {
    expect(canUnsubscribe('security')).toBe(false);
    expect(canUnsubscribe('critical')).toBe(false);
    expect(canUnsubscribe('approval')).toBe(true);
  });
});
