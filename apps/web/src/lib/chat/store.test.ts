import type { ChatChannelDto, ChatMessageDto, ChatTaskCardDto, RichDoc } from '@plan/validation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatError, type ChatApi } from './api';
import { isChatCall } from './paths';
import { readSeq, readSide, threadOf } from './navigate';
import { ChatStore, draftKey, mergeMessages, toggled } from './store';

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
  replyUsers: [],
  reactions: [],
  attachments: [],
  pinned: null,
  taskIds: [],
  update: null,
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
  muted: false,
  archived: false,
  lastSeq: 3,
  lastChange: 3,
  lastReadSeq: 3,
  unread: 0,
  mentions: 0,
  lastMessageAt: null,
  version: 1,
  projectUpdates: false,
  capabilities: { post: true, manage: false, leave: true, projectUpdates: false },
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
    'channels channel browse people members page changes send edit remove read create update open join leave addMembers removeMember message replies react pin pins files search mute presence projectUpdates taskCards createTask';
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

describe('threads', () => {
  const reply = (seq: number, over: Partial<ChatMessageDto> = {}) =>
    msg(seq, { parentId: 'm1', ...over });
  beforeEach(async () => {
    api.message.mockResolvedValue(msg(1));
    api.replies.mockResolvedValue({ items: [reply(4)], hasMore: false });
    await store.open(C);
  });

  it('loads every answer, page after page', async () => {
    api.replies.mockResolvedValueOnce({ items: [reply(4)], hasMore: true });
    api.replies.mockResolvedValueOnce({ items: [reply(5)], hasMore: false });
    await store.openThread(C, 'm1');
    expect(api.replies.mock.calls.map((c) => c[1])).toEqual([0, 4]);
    expect(store.thread('m1').items.map((m) => m.seq)).toEqual([4, 5]);
  });

  it('a pushed answer reaches the thread and the counter of its message, never the conversation', async () => {
    await store.openThread(C, 'm1');
    store.onMessage(reply(5), true);
    store.onMessage(reply(5), true);
    expect(store.thread('m1').items.map((m) => m.seq)).toEqual([4, 5]);
    expect(seqs()).toEqual([1, 2, 3]);
    expect(store.conversation(C).items[0]).toMatchObject({
      replyCount: 1,
      replyUsers: [{ userId: 'other' }],
    });
  });

  it('an answer that arrives while the thread loads is not lost', async () => {
    let answer!: (p: unknown) => void;
    api.replies.mockReturnValue(new Promise((r) => (answer = r)));
    const open = store.openThread(C, 'm1');
    await flush();
    store.onMessage(reply(5), true);
    answer({ items: [reply(4)], hasMore: false });
    await open;
    expect(store.thread('m1').items.map((m) => m.seq)).toEqual([4, 5]);
  });

  it('a deleted answer makes the server count again', async () => {
    api.message.mockResolvedValue(msg(1, { replyCount: 2 }));
    store.onMessage(reply(5, { deletedAt: 'x', body: null }), false);
    await flush();
    expect(store.conversation(C).items[0]!.replyCount).toBe(2);
  });

  it('an answer that is being sent belongs to its thread', async () => {
    api.send.mockResolvedValue(reply(5, { clientId: 'new1', author: ME }));
    await store.openThread(C, 'm1');
    store.send(C, doc('yes'), { parentId: 'm1' });
    expect(store.conversation(C).pending[0]!.parentId).toBe('m1');
    await flush();
    expect(api.send.mock.calls[0]![3]).toEqual({ parentId: 'm1' });
    expect(store.conversation(C).pending).toHaveLength(0);
    expect(store.thread('m1').items.map((m) => m.seq)).toEqual([4, 5]);
  });
});

describe('an old part of the conversation', () => {
  beforeEach(async () => {
    await store.open(C);
    api.page.mockResolvedValue({
      items: [msg(50), msg(51)],
      hasMore: true,
      hasNewer: true,
      focus: { id: 'm50', parentId: null },
    });
    await store.jump(C, 50);
  });

  it('keeps new messages out until everything between is loaded', async () => {
    expect(seqs()).toEqual([50, 51]);
    store.onMessage(msg(60, { changeNo: 4 }), true);
    expect(seqs()).toEqual([50, 51]);
    // the server read this page before message 60 was stored
    api.page.mockResolvedValue({ items: [msg(52)], hasMore: false });
    await store.loadNewer(C);
    expect(store.conversation(C).hasNewer).toBe(true);
    api.page.mockResolvedValue({ items: [msg(60, { changeNo: 4 })], hasMore: false });
    await store.loadNewer(C);
    expect(seqs()).toEqual([50, 51, 52, 60]);
    expect(store.conversation(C).hasNewer).toBe(false);
  });

  it('goes back to the newest messages', async () => {
    api.page.mockResolvedValue({ items: [msg(99), msg(100)], hasMore: true });
    await store.toNewest(C);
    expect(seqs()).toEqual([99, 100]);
    expect(store.conversation(C).hasNewer).toBe(false);
  });

  it('does not ask again for a message that is there', async () => {
    api.page.mockClear();
    expect(await store.jump(C, 51)).toMatchObject({ id: 'm51' });
    expect(api.page).not.toHaveBeenCalled();
  });
});

describe('reactions, files and mute', () => {
  beforeEach(() => store.open(C));

  it('a reaction shows at once and goes away again when it is refused', async () => {
    api.message.mockResolvedValue(msg(1));
    api.react.mockRejectedValue(new ChatError(409, 'CHAT_TOO_MANY_REACTIONS'));
    const done = store.react(msg(1), '👍');
    expect(store.conversation(C).items[0]!.reactions).toEqual([{ emoji: '👍', users: [ME] }]);
    await expect(done).rejects.toThrow('CHAT_TOO_MANY_REACTIONS');
    expect(store.conversation(C).items[0]!.reactions).toEqual([]);
  });

  it('two quick presses are sent in order and end where the person left them', async () => {
    api.react.mockResolvedValueOnce(
      msg(1, { changeNo: 4, reactions: [{ emoji: '👍', users: [ME] }] }),
    );
    api.react.mockResolvedValueOnce(msg(1, { changeNo: 5 }));
    await Promise.all([store.react(msg(1), '👍'), store.react(msg(1), '👍')]);
    expect(api.react.mock.calls.map((c) => c[2])).toEqual([true, false]);
    expect(store.conversation(C).items[0]!.reactions).toEqual([]);
  });

  it('many quick presses: an answer to an earlier one never changes what the last one did', async () => {
    const other = { userId: 'other', displayName: 'Other' };
    let change = 3;
    let mine = false;
    api.react.mockImplementation(async (_id: string, _emoji: string, on: boolean) => {
      await new Promise((r) => setTimeout(r, 1));
      mine = on;
      const m = msg(1, {
        changeNo: ++change,
        reactions: [{ emoji: '👍', users: mine ? [other, ME] : [other] }],
      });
      store.onMessage(m, false); // the push arrives as well
      return m;
    });
    const shown = () =>
      store.conversation(C).items[0]!.reactions.some((r) => r.users.some((u) => u.userId === 'me'));
    const all: Promise<void>[] = [];
    for (let i = 0; i < 7; i++) {
      all.push(store.react(msg(1), '👍'));
      expect(shown()).toBe(i % 2 === 0);
      await new Promise((r) => setTimeout(r, 1));
      expect(shown()).toBe(i % 2 === 0);
    }
    await Promise.all(all);
    expect(mine).toBe(true);
    expect(store.conversation(C).items[0]!.reactions).toEqual([
      { emoji: '👍', users: [other, ME] },
    ]);
  });

  it('toggled keeps the others', () => {
    const other = { userId: 'other', displayName: 'Other' };
    const both = [{ emoji: '👍', users: [other, ME] }];
    expect(toggled(both, '👍', ME, false)).toEqual([{ emoji: '👍', users: [other] }]);
  });

  it('a file becomes usable when its scan ends, and never waits again after an old answer', () => {
    const file = { id: 'f', name: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 1 };
    const waiting = msg(4, { attachments: [{ ...file, status: 'scanning' }] });
    store.onMessage(waiting, true);
    store.onFile({ channelId: C, fileId: 'f', status: 'ready' });
    store.onMessage(waiting, true);
    expect(store.conversation(C).items.at(-1)!.attachments[0]!.status).toBe('ready');
  });

  it('a chosen file is uploaded, and one removed meanwhile stays away', async () => {
    let end!: (r: { ok: true; file: { id: string } }) => void;
    const upload = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, file: { id: 'f1' } })
      .mockReturnValueOnce(new Promise((r) => (end = r)));
    const key = draftKey(C, null);
    store.attach(key, [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')], upload);
    await flush();
    store.detach(key, store.files(key)[1]!.key);
    end({ ok: true, file: { id: 'f2' } });
    await flush();
    expect(store.takeFiles(key).map((f) => f.id)).toEqual(['f1']);
    expect(store.files(key)).toHaveLength(0);
  });

  it('an upload that was cut off goes again, and a file the scan stops never leaves', async () => {
    const upload = vi
      .fn()
      .mockRejectedValueOnce(new Error('cut'))
      .mockResolvedValue({ ok: true, file: { id: 'f1' } });
    const key = draftKey(C, null);
    const file = new File(['a'], 'a.txt');
    store.attach(key, [file], upload);
    await flush();
    const draft = store.files(key)[0]!;
    expect(draft.error).toBe('network');
    store.attachAgain(key, draft.key);
    await flush();
    expect(upload.mock.calls[1]![0]).toBe(file);
    expect(store.files(key)[0]).toMatchObject({ id: 'f1', error: null });
    store.onFile({ channelId: C, fileId: 'f1', status: 'blocked' });
    expect(store.files(key)[0]).toMatchObject({ id: null, error: 'quarantined' });
    // the verdict can be faster than the answer to the upload
    store.attach(key, [file], upload);
    await flush();
    expect(store.files(key)[1]).toMatchObject({ id: null, error: 'quarantined' });
    expect(store.takeFiles(key)).toEqual([]);
  });

  it('a refused message says why, one that did not arrive has no reason', async () => {
    api.send.mockRejectedValueOnce(new ChatError(422, 'CHAT_INVALID_FILES'));
    api.send.mockRejectedValueOnce(new ChatError(0, 'OFFLINE'));
    store.send(C, doc('a'));
    store.send(C, doc('b'));
    await flush();
    await flush();
    expect(store.conversation(C).pending.map((p) => p.refusal?.code)).toEqual([
      'CHAT_INVALID_FILES',
      undefined,
    ]);
  });

  it('a muted conversation is not in the badge, a mention in it is', async () => {
    api.channels.mockResolvedValue([channel({ kind: 'dm', muted: true, unread: 3, mentions: 1 })]);
    await store.loadChannels();
    expect(store.unreadTotal).toEqual({ count: 1, any: false });
  });
});

describe('typing', () => {
  const other = { userId: 'other', displayName: 'Other' };
  it('shows the others for a while, until their message arrives', () => {
    vi.useFakeTimers();
    try {
      const push = { type: 'chat_channel', id: C, thread: null };
      store.onTyping({ ...push, user: ME });
      expect(store.typing(C)).toEqual([]);
      expect(store.online.has(other.userId)).toBe(false);
      store.onTyping({ ...push, user: other });
      expect(store.typing(C)).toEqual([other]);
      expect(store.online.has(other.userId), 'who writes is here').toBe(true);
      vi.advanceTimersByTime(6000);
      expect(store.typing(C)).toEqual([]);
      store.onTyping({ ...push, user: other });
      store.onMessage(msg(4), true);
      expect(store.typing(C)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is told at most every three seconds, and only while connected', () => {
    const say = vi.fn();
    store.tellTyping(C, null);
    store.setLive(true, say);
    store.tellTyping(C, null);
    store.tellTyping(C, null);
    expect(say.mock.calls).toEqual([['typing', { type: 'chat_channel', id: C }]]);
  });
});

describe('tasks and project updates', () => {
  const card = (id: string, over: Partial<ChatTaskCardDto> = {}): ChatTaskCardDto => ({
    id,
    code: 'WEB-1',
    title: 'Fix the header',
    status: 'todo',
    priority: 'medium',
    dueDate: null,
    overdue: false,
    projectId: 'p1',
    assignees: [],
    ...over,
  });
  afterEach(() => vi.useRealTimers());

  it('many cards are one request, and a task that is not theirs is known as such', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('document', { visibilityState: 'visible' });
    api.taskCards.mockResolvedValue([card('a')]);
    const stop = [store.watchTask('a'), store.watchTask('b'), store.watchTask('a')];
    expect(store.taskCard('a')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(50);
    expect(api.taskCards).toHaveBeenCalledTimes(1);
    expect(api.taskCards).toHaveBeenCalledWith(['a', 'b']);
    expect(store.taskCard('a')?.code).toBe('WEB-1');
    expect(store.taskCard('b')).toBeNull();

    api.taskCards.mockResolvedValue([card('a', { status: 'completed' })]);
    await vi.advanceTimersByTimeAsync(30_100);
    expect(store.taskCard('a')?.status).toBe('completed');
    stop.forEach((s) => s());
    api.taskCards.mockClear();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(api.taskCards, 'nothing is asked when no card is on screen').not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('what happens in the project is never unread', async () => {
    await store.loadChannels();
    const before = store.channels!.find((c) => c.id === C)!.unread;
    store.onMessage(msg(9, { update: { type: 'project_status', status: 'active' } }), true);
    const after = store.channels!.find((c) => c.id === C)!;
    expect(after.unread).toBe(before);
    expect(after.lastSeq).toBe(9);
  });
});

describe('the address', () => {
  it('knows panels, threads and messages, and nothing else', () => {
    const id = '0b8f8f52-52a8-4f0c-8f0e-1d2c3b4a5968';
    expect(threadOf(readSide(id))).toBe(id);
    expect(threadOf(readSide('pins'))).toBeNull();
    expect(readSide('../x')).toBeNull();
    expect(['12', '0', '-1', '1e3', null].map(readSeq)).toEqual([12, null, null, null, null]);
  });
});

describe('isChatCall', () => {
  const id = '0b8f8f52-52a8-4f0c-8f0e-1d2c3b4a5968';
  it('lets only chat routes through', () => {
    expect(isChatCall('GET', 'channels')).toBe(true);
    expect(isChatCall('POST', `channels/${id}/messages`)).toBe(true);
    expect(isChatCall('POST', `messages/${id}/tasks`)).toBe(true);
    expect(isChatCall('GET', 'tasks')).toBe(true);
    expect(isChatCall('POST', 'tasks')).toBe(false);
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
