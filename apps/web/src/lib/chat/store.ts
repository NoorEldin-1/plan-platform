import type {
  ChatChannelDto,
  ChatMessageDto,
  ChatMessagePageDto,
  ChatPersonDto,
  RichDoc,
} from '@plan/validation';
import { ChatError, type ChatApi } from './api';

/** A message typed here that the server has not confirmed yet. */
export interface PendingMessage {
  clientId: string;
  body: RichDoc;
  createdAt: string;
  failed: boolean;
}

export interface Conversation {
  status: 'idle' | 'loading' | 'ready' | 'error' | 'gone';
  /** Top-level messages, oldest first, without holes. */
  items: readonly ChatMessageDto[];
  pending: readonly PendingMessage[];
  hasOlder: boolean;
  loadingOlder: boolean;
  /** Highest change this tab has applied without a hole before it. */
  lastChange: number;
}

const EMPTY: Conversation = {
  status: 'idle',
  items: [],
  pending: [],
  hasOlder: false,
  loadingOlder: false,
  lastChange: 0,
};

/** Conversations kept in memory; the least recently opened ones are dropped. */
const KEEP = 12;
/** Messages kept per conversation after leaving it, so memory stays flat over a working day. */
const KEEP_ITEMS = 100;
const READ_EVERY_MS = 1000;

type Listener = () => void;

/** Inserts or replaces by id, keeping the order by seq. An older version never replaces a newer one. */
export function mergeMessages(
  items: readonly ChatMessageDto[],
  incoming: readonly ChatMessageDto[],
): readonly ChatMessageDto[] {
  if (incoming.length === 0) return items;
  let next: ChatMessageDto[] | null = null;
  for (const m of incoming) {
    const list: readonly ChatMessageDto[] = next ?? items;
    // Almost always a new last message: look from the end.
    let i = list.length - 1;
    while (i >= 0 && list[i]!.seq > m.seq) i--;
    const same = i >= 0 && list[i]!.id === m.id ? list[i]! : null;
    if (same && same.changeNo > m.changeNo) continue;
    if (same && same.changeNo === m.changeNo && same.replyCount === m.replyCount) continue;
    next ??= [...items];
    if (same) next[i] = m;
    else next.splice(i + 1, 0, m);
  }
  return next ?? items;
}

/**
 * All chat state of one tab, outside React: a push touches only the components that read what changed. Conversations
 * catch up by change number after a disconnect, so nothing sent, edited or deleted meanwhile is missed.
 */
export class ChatStore {
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly conversations = new Map<string, Conversation>();
  private readonly loads = new Map<string, Promise<void>>();
  private readonly readTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly readTo = new Map<string, number>();
  private readonly seenReplies = new Set<string>();
  private readonly order: string[] = [];
  private readonly drafts = new Map<string, RichDoc>();
  /** Conversations on screen that are not in the list: open channels this person has not joined. */
  private readonly previews = new Map<string, ChatChannelDto>();
  private channelList: readonly ChatChannelDto[] | null = null;
  private listLoad: Promise<void> | null = null;
  private listAgain = false;
  private listError = false;
  private connected = false;
  private activeId: string | null = null;

  constructor(
    readonly api: ChatApi,
    readonly me: ChatPersonDto,
    private readonly newId: () => string = () => crypto.randomUUID(),
  ) {}

  // ---- subscriptions ---------------------------------------------------------------------------

  /** Keys: `list`, `live`, or a conversation id. */
  subscribe(key: string, listener: Listener): () => void {
    let set = this.listeners.get(key);
    if (!set) this.listeners.set(key, (set = new Set()));
    set.add(listener);
    return () => void set.delete(listener);
  }

  private emit(key: string): void {
    this.listeners.get(key)?.forEach((l) => l());
  }

  // ---- channel list ----------------------------------------------------------------------------

  get channels(): readonly ChatChannelDto[] | null {
    return this.channelList;
  }
  get channelsFailed(): boolean {
    return this.listError;
  }
  channel(id: string): ChatChannelDto | undefined {
    return this.channelList?.find((c) => c.id === id) ?? this.previews.get(id);
  }
  get active(): string | null {
    return this.activeId;
  }

  /**
   * What the server rendered, used while rendering for the first time: nobody is notified in the middle of a render,
   * and data this tab already has is newer and stays.
   */
  hydrate(initial: {
    channels?: readonly ChatChannelDto[] | undefined;
    preview?: ChatChannelDto | undefined;
    page?: { id: string; page: ChatMessagePageDto; lastChange: number } | undefined;
  }): void {
    const changed: string[] = [];
    if (initial.channels && !this.channelList) {
      this.channelList = initial.channels;
      changed.push('list');
    }
    if (initial.preview && !this.channel(initial.preview.id)) {
      this.previews.set(initial.preview.id, initial.preview);
      changed.push('list');
    }
    if (initial.page && this.conversation(initial.page.id).status === 'idle') {
      const { id, page, lastChange } = initial.page;
      this.conversations.set(id, {
        ...EMPTY,
        status: 'ready',
        items: page.items,
        hasOlder: page.hasMore,
        lastChange,
      });
      changed.push(id);
    }
    if (changed.length) queueMicrotask(() => changed.forEach((k) => this.emit(k)));
  }

  setChannels(channels: readonly ChatChannelDto[]): void {
    this.listError = false;
    const active = this.activeId;
    const wasListed = active !== null && !!this.channelList?.some((c) => c.id === active);
    // A push may already have moved a conversation further than this answer knows.
    this.channelList = channels.map((c) => {
      const read = this.readTo.get(c.id) ?? 0;
      return read >= c.lastSeq && c.unread ? { ...c, unread: 0, mentions: 0 } : c;
    });
    channels.forEach((c) => this.previews.delete(c.id));
    this.emit('list');
    // Left or removed while it is on screen: ask whether it may still be read.
    const listed = channels.some((c) => c.id === active);
    if (active && wasListed && !listed) void this.recheck(active);
    // Added to it while its "you can't read this" is on screen.
    if (active && listed && this.conversation(active).status === 'gone') void this.open(active);
  }

  /** One request at a time; a change that arrives meanwhile causes exactly one more. */
  loadChannels(): Promise<void> {
    if (this.listLoad) {
      this.listAgain = true;
      return this.listLoad;
    }
    this.listLoad = this.api
      .channels()
      .then((c) => this.setChannels(c))
      .catch(() => {
        if (this.channelList) return;
        this.listError = true;
        this.emit('list');
      })
      .finally(() => {
        this.listLoad = null;
        if (this.listAgain) {
          this.listAgain = false;
          void this.loadChannels();
        }
      });
    return this.listLoad;
  }

  /** Adds or replaces one channel (after creating, joining or changing it). */
  putChannel(c: ChatChannelDto): void {
    const list = this.channelList ?? [];
    this.channelList = list.some((x) => x.id === c.id)
      ? list.map((x) => (x.id === c.id ? c : x))
      : [...list, c];
    this.emit('list');
  }

  private async recheck(id: string): Promise<void> {
    try {
      this.previews.set(id, await this.api.channel(id));
      this.emit('list');
    } catch (e) {
      this.failed(id, e);
    }
  }

  private patchChannel(id: string, patch: (c: ChatChannelDto) => ChatChannelDto): void {
    if (!this.channelList) return;
    let changed = false;
    const next = this.channelList.map((c) => {
      if (c.id !== id) return c;
      const n = patch(c);
      changed ||= n !== c;
      return n;
    });
    if (!changed) return;
    this.channelList = next;
    this.emit('list');
  }

  // ---- conversations ---------------------------------------------------------------------------

  conversation(id: string): Conversation {
    return this.conversations.get(id) ?? EMPTY;
  }

  private set(id: string, patch: Partial<Conversation>): void {
    this.conversations.set(id, { ...this.conversation(id), ...patch });
    this.emit(id);
  }

  /** The conversation on screen (null = none): it is never dropped from memory and stays read. */
  setActive(id: string | null): void {
    const before = this.activeId;
    this.activeId = id;
    if (before && before !== id) this.trim(before);
    if (!id) return;
    const i = this.order.indexOf(id);
    if (i >= 0) this.order.splice(i, 1);
    this.order.push(id);
    while (this.order.length > KEEP) {
      const old = this.order.shift()!;
      if (!this.conversation(old).pending.length) this.conversations.delete(old);
    }
  }

  private trim(id: string): void {
    const c = this.conversations.get(id);
    if (!c || c.items.length <= KEEP_ITEMS) return;
    this.conversations.set(id, { ...c, items: c.items.slice(-KEEP_ITEMS), hasOlder: true });
  }

  /** Shows what is in memory at once and brings it up to date; loads the newest page the first time. */
  open(id: string): Promise<void> {
    return this.once(`open:${id}`, async () => {
      if (this.conversation(id).status === 'ready') {
        await this.catchUp(id);
        return;
      }
      this.set(id, { status: 'loading' });
      await this.loadNewest(id);
    });
  }

  private async loadNewest(id: string): Promise<void> {
    try {
      // The position is read before the page: what happens in between is replayed, never lost.
      const dto = await this.api.channel(id);
      const { lastChange } = dto;
      if (!this.channelList?.some((c) => c.id === id)) {
        this.previews.set(id, dto);
        this.emit('list');
      }
      const page = await this.api.page(id);
      const current = this.conversation(id);
      // Pushes received while loading are newer than the page and stay.
      const newer = current.items.filter((m) => m.changeNo > lastChange);
      this.set(id, {
        status: 'ready',
        items: mergeMessages(page.items, newer),
        hasOlder: page.hasMore,
        lastChange,
        pending: this.withoutSent(current.pending, page.items),
      });
    } catch (e) {
      this.failed(id, e);
    }
  }

  private failed(id: string, e: unknown): void {
    if (e instanceof ChatError && (e.status === 404 || e.status === 403)) {
      this.previews.delete(id);
      this.set(id, { status: 'gone', items: [], pending: [] });
      return;
    }
    if (this.conversation(id).status !== 'ready') this.set(id, { status: 'error' });
  }

  /** Everything that changed since this tab last heard about the conversation. */
  private async catchUp(id: string): Promise<void> {
    try {
      const since = this.conversation(id).lastChange;
      const r = await this.api.changes(id, since);
      if (r.reset) {
        this.set(id, { items: [], lastChange: 0 });
        await this.loadNewest(id);
        return;
      }
      if (r.items.length) this.apply(id, r.items);
      const c = this.conversation(id);
      if (r.lastChange > c.lastChange) this.set(id, { lastChange: r.lastChange });
    } catch (e) {
      this.failed(id, e);
    }
  }

  async loadOlder(id: string): Promise<void> {
    const c = this.conversation(id);
    if (c.status !== 'ready' || !c.hasOlder || c.loadingOlder) return;
    this.set(id, { loadingOlder: true });
    try {
      const page = await this.api.page(id, { before: c.items[0]?.seq });
      this.set(id, {
        items: mergeMessages(this.conversation(id).items, page.items),
        hasOlder: page.hasMore,
        loadingOlder: false,
      });
    } catch {
      this.set(id, { loadingOlder: false });
    }
  }

  private once(key: string, fn: () => Promise<void>): Promise<void> {
    const running = this.loads.get(key);
    if (running) return running;
    const p = fn().finally(() => this.loads.delete(key));
    this.loads.set(key, p);
    return p;
  }

  private withoutSent(
    pending: readonly PendingMessage[],
    items: readonly ChatMessageDto[],
  ): readonly PendingMessage[] {
    if (!pending.length) return pending;
    const sent = new Set(items.map((m) => m.clientId));
    return pending.some((p) => sent.has(p.clientId))
      ? pending.filter((p) => !sent.has(p.clientId))
      : pending;
  }

  /** Puts messages (new, edited, deleted, replies) into the conversation. */
  private apply(id: string, messages: readonly ChatMessageDto[]): void {
    const c = this.conversation(id);
    // Messages older than the loaded part would leave a hole; they come with their page.
    const first = c.hasOlder ? (c.items[0]?.seq ?? 0) : 0;
    let items = mergeMessages(
      c.items,
      messages.filter((m) => !m.parentId && m.seq >= first),
    );
    for (const m of messages) {
      if (!m.parentId || m.deletedAt || this.seenReplies.has(m.id)) continue;
      if (m.version !== 1) continue;
      this.seenReplies.add(m.id);
      const i = items.findIndex((x) => x.id === m.parentId);
      if (i < 0) continue;
      const root = items[i]!;
      if (root.lastReplyAt && root.lastReplyAt >= m.createdAt) continue; // already counted by the server
      const copy = [...items];
      copy[i] = { ...root, replyCount: root.replyCount + 1, lastReplyAt: m.createdAt };
      items = copy;
    }
    const pending = this.withoutSent(c.pending, messages);
    if (items !== c.items || pending !== c.pending) this.set(id, { items, pending });
  }

  // ---- pushes ----------------------------------------------------------------------------------

  get live(): boolean {
    return this.connected;
  }

  /** The socket opened or closed. After an interruption the list and the open conversation catch up. */
  setLive(connected: boolean): void {
    if (this.connected === connected) return;
    this.connected = connected;
    this.emit('live');
    if (connected) this.resume();
  }

  /** Back online: brings the list and the open conversation up to date and sends what is still waiting. */
  resume(): void {
    void this.loadChannels();
    if (this.activeId) {
      void this.open(this.activeId);
      this.retryAll(this.activeId);
    }
  }

  onMessage(m: ChatMessageDto, isNew: boolean): void {
    const c = this.conversations.get(m.channelId);
    if (c && (c.status === 'ready' || c.status === 'loading')) {
      this.apply(m.channelId, [m]);
      const now = this.conversation(m.channelId);
      // The next change in order; after a hole the number stays, so catching up replays it.
      if (now.status === 'ready') {
        if (m.changeNo === now.lastChange + 1) this.bump(m.channelId, m.changeNo);
        else if (m.changeNo > now.lastChange + 1 && this.activeId === m.channelId)
          void this.open(m.channelId);
      }
    }
    if (!isNew) return;
    const known = this.channel(m.channelId);
    if (!known) {
      void this.loadChannels();
      return;
    }
    const preview = this.previews.get(m.channelId);
    if (preview && m.seq > preview.lastSeq)
      this.previews.set(m.channelId, { ...preview, lastSeq: m.seq, lastReadSeq: m.seq });
    const mine = m.author.userId === this.me.userId;
    this.patchChannel(m.channelId, (ch) => {
      if (m.seq <= ch.lastSeq) return ch;
      const root = m.parentId === null;
      const mentioned = !mine && mentions(m.body, this.me.userId);
      return {
        ...ch,
        lastSeq: m.seq,
        lastChange: Math.max(ch.lastChange, m.changeNo),
        lastMessageAt: m.createdAt,
        unread: mine ? 0 : ch.unread + (root ? 1 : 0),
        mentions: mine ? 0 : ch.mentions + (mentioned ? 1 : 0),
        lastReadSeq: mine ? m.seq : ch.lastReadSeq,
      };
    });
  }

  /** Changes nothing on screen, so it notifies nobody. */
  private bump(id: string, lastChange: number): void {
    this.conversations.set(id, { ...this.conversation(id), lastChange });
  }

  /** Another tab or device of this person read the conversation. */
  onRead(d: { channelId: string; seq: number; unread: number }): void {
    const c = this.channel(d.channelId);
    if (!c || d.seq < c.lastReadSeq) return;
    if (d.seq < c.lastSeq) {
      // More was written after that position; only the server knows how much of it counts.
      if (c.unread !== d.unread) void this.loadChannels();
      return;
    }
    this.patchChannel(d.channelId, (x) =>
      x.lastReadSeq === d.seq && x.unread === d.unread
        ? x
        : { ...x, lastReadSeq: d.seq, unread: d.unread, mentions: d.unread ? x.mentions : 0 },
    );
  }

  // ---- reading ---------------------------------------------------------------------------------

  /** Clears the badge now; the server hears about it at most once a second. */
  markRead(id: string): void {
    const ch = this.channel(id);
    if (!ch || (ch.unread === 0 && ch.mentions === 0 && ch.lastReadSeq >= ch.lastSeq)) return;
    if ((this.readTo.get(id) ?? 0) >= ch.lastSeq) return;
    this.readTo.set(id, ch.lastSeq);
    this.patchChannel(id, (c) => ({ ...c, unread: 0, mentions: 0, lastReadSeq: c.lastSeq }));
    if (this.readTimers.has(id)) return;
    this.readTimers.set(
      id,
      setTimeout(() => {
        this.readTimers.delete(id);
        const seq = this.readTo.get(id)!;
        this.api.read(id, seq).catch(() => {
          // Not recorded: forget it, so the next look at the conversation tries again.
          if (this.readTo.get(id) === seq) this.readTo.delete(id);
        });
      }, READ_EVERY_MS),
    );
  }

  // ---- writing ---------------------------------------------------------------------------------

  /** The message is on screen before the request starts. */
  send(id: string, body: RichDoc): void {
    const p: PendingMessage = {
      clientId: this.newId(),
      body,
      createdAt: new Date().toISOString(),
      failed: false,
    };
    this.set(id, { pending: [...this.conversation(id).pending, p] });
    void this.deliver(id, p);
  }

  retry(id: string, clientId: string): void {
    const p = this.conversation(id).pending.find((x) => x.clientId === clientId);
    if (!p?.failed) return;
    this.mark(id, clientId, false);
    void this.deliver(id, p);
  }

  private retryAll(id: string): void {
    for (const p of this.conversation(id).pending) this.retry(id, p.clientId);
  }

  discard(id: string, clientId: string): void {
    this.set(id, { pending: this.conversation(id).pending.filter((p) => p.clientId !== clientId) });
  }

  private mark(id: string, clientId: string, failed: boolean): void {
    this.set(id, {
      pending: this.conversation(id).pending.map((p) =>
        p.clientId === clientId ? { ...p, failed } : p,
      ),
    });
  }

  /** One at a time per conversation, so messages keep the order they were typed in. */
  private readonly queues = new Map<string, Promise<void>>();
  private deliver(id: string, p: PendingMessage): Promise<void> {
    const next = (this.queues.get(id) ?? Promise.resolve()).then(async () => {
      try {
        // The same clientId again returns the stored message, so a retry never sends twice.
        const m = await this.api.send(id, p.body, p.clientId);
        this.onMessage(m, true);
        if (this.conversation(id).pending.some((x) => x.clientId === p.clientId))
          this.discard(id, p.clientId);
      } catch {
        this.mark(id, p.clientId, true);
      }
    });
    this.queues.set(id, next);
    return next;
  }

  async edit(m: ChatMessageDto, body: RichDoc): Promise<void> {
    this.onMessage(await this.api.edit(m.id, body, m.version), false);
  }

  async remove(m: ChatMessageDto): Promise<void> {
    await this.api.remove(m.id);
    // The push brings the final row; without a socket the catch-up does.
    if (!this.connected) await this.open(m.channelId);
  }

  // ---- drafts ----------------------------------------------------------------------------------

  draft(id: string): RichDoc | undefined {
    return this.drafts.get(id);
  }
  setDraft(id: string, doc: RichDoc | null): void {
    if (doc) this.drafts.set(id, doc);
    else this.drafts.delete(id);
  }

  /** Unread for the navigation: mentions and direct messages are counted, the rest is only a dot. */
  get unreadTotal(): { count: number; any: boolean } {
    let count = 0;
    let any = false;
    for (const c of this.channelList ?? []) {
      count += c.kind === 'dm' || c.kind === 'group' ? c.unread : c.mentions;
      any ||= c.unread > 0;
    }
    return { count, any };
  }

  dispose(): void {
    this.readTimers.forEach((t) => clearTimeout(t));
    this.readTimers.clear();
    this.listeners.clear();
  }
}

function mentions(body: unknown, userId: string): boolean {
  if (!body || typeof body !== 'object') return false;
  const n = body as { type?: string; attrs?: { id?: unknown }; content?: unknown[] };
  if (n.type === 'mention') return n.attrs?.id === userId;
  return (n.content ?? []).some((c) => mentions(c, userId));
}
