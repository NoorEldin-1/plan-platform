import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { withSystem, withTenant } from '@plan/database';
import { makeUnsubscribeToken } from '@plan/notifications';
import { expectForbidden, expectUnauthorized } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { INVITATIONS_CONFIG, type InvitationsConfig } from '../invitations/index.js';
import { NotificationsService } from './notifications.service.js';
import type {
  DeliveryPage,
  NotificationItem,
  NotificationPage,
  PreferenceItem,
} from './notifications.schemas.js';

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

/** Creates a notification the way the worker does (a tenant transaction as the RECIPIENT, via the owner role). */
async function seed(
  orgId: string,
  userId: string,
  n: number,
  over: { readAt?: Date | null; eventType?: string } = {},
) {
  return withSystem(
    (tx) =>
      tx.notification.create({
        data: {
          organizationId: orgId,
          recipientUserId: userId,
          eventType: over.eventType ?? 'task.assigned',
          category: 'task',
          dedupKey: `seed-${randomUUID()}`,
          title: { en: `Notification ${n}`, ar: `إشعار ${n}` },
          link: `/tasks/${n}`,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)),
          readAt: over.readAt ?? null,
        },
      }),
    { db: h.systemDb, context: { orgId, userId } },
  );
}

describe('authentication', () => {
  it('401 without a token and 400 without an organization', async () => {
    await expectUnauthorized(await h.api.anonymous(h.fx.orgA.id).get('notifications'));
    expect((await h.api.as(h.fx.orgA.users.owner, null).get('notifications')).status).toBe(400);
  });

  it('403 for a user of another organization naming this organization', async () => {
    await expectForbidden(await h.api.as(h.fx.orgB.users.owner, h.fx.orgA.id).get('notifications'));
  });
});

describe('inbox', () => {
  it("lists the caller's notifications newest first with an unread count, and paginates by cursor", async () => {
    const t = await h.freshOrg('Inbox');
    const me = t.owner.user;
    for (let i = 1; i <= 5; i += 1)
      await seed(t.org.id, me.id, i, i === 1 ? { readAt: new Date() } : {});
    const api = h.api.as(me, t.org.id);

    const first = await api.get<NotificationPage>('notifications', { query: { limit: 2 } });
    expect(first.status).toBe(200);
    expect(first.body.items.map((i) => i.title.en)).toEqual(['Notification 5', 'Notification 4']);
    expect(first.body.unreadCount).toBe(4);
    expect(first.body.nextCursor).toBeTruthy();
    expect(first.body.items[0]).toMatchObject({
      link: '/tasks/5',
      readAt: null,
      title: { ar: 'إشعار 5' },
    });

    const second = await api.get<NotificationPage>('notifications', {
      query: { limit: 2, cursor: first.body.nextCursor! },
    });
    expect(second.body.items.map((i) => i.title.en)).toEqual(['Notification 3', 'Notification 2']);
    const third = await api.get<NotificationPage>('notifications', {
      query: { limit: 2, cursor: second.body.nextCursor! },
    });
    expect(third.body.items.map((i) => i.title.en)).toEqual(['Notification 1']);
    expect(third.body.nextCursor).toBeNull();

    const unread = await api.get<NotificationPage>('notifications', {
      query: { status: 'unread' },
    });
    expect(unread.body.items).toHaveLength(4);
    const read = await api.get<NotificationPage>('notifications', { query: { status: 'read' } });
    expect(read.body.items.map((i) => i.title.en)).toEqual(['Notification 1']);
    expect(
      (await api.get<{ unreadCount: number }>('notifications/unread-count')).body.unreadCount,
    ).toBe(4);
  });

  it('rejects unknown query parameters and malformed cursors/ids', async () => {
    const api = h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
    expect((await api.get('notifications', { query: { stauts: 'unread' } })).status).toBe(422);
    expect((await api.get('notifications', { query: { limit: 0 } })).status).toBe(422);
    expect((await api.get('notifications', { query: { cursor: '!!' } })).status).toBe(400);
    expect((await api.post('notifications/not-a-uuid/read')).status).toBe(400);
  });

  it('marks one read, back to unread, and all read; every change reports the new unread count', async () => {
    const t = await h.freshOrg('ReadState');
    const me = t.owner.user;
    const a = await seed(t.org.id, me.id, 1);
    await seed(t.org.id, me.id, 2);
    const api = h.api.as(me, t.org.id);

    const read = await api.post<NotificationItem & { unreadCount: number }>(
      `notifications/${a.id}/read`,
    );
    expect(read.status).toBe(200);
    expect(read.body.readAt).toBeTruthy();
    expect(read.body.unreadCount).toBe(1);
    const unread = await api.post<NotificationItem & { unreadCount: number }>(
      `notifications/${a.id}/unread`,
    );
    expect(unread.body).toMatchObject({ readAt: null, unreadCount: 2 });

    const all = await api.post<{ updated: number; unreadCount: number }>('notifications/read-all');
    expect(all.body).toEqual({ updated: 2, unreadCount: 0 });
    expect((await api.post<{ updated: number }>('notifications/read-all')).body.updated).toBe(0);
  });
});

describe('tenant and user isolation', () => {
  it("a colleague in the same organization sees nothing and cannot touch someone else's notification", async () => {
    const t = await h.freshOrg('Colleague');
    const alice = t.owner.user;
    const bob = (await t.addMember('employee')).user;
    const secret = await seed(t.org.id, alice.id, 1);

    const asBob = h.api.as(bob, t.org.id);
    expect((await asBob.get<NotificationPage>('notifications')).body).toMatchObject({
      items: [],
      unreadCount: 0,
    });
    expect((await asBob.post(`notifications/${secret.id}/read`)).status).toBe(404);
    expect((await asBob.post(`notifications/${secret.id}/unread`)).status).toBe(404);
    expect((await asBob.post<{ updated: number }>('notifications/read-all')).body.updated).toBe(0);
    // Alice's notification is still unread: Bob's read-all did not touch it.
    expect(
      (await h.api.as(alice, t.org.id).get<NotificationPage>('notifications')).body.unreadCount,
    ).toBe(1);
  });

  it('another organization never sees a notification, even for a user that is a member of both', async () => {
    const a = await h.freshOrg('IsoA');
    const b = await h.freshOrg('IsoB');
    const both = a.owner.user;
    await h.factories.membership(b.org.id, both.id);
    await h.factories.grantRole(
      b.org.id,
      (
        await withSystem(
          (tx) =>
            tx.membership.findFirstOrThrow({
              where: { userId: both.id, organizationId: b.org.id },
            }),
          { db: h.systemDb, context: { orgId: b.org.id } },
        )
      ).id,
      'employee',
      { type: 'organization' },
    );
    const n = await seed(a.org.id, both.id, 1);

    const inB = h.api.as(both, b.org.id);
    expect((await inB.get<NotificationPage>('notifications')).body.items).toEqual([]);
    expect((await inB.post(`notifications/${n.id}/read`)).status).toBe(404);
    const inA = await h.api.as(both, a.org.id).get<NotificationPage>('notifications');
    expect(inA.body.items.map((i) => i.id)).toEqual([n.id]);
  });
});

describe('preferences', () => {
  it('returns every category with defaults, stores a toggle per user, and keeps required categories on', async () => {
    const t = await h.freshOrg('Prefs');
    const me = t.owner.user;
    const api = h.api.as(me, t.org.id);

    const initial = await api.get<PreferenceItem[]>('notifications/preferences');
    expect(initial.status).toBe(200);
    const task = initial.body.find((p) => p.category === 'task')!;
    expect(task.channels).toEqual({
      in_app: { enabled: true, default: true },
      email: { enabled: false, default: false },
    });
    expect(initial.body.find((p) => p.category === 'security')).toMatchObject({ required: true });

    const updated = await api.put<PreferenceItem[]>('notifications/preferences', {
      category: 'task',
      channel: 'email',
      enabled: true,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.find((p) => p.category === 'task')!.channels.email.enabled).toBe(true);
    // idempotent upsert
    expect(
      (
        await api.put('notifications/preferences', {
          category: 'task',
          channel: 'email',
          enabled: false,
        })
      ).status,
    ).toBe(200);
    expect(
      (await api.get<PreferenceItem[]>('notifications/preferences')).body.find(
        (p) => p.category === 'task',
      )!.channels.email.enabled,
    ).toBe(false);

    const required = await api.put<{ error: { code: string } }>('notifications/preferences', {
      category: 'security',
      channel: 'email',
      enabled: false,
    });
    expect(required.status).toBe(422);
    expect(required.body.error.code).toBe('NOTIFICATION_CATEGORY_REQUIRED');
    expect(
      (
        await api.put('notifications/preferences', {
          category: 'nope',
          channel: 'email',
          enabled: true,
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await api.put('notifications/preferences', {
          category: 'task',
          channel: 'sms',
          enabled: true,
        })
      ).status,
    ).toBe(422);

    // another member's view is untouched, and so is the same user's view in another org
    const other = await t.addMember('employee');
    expect(
      (
        await h.api.as(other.user, t.org.id).get<PreferenceItem[]>('notifications/preferences')
      ).body.find((p) => p.category === 'task')!.channels.email.enabled,
    ).toBe(false);
    const stored = await withTenant(t.org.id, me.id, (tx) => tx.notificationPreference.count(), {
      db: h.db,
    });
    expect(stored).toBe(1);
  });
});

describe('unsubscribe from an e-mail', () => {
  const key = () =>
    h.app.get<InvitationsConfig>(INVITATIONS_CONFIG, { strict: false }).unsubscribeKey;
  const path = (token: string) => `notifications/unsubscribe?token=${encodeURIComponent(token)}`;
  const setup = async (name: string) => {
    const t = await h.freshOrg(name);
    const me = t.owner.user;
    const mention = async () =>
      (await h.api.as(me, t.org.id).get<PreferenceItem[]>('notifications/preferences')).body.find(
        (p) => p.category === 'mention',
      )!.channels;
    const audited = () =>
      withTenant(
        t.org.id,
        me.id,
        (tx) => tx.auditLog.count({ where: { operation: 'notification.unsubscribe' } }),
        { db: h.db },
      );
    const target = { organizationId: t.org.id, userId: me.id, category: 'mention' as const };
    return { t, me, mention, audited, target };
  };
  const anon = () => h.api.anonymous();

  it('one-click unsubscribe disables the category, without signing in, as often as it is sent', async () => {
    const { mention, audited, target } = await setup('Unsubscribe');
    const token = makeUnsubscribeToken(key(), target);

    // opening the link changes nothing: mail scanners do it all the time
    const shown = await anon().get<{ category: string }>(path(token));
    expect([shown.status, shown.body]).toEqual([200, { category: 'mention' }]);
    expect((await mention()).email.enabled).toBe(true);
    const page = await anon().fetch(path(token), {
      headers: { accept: 'text/html' },
      redirect: 'manual',
    });
    expect(page.status).toBe(302);
    expect(page.headers.get('location')).toMatch(/\/unsubscribe\?token=v1\./);

    // exactly what a mail provider posts
    const post = () =>
      anon().fetch(path(token), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click',
      });
    const first = await post();
    const again = await post();
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(await again.text()).toBe(await first.text());
    expect(await mention()).toMatchObject({ email: { enabled: false }, in_app: { enabled: true } });
    expect(await audited()).toBe(1);
  });

  it('rejects tampered, foreign and expired tokens and changes nothing', async () => {
    const { mention, audited, target } = await setup('Tampered');
    const good = makeUnsubscribeToken(key(), target);
    const expired = makeUnsubscribeToken(key(), target, new Date(Date.now() - 181 * 86_400_000));
    const foreign = makeUnsubscribeToken(Buffer.alloc(32, 7), target);
    for (const token of [`${good.slice(0, -3)}AAA`, expired, foreign, 'x', '']) {
      const res = await anon().post<{ error: { code: string } }>(path(token));
      expect([res.status, res.body.error.code]).toEqual([400, 'UNSUBSCRIBE_LINK_INVALID']);
      expect((await anon().get(path(token))).status).toBe(400);
    }
    expect((await mention()).email.enabled).toBe(true);
    expect(await audited()).toBe(0);
  });

  it('answers the same for somebody who is not a member any more', async () => {
    const { target } = await setup('Gone');
    const token = makeUnsubscribeToken(key(), { ...target, userId: randomUUID() });
    expect((await anon().post(path(token))).status).toBe(200);
  });
});

describe('delivery failures (administrators)', () => {
  async function delivery(orgId: string, userId: string, status: string, error: string | null) {
    return withSystem(
      (tx) =>
        tx.notificationDelivery.create({
          data: {
            organizationId: orgId,
            recipientUserId: userId,
            recipientEmail: 'x@example.test',
            eventType: 'approval.requested',
            dedupKey: `d-${randomUUID()}`,
            channel: 'email',
            status,
            attempts: 2,
            lastError: error,
          },
        }),
      { db: h.systemDb, context: { orgId } },
    );
  }

  it('owners see failures of their organization only; other roles get 403', async () => {
    const a = await h.freshOrg('DelA');
    const b = await h.freshOrg('DelB');
    await delivery(a.org.id, a.owner.user.id, 'failed', 'relay timeout');
    await delivery(a.org.id, a.owner.user.id, 'sent', null);
    await delivery(b.org.id, b.owner.user.id, 'failed', 'B secret failure');

    const res = await h.api
      .as(a.owner.user, a.org.id)
      .get<DeliveryPage>('notifications/deliveries');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      status: 'failed',
      lastError: 'relay timeout',
      attempts: 2,
      channel: 'email',
      recipientEmail: 'x@example.test',
    });
    expect(JSON.stringify(res.body)).not.toContain('B secret');
    expect(
      (
        await h.api
          .as(a.owner.user, a.org.id)
          .get<DeliveryPage>('notifications/deliveries', { query: { status: 'sent' } })
      ).body.items,
    ).toHaveLength(1);

    const employee = await a.addMember('employee');
    await expectForbidden(await h.api.as(employee.user, a.org.id).get('notifications/deliveries'));
    await expectForbidden(await h.api.as(b.owner.user, a.org.id).get('notifications/deliveries'));
  });
});

describe('notify()', () => {
  async function outbox(orgId: string) {
    return withTenant(
      orgId,
      randomUUID(),
      (tx) =>
        tx.outboxEvent.findMany({
          where: { organizationId: orgId, eventType: 'notification.requested' },
        }),
      { db: h.db },
    );
  }

  it("writes ONE outbox event in the caller's transaction with only the active members of the organization", async () => {
    const a = await h.freshOrg('NotifyA');
    const b = await h.freshOrg('NotifyB');
    const active = await a.addMember('employee');
    const suspended = await a.addMember('employee', { status: 'suspended' });
    const service = h.app.get(NotificationsService);

    const result = await withTenant(
      a.org.id,
      a.owner.user.id,
      (tx) =>
        service.notify(
          tx,
          { organizationId: a.org.id, correlationId: 'corr-1' },
          {
            eventType: 'approval.requested',
            recipients: [
              active.user.id,
              active.user.id,
              suspended.user.id,
              b.owner.user.id,
              randomUUID(),
            ],
            title: { en: 'Approve', ar: 'وافق' },
            link: '/approvals/1',
            dedupKey: 'approval:1',
          },
        ),
      { db: h.db },
    );
    expect(result.recipientCount).toBe(1);
    const [event] = await outbox(a.org.id);
    expect(event?.id).toBe(result.eventId);
    const payload = event!.payload as {
      recipients: { userId: string; locale: string }[];
      organizationName: string;
      dedupKey: string;
    };
    expect(payload.recipients.map((r) => r.userId)).toEqual([active.user.id]);
    expect(payload.organizationName).toBe(a.org.name);
    expect(payload.dedupKey).toBe('approval:1');
    expect(JSON.stringify(payload)).not.toContain(b.owner.user.id);
    expect(await outbox(b.org.id)).toHaveLength(0);
  });

  it("writes nothing when nobody is eligible, and rolls back with the caller's transaction", async () => {
    const a = await h.freshOrg('NotifyEmpty');
    const stranger = await h.freshOrg('Stranger');
    const service = h.app.get(NotificationsService);
    const none = await withTenant(
      a.org.id,
      a.owner.user.id,
      (tx) =>
        service.notify(
          tx,
          { organizationId: a.org.id },
          { eventType: 'task.assigned', recipients: [stranger.owner.user.id], title: { en: 'x' } },
        ),
      { db: h.db },
    );
    expect(none).toEqual({ eventId: null, recipientCount: 0 });

    await expect(
      withTenant(
        a.org.id,
        a.owner.user.id,
        async (tx) => {
          await service.notify(
            tx,
            { organizationId: a.org.id },
            { eventType: 'task.assigned', recipients: [a.owner.user.id], title: { en: 'x' } },
          );
          throw new Error('business rule failed');
        },
        { db: h.db },
      ),
    ).rejects.toThrow('business rule failed');
    expect(await outbox(a.org.id)).toHaveLength(0);
  });

  it('refuses a malformed notification (absolute link, bad event type)', async () => {
    const a = await h.freshOrg('NotifyBad');
    const service = h.app.get(NotificationsService);
    const call = (input: object) =>
      withTenant(
        a.org.id,
        a.owner.user.id,
        (tx) =>
          service.notify(
            tx,
            { organizationId: a.org.id },
            {
              recipients: [a.owner.user.id],
              title: { en: 'x' },
              eventType: 'task.assigned',
              ...input,
            },
          ),
        { db: h.db },
      );
    await expect(call({ link: 'https://evil.example' })).rejects.toThrow(/link/);
    await expect(call({ eventType: 'Nope' })).rejects.toThrow(/eventType/);
  });
});
