import type { ChatChannelDto, ChatMessageDto, RichDoc } from '@plan/validation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatError, type ChatApi } from './api';
import { isChatCall } from './paths';
import { ChatStore, mergeMessages } from './store';

const C = 'c1';
const ME = { userId: 'me', displayName: 'Me' };
const doc = (text: string): RichDoc =>
  ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  }) as RichDoc;

const msg = (seq: number, over: Partial<ChatMessageDto> = {}): ChatMessageDto => ({
  id: `m${seq}`,
  channelId: C,
  seq,
  changeNo: seq,
  parentId: null,
  clientId: `client${seq}`,
  author: { userId: 'other', displayName: 'Other' },
  body: doc(`text ${seq}`),
  text: `text ${seq}`,
  version: 1,
  createdAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
  editedAt: null,
  deletedAt: null,
  replyCount: 0,
  lastReplyAt: null,
  ...over,
});

const channel = (over: Partial<ChatChannelDto> = {}): ChatChannelDto => ({
  id: C,
  kind: 'channel',
  visibility: 'public',
  name: 'general',
  topic: null,
  projectId: null,
  people: [],
  joined: true,
  archived: false,
  lastSeq: 3,
  lastChange: 3,
  lastReadSeq: 3,
  unread: 0,
  mentions: 0,
  lastMessageAt: null,
  version: 1,
  capabilities: { post: true, manage: false, leave: true },
  ...over,
});

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

let api: { [K in keyof ChatApi]: ReturnType<typeof vi.fn> };
let store: ChatStore;
let n: number;

beforeEach(async () => {
  n = 0;
  const names =
    'channels channel browse people members page changes send edit remove read create update open join leave addMembers removeMember';
  api = Object.fromEntries(names.split(' ').map((k) => [k, vi.fn()])) as typeof api;
  api.channels.mockResolvedValue([channel()]);
  api.channel.mockResolvedValue(channel());
  api.page.mockResolvedValue({ items: [msg(1), msg(2), msg(3)], hasMore: false });
  api.changes.mockResolvedValue({ items: [], lastChange: 3, reset: false });
  api.read.mockResolvedValue({ unread: 0 });
  store = new ChatStore(api as unknown as ChatApi, ME, () => `new${++n}`);
  await store.loadChannels();
});
const seqs = () => store.conversation(C).items.map((m) => m.seq);

describe('mergeMessages', () => {
  it('orders by seq whatever the order of arrival, and keeps the array when nothing changed', () => {
    const base = [msg(1), msg(4)];
    expect(mergeMessages(base, [msg(3), msg(5), msg(2)]).map((m) => m.seq)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(mergeMessages(base, [msg(4)])).toBe(base);
  });
  it('an old version never replaces a newer one', () => {
    const edited = msg(1, { changeNo: 9, text: 'edited' });
    expect(mergeMessages([edited], [msg(1)])[0]).toBe(edited);
  });
});

describe('sending', () => {
  beforeEach(() => store.open(C));

  it('shows the message before the server answers and never shows it twice', async () => {
    let answer!: (m: ChatMessageDto) => void;
    api.send.mockReturnValue(new Promise((r) => (answer = r)));
    store.send(C, doc('hi'));
    expect(store.conversation(C).pending).toHaveLength(1);
    await flush();
    const stored = msg(4, { clientId: 'new1', author: ME });
    // The push overtakes the answer of the request.
    store.onMessage(stored, true);
    expect(store.conversation(C).pending).toHaveLength(0);
    expect(seqs()).toEqual([1, 2, 3, 4]);
    answer(stored);
    await flush();
    expect(seqs()).toEqual([1, 2, 3, 4]);
    expect(store.channel(C)!.unread).toBe(0);
  });

  it('keeps the typed order: the second request starts after the first one ended', async () => {
    let answer!: (m: ChatMessageDto) => void;
    api.send.mockReturnValueOnce(new Promise((r) => (answer = r)));
    api.send.mockResolvedValueOnce(msg(5, { clientId: 'new2', author: ME }));
    store.send(C, doc('a'));
    store.send(C, doc('b'));
    await flush();
    expect(api.send).toHaveBeenCalledTimes(1);
    answer(msg(4, { clientId: 'new1', author: ME }));
    await flush();
    expect(api.send).toHaveBeenCalledTimes(2);
    expect(seqs()).toEqual([1, 2, 3, 4, 5]);
  });

  it('a failed message stays, and retrying uses the same id', async () => {
    api.send.mockRejectedValueOnce(new ChatError(0, 'OFFLINE'));
    store.send(C, doc('hi'));
    await flush();
    expect(store.conversation(C).pending[0]).toMatchObject({ failed: true });
    api.send.mockResolvedValueOnce(msg(4, { clientId: 'new1', author: ME }));
    store.retry(C, 'new1');
    await flush();
    expect(api.send.mock.calls.map((c) => c[2])).toEqual(['new1', 'new1']);
    expect(store.conversation(C).pending).toHaveLength(0);
  });
});

describe('catching up', () => {
  it('after a reconnect it asks only for what changed', async () => {
    store.setActive(C);
    await store.open(C);
    store.setLive(true);
    await flush();
    store.setLive(false);
    api.changes.mockClear();
    api.changes.mockResolvedValue({
      items: [
        msg(1, { changeNo: 4, body: null, text: null, deletedAt: 'x' }),
        msg(4, { changeNo: 5 }),
      ],
      lastChange: 5,
      reset: false,
    });
    store.setLive(true);
    await flush();
    expect(api.changes).toHaveBeenCalledWith(C, 3);
    expect(api.page).toHaveBeenCalledTimes(1);
    expect(seqs()).toEqual([1, 2, 3, 4]);
    expect(store.conversation(C).items[0]!.deletedAt).toBe('x');
    expect(store.conversation(C).lastChange).toBe(5);
  });

  it('a push after a hole is shown, and the hole is fetched', async () => {
    store.setActive(C);
    await store.open(C);
    api.changes.mockResolvedValue({ items: [msg(4), msg(5)], lastChange: 5, reset: false });
    store.onMessage(msg(5), true);
    await flush();
    expect(api.changes).toHaveBeenLastCalledWith(C, 3);
    expect(seqs()).toEqual([1, 2, 3, 4, 5]);
  });

  it('after too many changes the newest page is loaded again', async () => {
    await store.open(C);
    api.changes.mockResolvedValue({ items: [], lastChange: 900, reset: true });
    api.channel.mockResolvedValue(channel({ lastSeq: 900, lastChange: 900 }));
    api.page.mockResolvedValue({ items: [msg(899), msg(900)], hasMore: true });
    await store.open(C);
    expect(seqs()).toEqual([899, 900]);
    expect(store.conversation(C).lastChange).toBe(900);
  });

  it('a conversation the person was removed from is emptied', async () => {
    await store.open(C);
    api.changes.mockRejectedValue(new ChatError(404, 'NOT_FOUND'));
    await store.open(C);
    expect(store.conversation(C)).toMatchObject({ status: 'gone', items: [] });
  });
});

describe('being added', () => {
  it('opens the conversation on screen as soon as the person may read it', async () => {
    api.channels.mockResolvedValue([]);
    await store.loadChannels();
    api.channel.mockRejectedValueOnce(new ChatError(404, 'NOT_FOUND'));
    store.setActive(C);
    await store.open(C);
    expect(store.conversation(C).status).toBe('gone');
    api.channels.mockResolvedValue([channel()]);
    await store.loadChannels();
    await flush();
    expect(store.conversation(C).status).toBe('ready');
    expect(seqs()).toEqual([1, 2, 3]);
  });
});

describe('unread', () => {
  it('counts messages of others, not mine and not replies, and counts mentions', () => {
    store.onMessage(msg(4), true);
    store.onMessage(msg(5, { parentId: 'm1' }), true);
    const body = { type: 'doc', content: [{ type: 'mention', attrs: { id: 'me' } }] };
    store.onMessage(msg(6, { body: body as unknown as RichDoc }), true);
    expect(store.channel(C)).toMatchObject({ unread: 2, mentions: 1, lastSeq: 6 });
    store.onMessage(msg(6), true);
    expect(store.channel(C)!.unread).toBe(2);
  });

  it('reading clears the badge at once and tells the server once per second', () => {
    vi.useFakeTimers();
    try {
      store.onMessage(msg(4), true);
      store.markRead(C);
      expect(store.channel(C)!.unread).toBe(0);
      store.onMessage(msg(5), true);
      store.markRead(C);
      vi.advanceTimersByTime(1000);
      expect(api.read.mock.calls).toEqual([[C, 5]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('typing-speed pushes to one conversation do not notify the readers of another', () => {
    const other = vi.fn();
    store.subscribe('c2', other);
    store.onMessage(msg(4), true);
    expect(other).not.toHaveBeenCalled();
  });
});

describe('isChatCall', () => {
  const id = '0b8f8f52-52a8-4f0c-8f0e-1d2c3b4a5968';
  it('lets only chat routes through', () => {
    expect(isChatCall('GET', 'channels')).toBe(true);
    expect(isChatCall('POST', `channels/${id}/messages`)).toBe(true);
    for (const [m, p] of [
      ['GET', '../users'],
      ['GET', `channels/${id}/../../users`],
      ['DELETE', `channels/${id}`],
      ['POST', 'people'],
      ['GET', 'channels/x'],
    ] as const)
      expect(isChatCall(m, p), `${m} ${p}`).toBe(false);
  });
});
