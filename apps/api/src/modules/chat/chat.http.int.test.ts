import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { ChatChannelDto, ChatMessageDto, ChatMessagePageDto } from '@plan/validation';
import type { ActingClient } from '@plan/testing';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';

// The built-in chat against the real module stack: who sees what, order, duplicates, unread and live delivery.

let h: OrgAccessHarness;
let org: TestOrg;
let owner: ActingClient;
let ann: ActingClient;
let bob: ActingClient;
let client: ActingClient;
let annId: string;
let bobId: string;
let people: Record<'ann' | 'bob' | 'client', Awaited<ReturnType<TestOrg['addMember']>>>;
const sockets: Socket[] = [];

const say = (text: string, ...more: unknown[]) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }, ...more] }],
});
const at = (id: string) => ({ type: 'mention', attrs: { id, label: 'x' } });
const send = (as: ActingClient, channel: string, text = 'hello', extra: object = {}) =>
  as.post<ChatMessageDto>(`chat/channels/${channel}/messages`, {
    body: say(text),
    clientId: randomUUID(),
    ...extra,
  });
const channelOf = async (as: ActingClient, id: string): Promise<ChatChannelDto | undefined> =>
  (await as.get<ChatChannelDto[]>('chat/channels')).body.find((c) => c.id === id);
const create = async (
  as: ActingClient,
  visibility: 'public' | 'private',
  userIds: string[] = [],
) => {
  const r = await as.post<ChatChannelDto>('chat/channels', {
    name: `c-${randomUUID().slice(0, 8)}`,
    visibility,
    userIds,
  });
  expect(r.status, r.text).toBe(201);
  return r.body;
};

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  org = await h.freshOrg('chat');
  people = {
    ann: await org.addMember('employee', { label: 'ann' }),
    bob: await org.addMember('employee', { label: 'bob' }),
    client: await org.addMember('client', { label: 'client' }),
  };
  owner = h.api.as(org.owner.user, org.org.id);
  ann = h.api.as(people.ann.user, org.org.id);
  bob = h.api.as(people.bob.user, org.org.id);
  client = h.api.as(people.client.user, org.org.id);
  annId = people.ann.user.id;
  bobId = people.bob.user.id;
  expect((await ann.get('chat/channels')).status, 'flag off').toBe(404);
  const on = await owner.patch('settings/feature-flags', { flags: { chat: true } });
  expect(on.status, on.text).toBe(200);
});
afterEach(() => {
  for (const s of sockets.splice(0)) s.disconnect();
});
afterAll(async () => {
  await h?.close();
});

describe('who sees what', () => {
  it('everybody has the general channel, once, even when all open chat at the same moment', async () => {
    const lists = await Promise.all(
      [owner, ann, bob, ann, bob].map((c) => c.get<ChatChannelDto[]>('chat/channels')),
    );
    const ids = lists.map((l) => l.body.filter((c) => c.kind === 'org').map((c) => c.id));
    expect(ids.every((x) => x.length === 1)).toBe(true);
    expect(new Set(ids.flat()).size).toBe(1);
  });

  it('a client is refused everywhere', async () => {
    const general = (await ann.get<ChatChannelDto[]>('chat/channels')).body[0]!.id;
    for (const r of [
      await client.get('chat/channels'),
      await client.get('chat/people'),
      await client.get(`chat/channels/${general}/messages`),
      await send(client, general),
    ])
      expect(r.status, r.text).toBe(403);
    const dm = await ann.post('chat/conversations', { userIds: [people.client.user.id] });
    expect(dm.status).toBe(422);
  });

  it('a private channel is 404 on every route for a non-member, the owner included', async () => {
    const ch = await create(ann, 'private');
    const msg = (await send(ann, ch.id)).body;
    for (const who of [owner, bob]) {
      for (const r of [
        await who.get(`chat/channels/${ch.id}`),
        await who.get(`chat/channels/${ch.id}/messages`),
        await who.get(`chat/channels/${ch.id}/changes?since=0`),
        await who.get(`chat/channels/${ch.id}/members`),
        await who.post(`chat/channels/${ch.id}/join`, {}),
        await who.post(`chat/channels/${ch.id}/read`, { seq: 1 }),
        await send(who, ch.id),
        await who.get(`chat/messages/${msg.id}/replies`),
        await who.get(`chat/messages/${msg.id}/history`),
        await who.patch(`chat/messages/${msg.id}`, { body: say('x') }),
        await who.delete(`chat/messages/${msg.id}`),
      ])
        expect(r.status, r.text).toBe(404);
      expect(await channelOf(who, ch.id)).toBeUndefined();
    }
  });

  it('a direct message is one conversation, also when both open it at once, and nobody else reads it', async () => {
    const [a, b] = await Promise.all([
      ann.post<ChatChannelDto>('chat/conversations', { userIds: [bobId] }),
      bob.post<ChatChannelDto>('chat/conversations', { userIds: [annId] }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.id).toBe(b.body.id);
    expect(a.body.people.map((p) => p.userId)).toEqual([bobId]);
    expect((await owner.get(`chat/channels/${a.body.id}`)).status).toBe(404);
  });

  it('a project channel follows the project: in with the membership, out with it', async () => {
    const project = await owner.post<{ id: string }>('projects', {
      title: 'Chat project',
      code: 'CHATP',
      ownerMembershipId: org.owner.membership.id,
      startDate: '2026-12-14',
      targetDate: '2027-03-31',
    });
    expect(project.status, project.text).toBe(201);
    const mine = (await owner.get<ChatChannelDto[]>('chat/channels')).body.find(
      (c) => c.projectId === project.body.id,
    )!;
    expect(mine).toMatchObject({ kind: 'project', name: 'Chat project' });
    expect((await ann.get(`chat/channels/${mine.id}`)).status).toBe(404);
    const add = await owner.post(`projects/${project.body.id}/members`, {
      membershipId: people.ann.membership.id,
      role: 'contributor',
    });
    expect(add.status, add.text).toBe(201);
    expect(await channelOf(ann, mine.id)).toBeDefined();
    expect((await send(ann, mine.id)).status).toBe(201);
    await owner.delete(`projects/${project.body.id}/members/${people.ann.membership.id}`);
    expect(await channelOf(ann, mine.id)).toBeUndefined();
    expect((await send(ann, mine.id)).status).toBe(404);
  });
});

describe('sending', () => {
  it('30 parallel messages of two people: no loss, no gap, one order', async () => {
    const ch = await create(ann, 'private', [bobId]);
    const sent = await Promise.all(
      Array.from({ length: 30 }, (_, i) => send(i % 2 ? ann : bob, ch.id, `m${i}`)),
    );
    expect(sent.every((r) => r.status === 201)).toBe(true);
    const page = (await ann.get<ChatMessagePageDto>(`chat/channels/${ch.id}/messages?limit=100`))
      .body;
    expect(page.items.map((m) => m.seq)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  it('the same clientId sent five times at once is one message for everybody', async () => {
    const ch = await create(ann, 'private');
    const clientId = randomUUID();
    const all = await Promise.all(
      Array.from({ length: 5 }, () => send(ann, ch.id, 'once', { clientId })),
    );
    expect(all.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(all.map((r) => r.body.id)).size).toBe(1);
    expect((await channelOf(ann, ch.id))!.lastSeq).toBe(1);
  });

  it('pages back through history without gaps or repeats', async () => {
    const ch = await create(ann, 'private');
    for (let i = 0; i < 12; i++) await send(ann, ch.id, `m${i}`);
    const seen: number[] = [];
    let before = '';
    for (;;) {
      const p = (
        await ann.get<ChatMessagePageDto>(`chat/channels/${ch.id}/messages?limit=5${before}`)
      ).body;
      seen.unshift(...p.items.map((m) => m.seq));
      if (!p.hasMore) break;
      before = `&before=${p.items[0]!.seq}`;
    }
    expect(seen).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it('refuses an empty message, a reply to a reply and a reply across conversations', async () => {
    const ch = await create(ann, 'private');
    const other = await create(ann, 'private');
    const root = (await send(ann, ch.id)).body;
    const reply = await send(ann, ch.id, 'r', { parentId: root.id });
    expect(reply.status).toBe(201);
    expect((await send(ann, ch.id, ' ')).status).toBe(422);
    expect((await send(ann, ch.id, 'x', { parentId: reply.body.id })).status).toBe(422);
    expect((await send(ann, other.id, 'x', { parentId: root.id })).status).toBe(422);
    const page = (await ann.get<ChatMessagePageDto>(`chat/channels/${ch.id}/messages`)).body;
    expect(page.items.map((m) => [m.id, m.replyCount])).toEqual([[root.id, 1]]);
  });
});

describe('editing, deleting, catching up', () => {
  it('only the author edits; a stale edit is refused; a deleted text is gone for everybody', async () => {
    const ch = await create(ann, 'private', [bobId]);
    const m = (await send(bob, ch.id, 'secret text')).body;
    expect((await ann.patch(`chat/messages/${m.id}`, { body: say('x') })).status).toBe(403);
    const edited = await bob.patch<ChatMessageDto>(`chat/messages/${m.id}`, {
      body: say('better'),
      expectedVersion: 1,
    });
    expect(edited.body).toMatchObject({ text: 'better', version: 2 });
    expect(
      (await bob.patch(`chat/messages/${m.id}`, { body: say('old'), expectedVersion: 1 })).status,
    ).toBe(409);
    // ann created the channel, so she manages it
    expect((await ann.delete(`chat/messages/${m.id}`)).status).toBe(204);
    const page = await bob.get<ChatMessagePageDto>(`chat/channels/${ch.id}/messages`);
    expect(page.body.items[0]).toMatchObject({ body: null, text: null });
    expect(page.text).not.toContain('better');
    expect((await ann.get(`chat/messages/${m.id}/history`)).status).toBe(403);
  });

  it('changes since N: exactly what was sent, edited and deleted meanwhile', async () => {
    const ch = await create(ann, 'private');
    const [a, b] = [(await send(ann, ch.id, 'a')).body, (await send(ann, ch.id, 'b')).body];
    const since = b.changeNo;
    await ann.patch(`chat/messages/${a.id}`, { body: say('a2') });
    const c = (await send(ann, ch.id, 'c')).body;
    await ann.delete(`chat/messages/${b.id}`);
    const r = await ann.get<{ items: ChatMessageDto[]; lastChange: number }>(
      `chat/channels/${ch.id}/changes?since=${since}`,
    );
    expect(r.body.items.map((m) => m.id)).toEqual([a.id, c.id, b.id]);
    expect(r.body.lastChange).toBe(since + 3);
  });
});

describe('unread and mentions', () => {
  it('counts what others wrote, not my own and not replies, and never goes back', async () => {
    const ch = await create(ann, 'private', [bobId]);
    const m1 = (await send(ann, ch.id)).body;
    await send(ann, ch.id);
    await send(ann, ch.id, 'reply', { parentId: m1.id });
    expect((await channelOf(bob, ch.id))!.unread).toBe(2);
    expect((await channelOf(ann, ch.id))!.unread).toBe(0);
    expect(
      (await bob.post<{ unread: number }>(`chat/channels/${ch.id}/read`, { seq: 1 })).body.unread,
    ).toBe(1);
    await bob.post(`chat/channels/${ch.id}/read`, { seq: 3 });
    await bob.post(`chat/channels/${ch.id}/read`, { seq: 1 });
    expect((await channelOf(bob, ch.id))!.unread).toBe(0);
  });

  it('a newcomer does not get the history as unread', async () => {
    const ch = await create(ann, 'public');
    for (let i = 0; i < 3; i++) await send(ann, ch.id);
    const joined = await bob.post<ChatChannelDto>(`chat/channels/${ch.id}/join`, {});
    expect(joined.body.unread).toBe(0);
  });

  it('a mention counts and notifies only somebody who can read the conversation', async () => {
    const ch = await create(ann, 'private', [bobId]);
    const outsider = org.owner.user.id;
    const r = await ann.post<ChatMessageDto>(`chat/channels/${ch.id}/messages`, {
      body: say('hey ', at(bobId), at(outsider)),
      clientId: randomUUID(),
    });
    expect(r.status, r.text).toBe(201);
    expect((await channelOf(bob, ch.id))!.mentions).toBe(1);
    const rows = await h.systemDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.org_id', ${org.org.id}, true)`;
      return tx.outboxEvent.findMany({ where: { organizationId: org.org.id, resourceId: ch.id } });
    });
    const recipients = rows.flatMap((e) =>
      (e.payload as { recipients: { userId: string }[] }).recipients.map((x) => x.userId),
    );
    expect(recipients).toEqual([bobId]);
  });
});

describe('managing a channel', () => {
  it('names are unique, archive makes it read-only, and it can come back', async () => {
    const ch = await create(ann, 'public');
    const dup = await bob.post('chat/channels', { name: ch.name!.toUpperCase() });
    expect(dup.status).toBe(409);
    expect(
      (await bob.patch(`chat/channels/${ch.id}`, { name: 'x', expectedVersion: 1 })).status,
    ).toBe(403);
    const off = await ann.patch<ChatChannelDto>(`chat/channels/${ch.id}`, {
      archived: true,
      expectedVersion: 1,
    });
    expect(off.status, off.text).toBe(200);
    expect((await send(ann, ch.id)).status).toBe(409);
    await ann.patch(`chat/channels/${ch.id}`, { archived: false, expectedVersion: 2 });
    expect((await send(ann, ch.id)).status).toBe(201);
  });

  it('the last manager cannot leave a private channel with people in it', async () => {
    const ch = await create(ann, 'private', [bobId]);
    expect((await ann.post(`chat/channels/${ch.id}/leave`, {})).status).toBe(409);
    expect((await bob.post(`chat/channels/${ch.id}/leave`, {})).status).toBe(204);
    expect((await ann.post(`chat/channels/${ch.id}/leave`, {})).status).toBe(204);
  });
});

describe('live', () => {
  const live = async (who: { user: (typeof people)['ann']['user'] }) => {
    const token = await h.issuer.mint({
      sub: who.user.sub,
      email: who.user.email,
      name: who.user.displayName,
      email_verified: true,
    });
    const url = (await h.app.getUrl()).replace('[::1]', '127.0.0.1');
    const s = connect(url, {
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
    const got: ChatMessageDto[] = [];
    s.on('chat.message', (m: ChatMessageDto) => got.push(m));
    const ack = (await s.emitWithAck('subscribe', { type: 'chat', id: org.org.id })) as {
      ok: boolean;
    };
    return { s, got, ack };
  };
  const settle = () => new Promise((r) => setTimeout(r, 300));

  it('delivers the whole message to members only, and stops at once for somebody removed', async () => {
    const ch = await create(ann, 'private', [bobId]);
    const b = await live(people.bob);
    const o = await live(org.owner);
    expect(b.ack.ok && o.ack.ok).toBe(true);
    const m = (await send(ann, ch.id, 'live')).body;
    await expect.poll(() => b.got.length).toBe(1);
    expect(b.got[0]).toEqual(m);
    await ann.delete(`chat/channels/${ch.id}/members/${bobId}`);
    await send(ann, ch.id, 'after');
    await settle();
    expect(b.got).toHaveLength(1);
    expect(o.got).toHaveLength(0);
  });

  it('refuses the group of another organization, and a client', async () => {
    const b = await live(people.bob);
    expect(await b.s.emitWithAck('subscribe', { type: 'chat', id: h.fx.orgA.id })).toMatchObject({
      ok: false,
    });
    expect((await live(people.client)).ack.ok).toBe(false);
  });
});
