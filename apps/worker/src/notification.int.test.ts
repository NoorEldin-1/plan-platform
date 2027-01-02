import { randomUUID } from 'node:crypto';
import { withSystem, withTenant } from '@plan/database';
import {
  REALTIME_CHANNEL,
  parseEnvelope,
  readUnsubscribeToken,
  type EmailTransport,
  realtimeRooms,
  type RealtimeEnvelope,
} from '@plan/notifications';
import { createMemoryTransport } from '@plan/notifications/testing';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { notificationMessageId } from './handlers/notification.js';
import { createHarness, downTransport, type Harness } from './testing/harness.js';
import './testing/provided.js';

let h: Harness;
let sub: Redis;
const seen: RealtimeEnvelope[] = [];

beforeAll(async () => {
  h = await createHarness(inject('infra'));
  sub = new Redis(h.infra.valkeyUrl);
  await sub.subscribe(REALTIME_CHANNEL);
  sub.on('message', (_c, raw) => {
    const e = parseEnvelope(raw);
    if (e) seen.push(e);
  });
});
afterEach(async () => {
  await h.stopAll();
});
afterAll(async () => {
  sub?.disconnect();
  await h?.close();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Member {
  userId: string;
  email: string;
  locale: 'en' | 'ar';
}

async function member(orgId: string, locale: 'en' | 'ar' = 'en'): Promise<Member> {
  const email = `m-${randomUUID().slice(0, 8)}@members.test`;
  const user = await h.factories.user({ email, displayName: 'Member' });
  await h.factories.membership(orgId, user.id);
  return { userId: user.id, email, locale };
}

const request = (recipients: Member[], over: Record<string, unknown> = {}) => ({
  version: 1,
  eventType: 'approval.requested',
  organizationName: 'Acme',
  title: { en: 'Approve the brief', ar: 'وافق على الموجز' },
  body: { en: 'Please review', ar: 'يرجى المراجعة' },
  link: '/approvals/abc',
  data: { approvalId: 'abc' },
  recipients,
  ...over,
});

const inbox = (orgId: string, userId: string) =>
  withTenant(
    orgId,
    userId,
    (tx) => tx.notification.findMany({ where: { organizationId: orgId } }),
    {
      db: h.appDb,
    },
  );

const deliveries = (orgId: string) =>
  withTenant(
    orgId,
    randomUUID(),
    (tx) =>
      tx.notificationDelivery.findMany({
        where: { organizationId: orgId },
        orderBy: { createdAt: 'asc' },
      }),
    {
      db: h.appDb,
    },
  );

const dispatched = (org: string, id: string) =>
  h.waitForEvent(org, id, (r) => r.dispatchedAt !== null);

describe('notification.requested -> in-app + e-mail + realtime (real Postgres, Valkey, Mailpit)', () => {
  it('creates the notification, e-mails each recipient in their language and pushes to their private room only', async () => {
    const org = await h.newOrg();
    const en = await member(org, 'en');
    const ar = await member(org, 'ar');
    const id = await h.rawEvent(org, 'notification.requested', request([en, ar]));
    await h.start(h.config());

    await dispatched(org, id);
    const [mailEn] = await h.waitForMail(en.email);
    const [mailAr] = await h.waitForMail(ar.email);
    expect(mailEn?.Subject).toBe('Approve the brief - Acme');
    expect(mailAr?.Subject).toBe('وافق على الموجز - Acme');
    const text = (await (
      await fetch(`${h.infra.mailpitApi}/api/v1/message/${mailEn?.ID}`)
    ).json()) as { Text: string };
    expect(text.Text).toContain('http://localhost:3000/approvals/abc');

    const [n] = await inbox(org, en.userId);
    expect(n).toMatchObject({
      eventType: 'approval.requested',
      category: 'approval',
      link: '/approvals/abc',
      readAt: null,
    });
    expect(await inbox(org, ar.userId)).toHaveLength(1);
    expect((await deliveries(org)).map((d) => d.status)).toEqual(['sent', 'sent']);

    await sleep(300);
    const rooms = seen.filter((e) => e.event === 'notification.created').map((e) => e.room);
    expect(rooms).toContain(realtimeRooms.user(org, en.userId));
    expect(rooms).toContain(realtimeRooms.user(org, ar.userId));
    expect(rooms.every((r) => r.startsWith(`org:${org}:user:`))).toBe(true);
  });

  it('every mail that can be turned off says how, in the headers and in the text; a security mail does not', async () => {
    const org = await h.newOrg();
    const m = await member(org);
    const transport = createMemoryTransport();
    await h.start(h.config(), transport);
    const a = await h.rawEvent(org, 'notification.requested', request([m]));
    const b = await h.rawEvent(
      org,
      'notification.requested',
      request([m], { eventType: 'security.alert' }),
    );
    await dispatched(org, a);
    await dispatched(org, b);
    const normal = transport.sent.find((x) => x.headers?.['X-PLAN-Event-Id'] === a)!;
    const security = transport.sent.find((x) => x.headers?.['X-PLAN-Event-Id'] === b)!;
    expect(normal.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const url = new URL(normal.headers!['List-Unsubscribe']!.slice(1, -1));
    expect(url.pathname).toBe('/api/v1/notifications/unsubscribe');
    const token = url.searchParams.get('token');
    expect(readUnsubscribeToken(h.invitationConfig.unsubscribeKey, token)).toEqual({
      organizationId: org,
      userId: m.userId,
      category: 'approval',
    });
    expect(normal.text).toContain('http://localhost:3000/unsubscribe?token=');
    expect(Object.keys(security.headers ?? {})).toEqual(['X-PLAN-Event-Id']);
    expect(security.html).not.toContain('/unsubscribe');
  });

  it('is idempotent: redelivering the event or repeating a dedup key sends and stores nothing twice', async () => {
    const org = await h.newOrg();
    const m = await member(org);
    const a = await h.rawEvent(
      org,
      'notification.requested',
      request([m], { dedupKey: 'approval:1:step:1' }),
    );
    const b = await h.rawEvent(
      org,
      'notification.requested',
      request([m], { dedupKey: 'approval:1:step:1' }),
    );
    await h.start(h.config());
    await dispatched(org, a);
    await dispatched(org, b);
    await sleep(500);
    expect(await inbox(org, m.userId)).toHaveLength(1);
    expect(await h.mailTo(m.email)).toHaveLength(1);
    expect(await deliveries(org)).toHaveLength(1);
  });

  it('the database itself refuses a duplicate (recipient, dedup key)', async () => {
    const org = await h.newOrg();
    const m = await member(org);
    const insert = () =>
      withSystem(
        (tx) =>
          tx.$executeRaw`INSERT INTO notifications (organization_id, recipient_user_id, event_type, category, dedup_key, title)
                         VALUES (${org}::uuid, ${m.userId}::uuid, 'task.assigned', 'task', 'k', '{"en":"x"}'::jsonb)`,
        { db: h.systemDb, context: { orgId: org, userId: m.userId } },
      );
    await insert();
    await expect(insert()).rejects.toThrow(/notifications_dedup_key|unique/i);
  });

  it('honours preferences: muted e-mail sends nothing, muted in-app stores nothing, required categories cannot be muted', async () => {
    const org = await h.newOrg();
    const mutedMail = await member(org);
    const mutedApp = await member(org);
    const securityMuted = await member(org);
    const setPref = (u: Member, category: string, channel: string) =>
      withTenant(
        org,
        u.userId,
        (tx) =>
          tx.notificationPreference.create({
            data: { organizationId: org, userId: u.userId, category, channel, enabled: false },
          }),
        { db: h.appDb },
      );
    await setPref(mutedMail, 'approval', 'email');
    await setPref(mutedApp, 'approval', 'in_app');
    await setPref(securityMuted, 'security', 'email');
    await setPref(securityMuted, 'security', 'in_app');

    const e1 = await h.rawEvent(org, 'notification.requested', request([mutedMail, mutedApp]));
    const e2 = await h.rawEvent(
      org,
      'notification.requested',
      request([securityMuted], { eventType: 'security.new_sign_in' }),
    );
    await h.start(h.config());
    await dispatched(org, e1);
    await dispatched(org, e2);

    expect(await inbox(org, mutedMail.userId)).toHaveLength(1);
    expect(await h.mailTo(mutedMail.email)).toHaveLength(0);
    expect(await inbox(org, mutedApp.userId)).toHaveLength(0);
    const [mail] = await h.waitForMail(mutedApp.email);
    expect(mail).toBeDefined();
    expect(
      (await deliveries(org)).find((d) => d.recipientEmail === mutedApp.email)?.notificationId,
    ).toBeNull();
    expect(await inbox(org, securityMuted.userId)).toHaveLength(1);
    await h.waitForMail(securityMuted.email);
  });

  it('records a failed delivery, retries it, and ends "sent" with the attempt count', async () => {
    const org = await h.newOrg();
    const m = await member(org);
    const transport = createMemoryTransport();
    transport.failNext(new Error('relay timeout'), 2);
    const id = await h.rawEvent(org, 'notification.requested', request([m]));
    await h.start(h.config(), transport);
    const row = await dispatched(org, id);
    expect(row.attempts).toBe(3);
    const [d] = await deliveries(org);
    expect(d).toMatchObject({
      status: 'sent',
      attempts: 3,
      lastError: null,
      channel: 'email',
      eventType: 'approval.requested',
    });
    expect(transport.sent).toHaveLength(1);
    expect(await inbox(org, m.userId)).toHaveLength(1); // the in-app notification never waited for the e-mail
  });

  it('uses one stable Message-ID per notification, recorded before the send and reused by every retry', async () => {
    const org = await h.newOrg();
    const m = await member(org);
    const seenIds: string[] = [];
    const recordedAtSend: (string | null)[] = [];
    let first = true;
    const transport: EmailTransport = {
      async send(message) {
        seenIds.push(message.messageId ?? '');
        const [row] = await deliveries(org);
        recordedAtSend.push(row?.messageId ?? null);
        if (first) {
          first = false;
          // The relay accepted the message but the worker lost the acknowledgement (the send-then-crash window).
          throw new Error('connection reset after DATA');
        }
        return { messageId: message.messageId ?? '' };
      },
    };
    const id = await h.rawEvent(org, 'notification.requested', request([m]));
    await h.start(h.config(), transport);
    await dispatched(org, id);
    const expected = notificationMessageId(org, m.userId, `evt:${id}`);
    expect(seenIds).toEqual([expected, expected]); // the retry re-sent the SAME Message-ID
    expect(recordedAtSend).toEqual([expected, expected]); // and it was already in the claim row at send time
    const [d] = await deliveries(org);
    expect(d).toMatchObject({ status: 'sent', messageId: expected });
  });

  it('keeps the failure visible when retries are exhausted (event dead-lettered, delivery "failed" with the reason)', async () => {
    const org = await h.newOrg();
    const m = await member(org);
    const transport = downTransport();
    const id = await h.rawEvent(org, 'notification.requested', request([m]));
    await h.start(h.config({ JOB_MAX_ATTEMPTS: '2' }), transport);
    await h.waitForEvent(org, id, (r) => r.deadLetteredAt !== null);
    const [d] = await deliveries(org);
    expect(d).toMatchObject({ status: 'failed', recipientEmail: m.email });
    expect(d?.lastError).toBe('relay unavailable');
    expect(d?.attempts).toBeGreaterThanOrEqual(2);
    expect(await inbox(org, m.userId)).toHaveLength(1);
  });

  it('does not retry a permanent SMTP rejection: one attempt, recorded as failed, event closed', async () => {
    const org = await h.newOrg();
    const m = await member(org);
    const rejecting = {
      attempts: 0,
      async send(): Promise<never> {
        this.attempts += 1;
        throw Object.assign(new Error('550 mailbox unavailable'), { responseCode: 550 });
      },
    };
    const id = await h.rawEvent(org, 'notification.requested', request([m]));
    await h.start(h.config(), rejecting);
    const row = await dispatched(org, id);
    expect(row.attempts).toBe(1);
    expect(rejecting.attempts).toBe(1);
    expect((await deliveries(org))[0]).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('a malformed request is dead-lettered, never retried', async () => {
    const org = await h.newOrg();
    const id = await h.rawEvent(org, 'notification.requested', { version: 1, eventType: 'Bad' });
    await h.start(h.config());
    const row = await h.waitForEvent(org, id, (r) => r.deadLetteredAt !== null);
    expect(row.attempts).toBe(1);
    expect(row.lastError).toMatch(/eventType/);
  });
});

describe('tenant isolation', () => {
  it("a recipient that is not a member of the event's organization gets nothing (and the others still do)", async () => {
    const orgA = await h.newOrg();
    const orgB = await h.newOrg();
    const inA = await member(orgA);
    const inB = await member(orgB);
    const id = await h.rawEvent(orgA, 'notification.requested', request([inB, inA]));
    await h.start(h.config());
    await dispatched(orgA, id);
    expect(await inbox(orgA, inA.userId)).toHaveLength(1);
    expect(await inbox(orgA, inB.userId)).toHaveLength(0);
    expect(await inbox(orgB, inB.userId)).toHaveLength(0);
    expect(await h.mailTo(inB.email)).toHaveLength(0);
  });

  it("RLS: nobody reads another user's inbox, and another organization sees nothing even with the right user id", async () => {
    const orgA = await h.newOrg();
    const orgB = await h.newOrg();
    const alice = await member(orgA);
    const bob = await member(orgA);
    const id = await h.rawEvent(orgA, 'notification.requested', request([alice]));
    await h.start(h.config());
    await dispatched(orgA, id);
    const read = (org: string, user: string) =>
      withTenant(
        org,
        user,
        (tx) => tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications`,
        { db: h.appDb },
      );
    expect((await read(orgA, alice.userId))[0]?.n).toBe(1);
    expect((await read(orgA, bob.userId))[0]?.n).toBe(0); // same org, other user
    expect((await read(orgB, alice.userId))[0]?.n).toBe(0); // same user id, other org
    // plan_app can neither create a notification for somebody else nor edit anything but read_at
    await expect(
      withTenant(
        orgA,
        bob.userId,
        (tx) =>
          tx.$executeRaw`INSERT INTO notifications (organization_id, recipient_user_id, event_type, category, dedup_key, title) VALUES (${orgA}::uuid, ${bob.userId}::uuid, 'a.b', 'task', 'x', '{"en":"x"}'::jsonb)`,
        { db: h.appDb },
      ),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      withTenant(orgA, alice.userId, (tx) => tx.$executeRaw`UPDATE notifications SET link = '/x'`, {
        db: h.appDb,
      }),
    ).rejects.toThrow(/permission denied/i);
  });
});
