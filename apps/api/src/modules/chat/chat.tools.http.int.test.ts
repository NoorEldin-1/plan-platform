import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type {
  ChatChannelDto,
  ChatFileDto,
  ChatMessageDto,
  ChatMessagePageDto,
  ChatPushRequest,
  ChatSearchDto,
  ChatSummaryDto,
} from '@plan/validation';
import type { ActingClient } from '@plan/testing';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';

// Reactions, pins, files, search, muting, thread notifications, typing and presence against the real module stack.

type Member = Awaited<ReturnType<TestOrg['addMember']>>;
let h: OrgAccessHarness;
let org: TestOrg;
let owner: ActingClient;
let ann: ActingClient;
let bob: ActingClient;
let cat: ActingClient;
let people: Record<'ann' | 'bob' | 'cat', Member>;
const sockets: Socket[] = [];

const say = (text: string, ...more: unknown[]) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }, ...more] }],
});
const EMPTY = { type: 'doc', content: [{ type: 'paragraph' }] };
const send = async (as: ActingClient, channel: string, text = 'hello', extra: object = {}) => {
  const r = await as.post<ChatMessageDto>(`chat/channels/${channel}/messages`, {
    body: say(text),
    clientId: randomUUID(),
    ...extra,
  });
  expect(r.status, r.text).toBe(201);
  return r.body;
};
const create = async (as: ActingClient, userIds: string[] = [], visibility = 'private') => {
  const r = await as.post<ChatChannelDto>('chat/channels', {
    name: `t-${randomUUID().slice(0, 8)}`,
    visibility,
    userIds,
  });
  expect(r.status, r.text).toBe(201);
  return r.body;
};
const id = (who: keyof typeof people) => people[who].user.id;
const react = (as: ActingClient, message: string, emoji: string, on = true) =>
  as.post<ChatMessageDto>(`chat/messages/${message}/reactions`, { emoji, on });
const pin = (as: ActingClient, message: string, pinned = true) =>
  as.post<ChatMessageDto>(`chat/messages/${message}/pin`, { pinned });

/** A finished upload of `who` to a conversation, as the files module leaves it (its own suite covers the upload). */
const upload = async (who: Member, channelId: string, status: 'uploaded' | 'clean' = 'clean') => {
  const fileId = randomUUID();
  await h.systemDb.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.org_id', ${org.org.id}, true)`;
    await tx.$executeRaw`
      INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name,
                         declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at,
                         completed_at)
      VALUES (${fileId}::uuid, ${org.org.id}::uuid, ${who.membership.id}::uuid, 'chat_channel', ${channelId}::uuid,
              'brief.txt', 'text/plain', 'text/plain', 12, repeat('a', 64), ${`${org.org.id}/files/${fileId}`},
              ${status}, ${status === 'clean' ? new Date() : null}::timestamptz, now(), now())`;
  });
  return fileId;
};
/** Who was notified about something in a conversation, by event type. */
const told = async (channelId: string, eventType: string): Promise<string[]> => {
  const rows = await h.systemDb.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.org_id', ${org.org.id}, true)`;
    return tx.outboxEvent.findMany({
      where: { organizationId: org.org.id, resourceId: channelId },
    });
  });
  return rows
    .map((e) => e.payload as { eventType?: string; recipients?: { userId: string }[] })
    .filter((p) => p.eventType === eventType)
    .flatMap((p) => (p.recipients ?? []).map((r) => r.userId))
    .sort();
};

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  org = await h.freshOrg('chattools');
  people = {
    ann: await org.addMember('employee', { label: 'ann' }),
    bob: await org.addMember('employee', { label: 'bob' }),
    cat: await org.addMember('employee', { label: 'cat' }),
  };
  owner = h.api.as(org.owner.user, org.org.id);
  ann = h.api.as(people.ann.user, org.org.id);
  bob = h.api.as(people.bob.user, org.org.id);
  cat = h.api.as(people.cat.user, org.org.id);
  const on = await owner.patch('settings/feature-flags', { flags: { chat: true } });
  expect(on.status, on.text).toBe(200);
});
afterEach(() => {
  for (const s of sockets.splice(0)) s.disconnect();
});
afterAll(async () => {
  await h?.close();
});

it('nothing of this is reachable from outside the conversation', async () => {
  const ch = await create(ann, [id('bob')]);
  const m = await send(ann, ch.id, 'zebra outside');
  for (const who of [owner, cat]) {
    for (const r of [
      await who.get(`chat/messages/${m.id}`),
      await react(who, m.id, '👍'),
      await pin(who, m.id),
      await who.get(`chat/channels/${ch.id}/pins`),
      await who.get(`chat/channels/${ch.id}/files`),
      await who.post(`chat/channels/${ch.id}/mute`, { muted: true }),
      await who.get(`chat/search?q=zebra&channelId=${ch.id}`),
    ])
      expect(r.status, r.text).toBe(404);
    expect((await who.get<ChatSearchDto>('chat/search?q=zebra')).body.items).toEqual([]);
  }
});

describe('reactions', () => {
  it('people react together; each counts once; taking one back leaves the others', async () => {
    const ch = await create(ann, [id('bob'), id('cat')]);
    const m = await send(ann, ch.id);
    const all = await Promise.all([ann, bob, cat, ann, bob].map((c) => react(c, m.id, '🎉')));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    await react(bob, m.id, '👀');
    const now = (await react(ann, m.id, '🎉', false)).body;
    expect(now.reactions.map((r) => [r.emoji, r.users.map((u) => u.userId).sort()])).toEqual([
      ['🎉', [id('bob'), id('cat')].sort()],
      ['👀', [id('bob')]],
    ]);
    expect(now.version, 'a reaction is not an edit').toBe(1);
    expect(now.editedAt).toBeNull();
  });

  it('a device that was away gets it with the changes; repeating it changes nothing', async () => {
    const ch = await create(ann, [id('bob')]);
    const m = await send(ann, ch.id);
    const first = (await react(bob, m.id, '👍')).body;
    const again = (await react(bob, m.id, '👍')).body;
    expect(first.changeNo).toBe(m.changeNo + 1);
    expect(again.changeNo).toBe(first.changeNo);
    const changes = await ann.get<{ items: ChatMessageDto[] }>(
      `chat/channels/${ch.id}/changes?since=${m.changeNo}`,
    );
    expect(changes.body.items).toEqual([first]);
  });

  it('takes emoji only, at most 20 different ones, and none on a deleted message', async () => {
    const ch = await create(ann);
    const m = await send(ann, ch.id);
    expect((await react(ann, m.id, 'ok')).status).toBe(422);
    const emoji = [...'😀😁😂🤣😃😄😅😆😉😊😋😎😍😘🥰😗😙😚🙂🤗'];
    expect(emoji).toHaveLength(20);
    for (const e of emoji) expect((await react(ann, m.id, e)).status).toBe(200);
    expect((await react(ann, m.id, '🤩')).status).toBe(409);
    expect((await react(ann, m.id, emoji[0]!)).status, 'one that is there').toBe(200);
    await ann.delete(`chat/messages/${m.id}`);
    expect((await react(ann, m.id, '👍')).status).toBe(409);
    expect((await ann.get<ChatMessageDto>(`chat/messages/${m.id}`)).body.reactions).toEqual([]);
  });
});

describe('pins', () => {
  it('any member pins and unpins; a deleted message is not pinned any more', async () => {
    const ch = await create(ann, [id('bob')]);
    const [a, b] = [await send(ann, ch.id, 'a'), await send(ann, ch.id, 'b')];
    expect((await pin(bob, a.id)).body.pinned).toMatchObject({ by: { userId: id('bob') } });
    await pin(ann, b.id);
    const pins = async () =>
      (await bob.get<ChatMessageDto[]>(`chat/channels/${ch.id}/pins`)).body.map((m) => m.id);
    expect(await pins()).toEqual([b.id, a.id]);
    await pin(ann, a.id, false);
    await ann.delete(`chat/messages/${b.id}`);
    expect(await pins()).toEqual([]);
  });

  it('an archived channel takes neither pins nor reactions', async () => {
    const ch = await create(ann);
    const m = await send(ann, ch.id);
    await ann.patch(`chat/channels/${ch.id}`, { archived: true, expectedVersion: 1 });
    expect((await pin(ann, m.id)).status).toBe(409);
    expect((await react(ann, m.id, '👍')).status).toBe(409);
  });
});

describe('files', () => {
  it('a message may be files alone; readers open them, nobody else, and not after deleting', async () => {
    const ch = await create(ann, [id('bob')]);
    const [one, two] = [
      await upload(people.ann, ch.id),
      await upload(people.ann, ch.id, 'uploaded'),
    ];
    expect((await bob.get(`files/${one}`)).status, 'not sent yet').toBe(404);
    const m = await send(ann, ch.id, '', { body: EMPTY, fileIds: [one, two] });
    expect(m.attachments).toMatchObject([
      { id: one, name: 'brief.txt', sizeBytes: 12, status: 'ready' },
      { id: two, status: 'scanning' },
    ]);
    expect((await bob.get(`files/${one}`)).status).toBe(200);
    expect((await bob.get(`files/${two}`)).status, 'not scanned yet').toBe(404);
    expect((await cat.get(`files/${one}`)).status).toBe(404);
    expect((await owner.get(`files/${one}`)).status).toBe(404);
    const list = await bob.get<{ items: ChatFileDto[] }>(`chat/channels/${ch.id}/files`);
    expect(list.body.items.map((f) => f.id)).toEqual([one, two]);
    await ann.delete(`chat/messages/${m.id}`);
    expect((await bob.get(`files/${one}`)).status).toBe(404);
    expect(
      (await bob.get<{ items: ChatFileDto[] }>(`chat/channels/${ch.id}/files`)).body.items,
    ).toEqual([]);
  });

  it("refuses somebody else's file, one of another conversation, and one already sent", async () => {
    const ch = await create(ann, [id('bob')]);
    const other = await create(ann);
    const attach = (as: ActingClient, fileId: string) =>
      as.post(`chat/channels/${ch.id}/messages`, {
        body: say('x'),
        clientId: randomUUID(),
        fileIds: [fileId],
      });
    expect((await attach(bob, await upload(people.ann, ch.id))).status).toBe(422);
    expect((await attach(ann, await upload(people.ann, other.id))).status).toBe(422);
    expect((await attach(ann, randomUUID())).status).toBe(422);
    const mine = await upload(people.ann, ch.id);
    const twice = await Promise.all([attach(ann, mine), attach(ann, mine)]);
    expect(twice.map((r) => r.status).sort()).toEqual([201, 422]);
    const empty = await ann.post(`chat/channels/${ch.id}/messages`, {
      body: EMPTY,
      clientId: randomUUID(),
    });
    expect(empty.status, 'neither text nor file').toBe(422);
  });
});

describe('search', () => {
  it('finds words from their beginning, in Arabic too, newest first, page by page', async () => {
    const ch = await create(ann, [id('bob')]);
    const first = await send(ann, ch.id, 'The budget-review of quokka v2.3 is ready');
    const second = await send(bob, ch.id, 'quokkas: مراجعة الميزانية الجديدة', {
      parentId: first.id,
    });
    const ids = async (q: string) =>
      (await bob.get<ChatSearchDto>(`chat/search?${q}`)).body.items.map((m) => m.id);
    expect(await ids('q=QUOKKA')).toEqual([second.id, first.id]);
    expect(await ids('q=quok%20revi')).toEqual([first.id]);
    expect(await ids(`q=${encodeURIComponent('الميز')}&channelId=${ch.id}`)).toEqual([second.id]);
    expect(await ids(`q=quokka&fromUserId=${id('ann')}`)).toEqual([first.id]);
    for (const q of ['الميزانيه', 'المِيزانية', 'مراجعه الجديده'])
      expect(await ids(`q=${encodeURIComponent(q)}&channelId=${ch.id}`), q).toEqual([second.id]);
    const page = (await bob.get<ChatSearchDto>('chat/search?q=quokka&limit=1')).body;
    expect([page.items[0]!.id, page.hasMore]).toEqual([second.id, true]);
    expect(await ids(`q=quokka&before=${page.items[0]!.createdAt}`)).toEqual([first.id]);
    await ann.delete(`chat/messages/${first.id}`);
    expect(await ids('q=budget')).toEqual([]);
  });

  it('treats query syntax as text', async () => {
    for (const q of ["'", '&|!', "x':* | 'y", '\\', '<->'])
      expect((await ann.get(`chat/search?q=${encodeURIComponent(q)}`)).status, q).toBe(200);
  });
});

it('opens a page around an old message, and around the parent of a reply', async () => {
  const ch = await create(ann);
  const sent: ChatMessageDto[] = [];
  for (let i = 0; i < 15; i++) sent.push(await send(ann, ch.id, `m${i}`));
  const reply = await send(ann, ch.id, 'r', { parentId: sent[4]!.id });
  const around = async (seq: number) =>
    (await ann.get<ChatMessagePageDto>(`chat/channels/${ch.id}/messages?around=${seq}&limit=6`))
      .body;
  const middle = await around(sent[7]!.seq);
  expect(middle.items.map((m) => m.seq)).toEqual([6, 7, 8, 9, 10, 11]);
  expect(middle).toMatchObject({
    hasMore: true,
    hasNewer: true,
    focus: { id: sent[7]!.id, parentId: null },
  });
  const thread = await around(reply.seq);
  expect(thread.focus).toEqual({ id: reply.id, parentId: sent[4]!.id });
  expect(thread.items.map((m) => m.id)).toContain(sent[4]!.id);
  expect((await around(15)).hasNewer).toBe(false);
});

it('a thread reply reaches its author and those who answered, except who muted; a mention always does', async () => {
  const ch = await create(ann, [id('bob'), id('cat')]);
  const root = await send(ann, ch.id, 'root');
  await send(bob, ch.id, 'one', { parentId: root.id });
  expect(await told(ch.id, 'chat.thread_reply')).toEqual([id('ann')]);
  const muted = await ann.post<ChatChannelDto>(`chat/channels/${ch.id}/mute`, { muted: true });
  expect(muted.body.muted).toBe(true);
  await send(cat, ch.id, 'two', { parentId: root.id });
  expect(await told(ch.id, 'chat.thread_reply')).toEqual([id('ann'), id('bob')].sort());
  const at = { type: 'mention', attrs: { id: id('ann'), label: 'x' } };
  await send(cat, ch.id, '', { body: say('hey ', at), parentId: root.id });
  expect(await told(ch.id, 'chat.mention')).toEqual([id('ann')]);
});

describe('notifications of the browser', () => {
  const KEYS = {
    p256dh:
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  };
  const PATH = 'notifications/push/subscriptions';
  const device = () => `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
  const turnOn = async (as: ActingClient, endpoint = device()) => {
    const r = await as.post<{ devices: number }>(PATH, { endpoint, ...KEYS });
    expect(r.status, r.text).toBe(200);
    return { endpoint, devices: r.body.devices };
  };
  const stop = async (as: ActingClient, endpoint?: string) =>
    (await as.post<{ devices: number }>(`${PATH}/remove`, endpoint ? { endpoint } : {})).body
      .devices;
  /** What the worker was asked to send for a conversation, without the ids of the people. */
  const asked = async (channelId: string) => {
    const rows = await h.systemDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.org_id', ${org.org.id}, true)`;
      return tx.outboxEvent.findMany({
        where: {
          organizationId: org.org.id,
          resourceId: channelId,
          eventType: 'chat.push_requested',
        },
        orderBy: { createdAt: 'asc' },
      });
    });
    return rows.map((r) => r.payload as unknown as ChatPushRequest);
  };
  afterEach(async () => {
    for (const who of [ann, bob, cat]) await stop(who);
  });

  it('a browser is turned on once, moves to whoever turned it on last, and only its owner removes it', async () => {
    const { endpoint } = await turnOn(ann);
    expect((await turnOn(ann, endpoint)).devices).toBe(1);
    expect((await turnOn(ann)).devices).toBe(2);
    expect(await stop(bob, endpoint)).toBe(0);
    expect((await ann.get('notifications/push')).body).toMatchObject({ devices: 2 });
    expect((await turnOn(bob, endpoint)).devices).toBe(1);
    expect((await ann.get('notifications/push')).body).toMatchObject({ devices: 1 });
    expect(await stop(ann)).toBe(0);
  });

  it('takes only addresses of push services, with real keys', async () => {
    for (const bad of [
      { endpoint: 'https://169.254.169.254/latest', ...KEYS },
      { endpoint: 'http://fcm.googleapis.com/x', ...KEYS },
      { endpoint: device(), ...KEYS, auth: 'short' },
      { endpoint: device(), ...KEYS, p256dh: KEYS.auth },
    ])
      expect((await ann.post(PATH, bad)).status, bad.endpoint).toBe(422);
  });

  it('asks only for those the message is for, who turned it on, and never with the text', async () => {
    const ch = await create(ann, [id('bob'), id('cat')]);
    const at = { type: 'mention', attrs: { id: id('bob'), label: 'x' } };
    // nobody turned it on
    await send(ann, ch.id, '', { body: say('secret words ', at) });
    expect(await asked(ch.id)).toEqual([]);

    for (const who of [ann, bob, cat]) await turnOn(who);
    // nobody is meant
    const root = await send(ann, ch.id, 'secret words');
    expect(await asked(ch.id)).toEqual([]);
    const m = await send(ann, ch.id, '', { body: say('secret words ', at) });
    await send(cat, ch.id, 'secret words', { parentId: root.id });
    const events = await asked(ch.id);
    expect(events).toEqual([
      {
        channelId: ch.id,
        seq: m.seq,
        author: 'ann',
        where: ch.name,
        recipients: [{ userId: id('bob'), locale: 'en', kind: 'mention' }],
      },
      expect.objectContaining({
        author: 'cat',
        recipients: [{ userId: id('ann'), locale: 'en', kind: 'thread' }],
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain('secret');
  });

  it('a direct message asks for the other person unless they muted it', async () => {
    const dm = (await ann.post<ChatChannelDto>('chat/conversations', { userIds: [id('bob')] }))
      .body;
    await turnOn(ann);
    await turnOn(bob);
    await send(ann, dm.id, 'hi');
    expect(await asked(dm.id)).toMatchObject([
      { author: 'ann', where: null, recipients: [{ userId: id('bob'), kind: 'direct' }] },
    ]);
    await bob.post(`chat/channels/${dm.id}/mute`, { muted: true });
    await send(ann, dm.id, 'again');
    expect(await asked(dm.id)).toHaveLength(1);
  });
});

describe('what was missed', () => {
  const summary = (as: ActingClient, channel: string, body: object = {}) =>
    as.post<ChatSummaryDto>(`chat/channels/${channel}/summary`, body);

  it('counts from where the reader stopped, with replies, mentions and without deleted ones', async () => {
    const ch = await create(ann, [id('bob')]);
    const old = await send(ann, ch.id, 'old news');
    const root = await send(bob, ch.id, 'who takes the logo?');
    await send(ann, ch.id, 'me', { parentId: root.id });
    const at = { type: 'mention', attrs: { id: id('ann'), label: 'x' } };
    const mention = await send(bob, ch.id, '', { body: say('thanks ', at) });
    const gone = await send(bob, ch.id, 'oops');
    expect((await bob.delete(`chat/messages/${gone.id}`)).status).toBe(204);

    const r = await summary(ann, ch.id, { after: old.seq, locale: 'ar' });
    expect(r.status, r.text).toBe(200);
    expect(r.body).toMatchObject({
      source: 'plain',
      points: [],
      from: root.seq,
      to: mention.seq,
      count: 3,
      more: false,
      people: [{ userId: id('bob'), displayName: 'bob', messages: 2 }],
      mentions: [{ seq: mention.seq, author: { userId: id('bob') } }],
    });
    // without a position: the last messages
    expect((await summary(ann, ch.id)).body).toMatchObject({ from: old.seq, count: 4 });
    expect((await summary(ann, ch.id, { after: mention.seq })).body).toMatchObject({
      from: null,
      to: null,
      count: 0,
      people: [],
    });
    expect((await summary(cat, ch.id)).status).toBe(404);
    expect((await summary(owner, ch.id)).status).toBe(404);
    expect((await summary(ann, ch.id, { after: -1 })).status).toBe(422);
  });

  it('works when AI is on but the model gives no usable answer', async () => {
    const flags = (ai: boolean) => owner.patch('settings/feature-flags', { flags: { ai } });
    expect((await flags(true)).status).toBe(200);
    const ch = await create(ann, [id('bob')]);
    for (let i = 0; i < 6; i++) await send(bob, ch.id, `point ${i}`);
    const r = await summary(ann, ch.id);
    expect(r.status, r.text).toBe(200);
    expect(r.body).toMatchObject({ source: 'plain', points: [], count: 6 });
    expect((await flags(false)).status).toBe(200);
  });
});

describe('live', () => {
  const live = async (who: Member) => {
    const token = await h.issuer.mint({
      sub: who.user.sub,
      email: who.user.email,
      name: who.user.displayName,
      email_verified: true,
    });
    const s = connect((await h.app.getUrl()).replace('[::1]', '127.0.0.1'), {
      path: '/realtime',
      transports: ['websocket'],
      auth: { token, orgId: org.org.id },
      reconnection: false,
    });
    sockets.push(s);
    await new Promise<void>((res, rej) => {
      s.once('connect', () => res());
      s.once('connect_error', rej);
    });
    await s.emitWithAck('subscribe', { type: 'chat', id: org.org.id });
    return s;
  };
  const settle = () => new Promise((r) => setTimeout(r, 300));

  it('typing reaches the people of the conversation, not more often than allowed, and nobody else', async () => {
    const ch = await create(ann, [id('bob')]);
    const [a, b, c] = [await live(people.ann), await live(people.bob), await live(people.cat)];
    const seen: unknown[] = [];
    const leaked: unknown[] = [];
    b.on('resource.typing', (t: unknown) => seen.push(t));
    c.on('resource.typing', (t: unknown) => leaked.push(t));
    for (let i = 0; i < 5; i++) a.emit('typing', { type: 'chat_channel', id: ch.id });
    // Somebody outside says it is writing there: dropped.
    c.emit('typing', { type: 'chat_channel', id: ch.id });
    for (const bad of [null, 1, {}, { type: 'chat', id: ch.id }, { type: 'chat_channel', id: 'x' }])
      c.emit('typing', bad);
    await expect.poll(() => seen.length).toBe(1);
    await settle();
    expect(seen).toEqual([
      {
        type: 'chat_channel',
        id: ch.id,
        thread: null,
        user: { userId: id('ann'), displayName: people.ann.user.displayName },
      },
    ]);
    expect(leaked).toEqual([]);
  });

  it('shows who is connected, until the last tab closes', async () => {
    const online = async () => (await ann.get<{ userIds: string[] }>('chat/presence')).body.userIds;
    const [one, two] = [await live(people.cat), await live(people.cat)];
    await expect.poll(online).toContain(id('cat'));
    one.disconnect();
    await settle();
    expect(await online()).toContain(id('cat'));
    two.disconnect();
    await expect.poll(online).not.toContain(id('cat'));
  });
});
