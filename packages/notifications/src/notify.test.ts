import { describe, expect, it } from 'vitest';
import {
  InvalidNotificationError,
  NOTIFY_LIMITS,
  categoryOf,
  channelEnabled,
  parseNotificationRequest,
  pickText,
  validateNotifyContent,
} from './index.js';

const UID = '11111111-1111-4111-8111-111111111111';
const base = { eventType: 'approval.requested', title: { en: 'Approve it', ar: 'وافق' } };
const request = (over: Record<string, unknown> = {}) => ({
  version: 1,
  ...base,
  recipients: [{ userId: UID, email: 'a@example.com', locale: 'en' }],
  ...over,
});

describe('categoryOf / channelEnabled', () => {
  it('derives the category from the event prefix, with aliases and a system fallback', () => {
    expect(categoryOf('approval.requested')).toBe('approval');
    expect(categoryOf('comment.created')).toBe('mention');
    expect(categoryOf('weird.thing')).toBe('system');
    expect(categoryOf('task.assigned', 'critical')).toBe('critical');
    expect(() => categoryOf('task.assigned', 'nope')).toThrow(/Unknown notification category/);
  });

  it('uses defaults, then stored choices, and never lets a required category be switched off', () => {
    expect(channelEnabled('task', 'email', [])).toBe(false);
    expect(
      channelEnabled('task', 'email', [{ category: 'task', channel: 'email', enabled: true }]),
    ).toBe(true);
    expect(
      channelEnabled('approval', 'in_app', [
        { category: 'approval', channel: 'in_app', enabled: false },
      ]),
    ).toBe(false);
    expect(
      channelEnabled('security', 'email', [
        { category: 'security', channel: 'email', enabled: false },
      ]),
    ).toBe(true);
  });
});

describe('validateNotifyContent', () => {
  it('accepts a complete notification and normalizes the resource id', () => {
    const out = validateNotifyContent({
      ...base,
      body: { en: 'b' },
      link: '/approvals/1',
      resource: { type: 'approval', id: UID.toUpperCase() },
      dedupKey: 'k',
    });
    expect(out).toMatchObject({
      category: 'approval',
      link: '/approvals/1',
      resource: { id: UID },
      dedupKey: 'k',
      data: {},
    });
  });

  it.each([
    ['event type', { eventType: 'Approval' }],
    ['event without domain', { eventType: 'approval' }],
    ['absolute link', { link: 'https://evil.example/x' }],
    ['protocol-relative link', { link: '//evil.example/x' }],
    ['backslash link', { link: '/\\evil.example' }],
    ['javascript link', { link: 'javascript:alert(1)' }],
    ['missing title', { title: undefined }],
    ['empty english title', { title: { en: ' ' } }],
    ['long title', { title: { en: 'x'.repeat(NOTIFY_LIMITS.title + 1) } }],
    ['bad resource', { resource: { type: 'Task', id: 'nope' } }],
    ['empty dedup key', { dedupKey: '' }],
    ['huge data', { data: { blob: 'x'.repeat(NOTIFY_LIMITS.dataBytes) } }],
    ['unknown category', { category: 'bogus' }],
  ])('rejects %s', (_name, over) => {
    expect(() => validateNotifyContent({ ...base, ...over } as never)).toThrow(
      InvalidNotificationError,
    );
  });
});

describe('parseNotificationRequest', () => {
  it('parses and de-duplicates recipients', () => {
    const parsed = parseNotificationRequest(
      request({
        recipients: [
          { userId: UID, email: 'a@example.com', locale: 'ar' },
          { userId: UID.toUpperCase(), email: 'a@example.com', locale: 'ar' },
        ],
      }),
    );
    expect(parsed.recipients).toHaveLength(1);
    expect(parsed.category).toBe('approval');
  });

  it.each([
    ['wrong version', { version: 2 }],
    ['no recipients', { recipients: [] }],
    [
      'too many recipients',
      {
        recipients: Array.from({ length: NOTIFY_LIMITS.recipients + 1 }, () => ({
          userId: UID,
          email: 'a@example.com',
          locale: 'en',
        })),
      },
    ],
    ['bad e-mail', { recipients: [{ userId: UID, email: 'nope', locale: 'en' }] }],
    [
      'header-splitting e-mail',
      { recipients: [{ userId: UID, email: 'a@example.com\r\nBcc: x@example.com', locale: 'en' }] },
    ],
    ['bad locale', { recipients: [{ userId: UID, email: 'a@example.com', locale: 'fr' }] }],
    ['bad user id', { recipients: [{ userId: 'x', email: 'a@example.com', locale: 'en' }] }],
  ])('rejects %s', (_name, over) => {
    expect(() => parseNotificationRequest(request(over))).toThrow(InvalidNotificationError);
  });

  it('rejects non-objects', () => {
    expect(() => parseNotificationRequest(null)).toThrow(InvalidNotificationError);
    expect(() => parseNotificationRequest('x')).toThrow(InvalidNotificationError);
  });
});

describe('pickText', () => {
  it('prefers Arabic for ar and falls back to English', () => {
    expect(pickText({ en: 'E', ar: 'A' }, 'ar')).toBe('A');
    expect(pickText({ en: 'E' }, 'ar')).toBe('E');
    expect(pickText({ en: 'E', ar: 'A' }, 'en')).toBe('E');
  });
});
