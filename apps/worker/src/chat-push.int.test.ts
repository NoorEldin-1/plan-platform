import { randomUUID } from 'node:crypto';
import { withSystem, type Tx } from '@plan/database';
import type { PushPayload, PushResult, WebPushSender } from '@plan/notifications';
import type { ChatPushRequest } from '@plan/validation';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import { createChatPushHandler } from './handlers/index.js';
import type { OutboxRecord } from './outbox/types.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// Web push of chat messages, as plan_worker (its grants and row level security included).

let h: Harness;
let org: string;
let ann: string;
let bob: string;
let channel: string;
let sent: { endpoint: string; payload: PushPayload; topic: string | undefined }[] = [];
let answer: (endpoint: string) => PushResult = () => 'sent';
const sender: WebPushSender = {
  send: (to, payload, topic) => {
    sent.push({ endpoint: to.endpoint, payload, topic });
    return Promise.resolve(answer(to.endpoint));
  },
};

const sys = <T>(fn: (tx: Tx) => Promise<T>, orgId = org): Promise<T> =>
  withSystem(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${ann}, true)`;
      return fn(tx);
    },
    { db: h.systemDb, context: { orgId } },
  );
const device = (userId: string, name: string, orgId = org) =>
  sys(
    (tx) =>
      tx.pushSubscription.create({
        data: {
          organizationId: orgId,
          userId,
          endpoint: `https://fcm.googleapis.com/${name}`,
          p256dh: 'p',
          auth: 'a',
        },
      }),
    orgId,
  );
const devices = () =>
  sys(async (tx) => (await tx.pushSubscription.findMany()).map((d) => d.endpoint.slice(27)).sort());
const run = (over: Partial<ChatPushRequest> = {}, withSender = true, orgId = org) =>
  createChatPushHandler({ db: h.workerDb, ...(withSender ? { sender } : {}) }).handle({
    id: randomUUID(),
    organizationId: orgId,
    eventType: 'chat.push_requested',
    payload: {
      channelId: channel,
      seq: 5,
      author: 'Ann',
      where: 'design',
      recipients: [{ userId: bob, locale: 'en', kind: 'mention' }],
      ...over,
    } satisfies ChatPushRequest,
  } as unknown as OutboxRecord);

beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
beforeEach(async () => {
  sent = [];
  answer = () => 'sent';
  org = await h.newOrg();
  ann = (await h.factories.user({ displayName: 'Ann' })).id;
  bob = (await h.factories.user({ displayName: 'Bob' })).id;
  await h.factories.membership(org, ann);
  await h.factories.membership(org, bob);
  channel = await sys(async (tx) => {
    const c = await tx.chatChannel.create({
      data: {
        organizationId: org,
        kind: 'channel',
        visibility: 'private',
        name: 'design',
        createdByUserId: ann,
      },
    });
    await tx.chatChannelMember.create({
      data: { organizationId: org, channelId: c.id, userId: bob, lastReadSeq: 4 },
    });
    return c.id;
  });
});

it('reaches every device of the person, in their language, with a link and no text', async () => {
  await device(bob, 'phone');
  await device(bob, 'laptop');
  await device(ann, 'other');
  await run();
  expect(sent.map((s) => s.endpoint.slice(27)).sort()).toEqual(['laptop', 'phone']);
  expect(sent[0]).toMatchObject({
    topic: channel.replaceAll('-', ''),
    payload: {
      title: 'Ann',
      body: 'Mentioned you in design',
      lang: 'en',
      url: `/chat/${channel}?m=5`,
      tag: `chat:${channel}`,
    },
  });
  sent = [];
  await run({ where: null, recipients: [{ userId: bob, locale: 'ar', kind: 'direct' }] });
  expect(sent[0]!.payload).toMatchObject({ body: 'أرسل لك رسالة', lang: 'ar' });
});

it('skips who read the message meanwhile and who left the organization', async () => {
  await device(bob, 'phone');
  await run({ seq: 4 });
  expect(sent).toEqual([]);
  await sys((tx) =>
    tx.membership.updateMany({
      where: { organizationId: org, userId: bob },
      data: { status: 'suspended' },
    }),
  );
  await run();
  expect(sent).toEqual([]);
});

it('forgets a browser that is gone, keeps one that only failed', async () => {
  await device(bob, 'gone');
  await device(bob, 'busy');
  answer = (e) => (e.endsWith('gone') ? 'gone' : 'failed');
  await run();
  expect(await devices()).toEqual(['busy']);
});

it('stays inside the organization of the event and is quiet without keys', async () => {
  await device(bob, 'phone');
  await run({}, true, await h.newOrg());
  await run({}, false);
  await createChatPushHandler({ db: h.workerDb, sender }).handle({
    organizationId: org,
    payload: { nonsense: true },
  } as unknown as OutboxRecord);
  expect(sent).toEqual([]);
});
