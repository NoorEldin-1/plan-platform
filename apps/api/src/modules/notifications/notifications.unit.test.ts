import { describe, expect, it } from 'vitest';
import { NotificationsService } from './notifications.service.js';
import {
  listDeliveriesQuery,
  listNotificationsQuery,
  setPreferenceBody,
} from './notifications.schemas.js';

describe('query and body schemas', () => {
  it('apply defaults and bounds', () => {
    expect(listNotificationsQuery.parse({})).toEqual({ status: 'all', limit: 30 });
    expect(listNotificationsQuery.parse({ limit: '100', status: 'unread' })).toMatchObject({
      limit: 100,
      status: 'unread',
    });
    expect(listDeliveriesQuery.parse({})).toMatchObject({ status: 'failed' });
  });

  it.each([
    [() => listNotificationsQuery.parse({ limit: 101 })],
    [() => listNotificationsQuery.parse({ status: 'archived' })],
    [() => listNotificationsQuery.parse({ unknown: 1 })],
    [() => setPreferenceBody.parse({ category: 'task', channel: 'sms', enabled: true })],
    [() => setPreferenceBody.parse({ category: 'task', channel: 'email', enabled: 'yes' })],
    [
      () =>
        setPreferenceBody.parse({ category: 'task', channel: 'email', enabled: true, extra: 1 }),
    ],
  ])('reject malformed input %#', (run) => {
    expect(run).toThrow();
  });
});

describe('NotificationsService.notify (recipient resolution)', () => {
  const U1 = '11111111-1111-4111-8111-111111111111';
  const U2 = '22222222-2222-4222-8222-222222222222';
  const created: unknown[] = [];
  const tx = {
    membership: {
      findMany: async (args: { where: { userId: { in: string[] } } }) => {
        const asked = args.where.userId.in;
        return asked
          .filter((id) => id === U1)
          .map((id) => ({ user: { id, email: 'one@example.com', locale: 'fr' } }));
      },
    },
    organization: { findUnique: async () => ({ name: 'Acme' }) },
    outboxEvent: { create: async (args: unknown) => (created.push(args), { id: 'evt-1' }) },
  };
  const service = new NotificationsService({} as never, {} as never);

  it('keeps only active members, de-duplicates, falls back to English for unsupported locales', async () => {
    const result = await service.notify(
      tx as never,
      { organizationId: 'org', correlationId: 'c1' },
      { eventType: 'task.assigned', recipients: [U1.toUpperCase(), U1, U2], title: { en: 'T' } },
    );
    expect(result).toEqual({ eventId: 'evt-1', recipientCount: 1 });
    const data = (
      created[0] as {
        data: {
          eventType: string;
          correlationId: string;
          payload: { recipients: unknown[]; category: string };
        };
      }
    ).data;
    expect(data).toMatchObject({ eventType: 'notification.requested', correlationId: 'c1' });
    expect(data.payload.recipients).toEqual([
      { userId: U1, email: 'one@example.com', locale: 'en' },
    ]);
    expect(data.payload.category).toBe('task');
  });

  it('does nothing for an empty recipient list or when nobody is an active member', async () => {
    created.length = 0;
    expect(
      await service.notify(
        tx as never,
        { organizationId: 'org' },
        { eventType: 'task.assigned', recipients: [], title: { en: 'T' } },
      ),
    ).toEqual({ eventId: null, recipientCount: 0 });
    expect(
      await service.notify(
        tx as never,
        { organizationId: 'org' },
        { eventType: 'task.assigned', recipients: [U2], title: { en: 'T' } },
      ),
    ).toEqual({ eventId: null, recipientCount: 0 });
    expect(created).toEqual([]);
  });
});
