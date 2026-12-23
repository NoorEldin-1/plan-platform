import { describe, expect, it } from 'vitest';
import { OrgApiError, type OrgTransport } from '../api/org';
import { createHttpNotificationsApi } from './api';

function fake(status: number, body: unknown) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const transport: OrgTransport = {
    async request(method, path, b) {
      calls.push({ method, path, body: b });
      return { status, body };
    },
  };
  return { calls, api: createHttpNotificationsApi(transport) };
}

describe('createHttpNotificationsApi', () => {
  it('maps every operation to its endpoint', async () => {
    const { api, calls } = fake(200, { unreadCount: 3, items: [], nextCursor: null });
    await api.list({ status: 'unread', limit: 10, cursor: 'abc' });
    await api.list();
    expect(await api.unreadCount()).toBe(3);
    await api.markRead('a/b');
    await api.markUnread('x');
    await api.markAllRead();
    await api.preferences();
    await api.setPreference({ category: 'task', channel: 'email', enabled: true });
    await api.deliveries({ status: 'failed', limit: 5 });
    await api.pushSetup();
    await api.savePush({ endpoint: 'e', p256dh: 'p', auth: 'a' });
    await api.removePush('e');
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /notifications?status=unread&limit=10&cursor=abc',
      'GET /notifications',
      'GET /notifications/unread-count',
      'POST /notifications/a%2Fb/read',
      'POST /notifications/x/unread',
      'POST /notifications/read-all',
      'GET /notifications/preferences',
      'PUT /notifications/preferences',
      'GET /notifications/deliveries?status=failed&limit=5',
      'GET /notifications/push',
      'POST /notifications/push/subscriptions',
      'POST /notifications/push/subscriptions/remove',
    ]);
    expect(calls[7]?.body).toEqual({ category: 'task', channel: 'email', enabled: true });
  });

  it('turns API errors into OrgApiError with the stable code', async () => {
    const { api } = fake(422, {
      error: { code: 'NOTIFICATION_CATEGORY_REQUIRED', message: 'nope' },
    });
    const err = await api
      .setPreference({ category: 'security', channel: 'email', enabled: false })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 422, code: 'NOTIFICATION_CATEGORY_REQUIRED' });
    const unknown = await fake(500, undefined)
      .api.list()
      .catch((e: unknown) => e);
    expect(unknown).toMatchObject({ status: 500, code: 'UNKNOWN' });
  });
});
