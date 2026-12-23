import type {
  ChatAttachmentDto,
  ChatChannelDto,
  ChatMessageDto,
  ChatMessagePageDto,
  ChatPersonDto,
  ChatSummaryDto,
  ChatTaskCardDto,
  RichDoc,
} from '@plan/validation';
import { ChatError, type ChatApi, type NewChatTask } from './api';

/** How often a task that is on screen is looked at again. */
const CARD_REFRESH_MS = 30_000;
const CARDS_PER_CALL = 50;

/** A message typed here that the server has not confirmed yet. */
export interface PendingMessage {
  clientId: string;
  /** The message it answers, in a thread. */
  parentId: string | null;
  body: RichDoc;
  files: readonly ChatAttachmentDto[];
  createdAt: string;
  failed: boolean;
  /** Why the server refused it; null when it only did not arrive. */
  refusal: ChatError | null;
}

/** The answers to one message, oldest first and complete. */
export interface Thread {
  status: 'idle' | 'loading' | 'ready' | 'error' | 'gone';
  root: ChatMessageDto | null;
  items: readonly ChatMessageDto[];
}

/** A file chosen for a message that is not sent yet. */
export interface DraftFile {
  key: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  pct: number;
  /** Set once it is stored; only then the message can carry it. */
  id: string | null;
  /** A key under `files.errors`. */
  error: string | null;
  /** A small picture of it, from this device. */
  preview: string | null;
}
/** Bigger pictures would cost too much memory for a thumbnail. */
const PREVIEW_BYTES = 20 * 1024 * 1024;
export type Uploader = (
  file: File,
  onProgress: (pct: number) => void,
) => Promise<{ ok: true; file: { id: string } } | { ok: false; error: string }>;

export interface TypingPush {
  type: string;
  id: string;
  thread: string | null;
  user: ChatPersonDto;
}

export interface Conversation {
  status: 'idle' | 'loading' | 'ready' | 'error' | 'gone';
  /** Top-level messages, oldest first, without holes. */
  items: readonly ChatMessageDto[];
  pending: readonly PendingMessage[];
  hasOlder: boolean;
  loadingOlder: boolean;
  /** Newer messages exist after the last one here (an old message was opened). */
  hasNewer: boolean;
  loadingNewer: boolean;
  /** Highest change this tab has applied without a hole before it. */
  lastChange: number;
}

const EMPTY: Conversation = {
  status: 'idle',
  items: [],
  pending: [],
  hasOlder: false,
  loadingOlder: false,
  hasNewer: false,
  loadingNewer: false,
  lastChange: 0,
};
const NO_THREAD: Thread = { status: 'idle', root: null, items: [] };
const NO_FILES: readonly DraftFile[] = [];
const NOBODY: readonly ChatPersonDto[] = [];

/** Conversations kept in memory; the least recently opened ones are dropped. */
const KEEP = 12;
/** Messages kept per conversation after leaving it, so memory stays flat over a working day. */
const KEEP_ITEMS = 100;
const READ_EVERY_MS = 1000;
/** "Is writing" is said again this often and forgotten after a while without a word. */
const TYPING_EVERY_MS = 3000;
const TYPING_HOLD_MS = 6000;
/** Longer threads than this many requests of 200 answers are cut. */
const THREAD_PAGES = 20;

type Listener = () => void;

const scanned = (m: ChatMessageDto): number =>
  m.attachments.reduce((n, a) => n + (a.status === 'scanning' ? 0 : 1), 0);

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
    // The same version again: only news about its answers or the scan of its files count.
    if (
      same &&
      same.changeNo === m.changeNo &&
      (scanned(m) < scanned(same) ||
        (scanned(m) === scanned(same) && same.replyCount === m.replyCount))
    )
      continue;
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
  private readonly draftFiles = new Map<string, readonly DraftFile[]>();
  /** What to upload again when the connection was lost, by the key of the draft file. */
  private readonly uploads = new Map<string, { file: File; upload: Uploader }>();
  /** Files the malware scan stopped; the word can come before the upload has answered. */
  private readonly stopped = new Set<string>();
  private readonly threads = new Map<string, Thread>();
  /** Newest message that was not put into a conversation because an older part of it is loaded. */
  private readonly skipped = new Map<string, number>();
  /** Where a link to a message leads, as the server said. */
  private readonly focuses = new Map<string, { id: string; parentId: string | null }>();
  private readonly typists = new Map<string, readonly ChatPersonDto[]>();
  private readonly typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly toldTyping = new Map<string, number>();
  private readonly marks = new Map<string, Promise<void>>();
  /** The last search, still there after looking at one of its results. */
  lookedFor = { q: '', everywhere: false };
  /** Where the new messages of a conversation started when it was opened: what a summary covers. */
  readonly newFrom = new Map<string, number>();
  /** Summaries of this visit, so opening one again asks nothing. */
  private readonly summaries = new Map<string, ChatSummaryDto>();
  private onlineIds: ReadonlySet<string> = new Set();
  private say: ((event: string, data: unknown) => void) | undefined;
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

  /** Keys: `list`, `live`, `online`, a conversation id, `thread:<id>`, `task:<id>`, `files:<draft>` or `typing:<draft>`. */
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
    page?: { id: string; page: ChatMessagePageDto; lastChange: number; seq?: number } | undefined;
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
      const { id, page, lastChange, seq } = initial.page;
      if (seq && page.focus) this.focuses.set(`${id}:${seq}`, page.focus);
      this.conversations.set(id, {
        ...EMPTY,
        status: 'ready',
        items: page.items,
        hasOlder: page.hasMore,
        hasNewer: page.hasNewer ?? false,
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
      if (this.conversation(old).pending.length) continue;
      this.conversations.delete(old);
      this.dropThreads(old);
    }
  }

  private trim(id: string): void {
    const c = this.conversations.get(id);
    if (!c) return;
    if (c.hasNewer) {
      // Coming back starts at the newest message, not at the old one a link once led to.
      this.conversations.set(id, { ...EMPTY, pending: c.pending });
      this.dropThreads(id);
    } else if (c.items.length > KEEP_ITEMS)
      this.conversations.set(id, { ...c, items: c.items.slice(-KEEP_ITEMS), hasOlder: true });
  }

  private dropThreads(channelId: string): void {
    for (const [root, t] of this.threads)
      if (!t.root || t.root.channelId === channelId) this.threads.delete(root);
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
      this.place(id, await this.api.page(id), lastChange);
      // Something new was left out while an older part was on screen, and the page was read before it.
      if ((this.skipped.get(id) ?? 0) > (this.conversation(id).items.at(-1)?.seq ?? 0))
        await this.catchUp(id);
    } catch (e) {
      this.failed(id, e);
    }
  }

  /** Replaces what is loaded by one page. */
  private place(id: string, page: ChatMessagePageDto, lastChange: number): void {
    const current = this.conversation(id);
    const first = page.hasMore ? (page.items[0]?.seq ?? 0) : 0;
    const last = page.hasNewer ? (page.items.at(-1)?.seq ?? 0) : Infinity;
    // Pushes received while loading are newer than the page and stay, unless they would leave a hole.
    const newer = current.items.filter(
      (m) => m.changeNo > lastChange && m.seq >= first && m.seq <= last,
    );
    this.set(id, {
      status: 'ready',
      items: mergeMessages(page.items, newer),
      hasOlder: page.hasMore,
      hasNewer: page.hasNewer ?? false,
      loadingOlder: false,
      loadingNewer: false,
      lastChange,
      pending: this.withoutSent(current.pending, page.items),
    });
  }

  /** Back to the newest messages after looking at old ones. */
  toNewest(id: string): Promise<void> {
    if (!this.conversation(id).hasNewer) return Promise.resolve();
    return this.once(`newest:${id}`, () => this.loadNewest(id));
  }

  /** Loads the part of the conversation around one message, unless it is there. Null: there is no such message. */
  async jump(id: string, seq: number): Promise<{ id: string; parentId: string | null } | null> {
    const known = this.conversation(id).items.find((m) => m.seq === seq);
    if (known) return known;
    const told = this.focuses.get(`${id}:${seq}`);
    if (told && this.conversation(id).items.some((m) => m.id === (told.parentId ?? told.id)))
      return told;
    if (this.conversation(id).status !== 'ready') await this.open(id);
    if (this.conversation(id).status !== 'ready') return null;
    const { lastChange } = this.conversation(id);
    const page = await this.api.page(id, { around: seq });
    if (!page.focus) return null;
    this.focuses.set(`${id}:${seq}`, page.focus);
    this.place(id, page, lastChange);
    // What was pushed while the page was on its way is replayed.
    await this.open(id);
    return page.focus;
  }

  async summary(
    id: string,
    after: number | undefined,
    locale: 'en' | 'ar',
  ): Promise<ChatSummaryDto> {
    const key = [id, after, this.channel(id)?.lastChange, locale].join(':');
    const known = this.summaries.get(key);
    if (known) return known;
    const made = await this.api.summary(id, after, locale);
    this.summaries.set(key, made);
    return made;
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
        for (const [root, t] of this.threads)
          if (t.root?.channelId === id) void this.openThread(id, root, true);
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

  async loadNewer(id: string): Promise<void> {
    const c = this.conversation(id);
    if (c.status !== 'ready' || !c.hasNewer || c.loadingNewer) return;
    this.set(id, { loadingNewer: true });
    try {
      const page = await this.api.page(id, { after: c.items.at(-1)?.seq ?? 0 });
      const now = this.conversation(id);
      // Jumped somewhere else meanwhile: this page does not belong here any more.
      if (!now.loadingNewer) return;
      const items = mergeMessages(now.items, page.items);
      const behind = (this.skipped.get(id) ?? 0) > (items.at(-1)?.seq ?? 0);
      this.set(id, {
        items,
        hasNewer: page.items.length > 0 && (page.hasMore || behind),
        loadingNewer: false,
      });
    } catch {
      this.set(id, { loadingNewer: false });
    }
  }

  // ---- threads ---------------------------------------------------------------------------------

  thread(root: string): Thread {
    return this.threads.get(root) ?? NO_THREAD;
  }

  private setThread(root: string, patch: Partial<Thread>): void {
    this.threads.set(root, { ...this.thread(root), ...patch });
    this.emit(`thread:${root}`);
  }

  /** The answers stay up to date through the same pushes and the same catching up as their conversation. */
  openThread(channelId: string, root: string, again = false): Promise<void> {
    if (!again && this.thread(root).status === 'ready') return Promise.resolve();
    return this.once(`thread:${root}`, async () => {
      if (this.thread(root).status !== 'ready') this.setThread(root, { status: 'loading' });
      try {
        // First the conversation: from its position on every change also reaches this thread.
        if (this.conversation(channelId).status !== 'ready') await this.open(channelId);
        const first = await this.api.message(root);
        if (first.channelId !== channelId || first.parentId) {
          this.setThread(root, { status: 'gone' });
          return;
        }
        let items: readonly ChatMessageDto[] = [];
        for (let i = 0; i < THREAD_PAGES; i++) {
          const page = await this.api.replies(root, items.at(-1)?.seq ?? 0);
          items = [...items, ...page.items];
          if (!page.hasMore) break;
        }
        const now = this.thread(root);
        this.setThread(root, {
          status: 'ready',
          root: now.root && now.root.changeNo > first.changeNo ? now.root : first,
          items: mergeMessages(items, now.items),
        });
        this.set(channelId, {
          pending: this.withoutSent(this.conversation(channelId).pending, items),
        });
      } catch (e) {
        const gone = e instanceof ChatError && (e.status === 404 || e.status === 403);
        if (this.thread(root).status !== 'ready')
          this.setThread(root, { status: gone ? 'gone' : 'error' });
      }
    });
  }

  private applyToThreads(messages: readonly ChatMessageDto[]): void {
    for (const m of messages) {
      const root = m.parentId ?? m.id;
      const t = this.threads.get(root);
      if (!t || (t.status !== 'ready' && t.status !== 'loading')) continue;
      if (m.parentId) {
        const items = mergeMessages(t.items, [m]);
        if (items !== t.items) this.setThread(root, { items });
      } else if (!t.root || m.changeNo >= t.root.changeNo) this.setThread(root, { root: m });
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
    const last = c.hasNewer ? (c.items.at(-1)?.seq ?? 0) : Infinity;
    let items = mergeMessages(
      c.items,
      messages.filter((m) => {
        if (m.parentId || m.seq < first) return false;
        if (m.seq <= last) return true;
        this.skipped.set(id, Math.max(this.skipped.get(id) ?? 0, m.seq));
        return false;
      }),
    );
    const recount = new Set<string>();
    for (const m of messages) {
      if (!m.parentId) continue;
      if (m.deletedAt) {
        // Whether the count already left it out only the server knows.
        if (items.some((x) => x.id === m.parentId)) recount.add(m.parentId);
        continue;
      }
      if (this.seenReplies.has(m.id)) continue;
      if (m.version !== 1) continue;
      this.seenReplies.add(m.id);
      const i = items.findIndex((x) => x.id === m.parentId);
      if (i < 0) continue;
      const root = items[i]!;
      if (root.lastReplyAt && root.lastReplyAt >= m.createdAt) continue; // already counted by the server
      const copy = [...items];
      copy[i] = {
        ...root,
        replyCount: root.replyCount + 1,
        lastReplyAt: m.createdAt,
        replyUsers:
          root.replyUsers.length > 2 || root.replyUsers.some((u) => u.userId === m.author.userId)
            ? root.replyUsers
            : [...root.replyUsers, m.author],
      };
      items = copy;
    }
    const pending = this.withoutSent(c.pending, messages);
    if (items !== c.items || pending !== c.pending) this.set(id, { items, pending });
    this.applyToThreads(messages);
    recount.forEach((root) => void this.refresh(id, root));
  }

  /** Reads one message again: its files were scanned, an answer disappeared, or a change was refused. */
  async refresh(channelId: string, messageId: string): Promise<void> {
    try {
      const m = await this.api.message(messageId);
      const set = (items: readonly ChatMessageDto[]) =>
        items.map((x) => (x.id === m.id && x.changeNo <= m.changeNo ? m : x));
      this.set(channelId, { items: set(this.conversation(channelId).items) });
      const root = m.parentId ?? m.id;
      const t = this.threads.get(root);
      if (t) this.setThread(root, m.parentId ? { items: set(t.items) } : { root: m });
    } catch {
      // The next push or catching up brings it.
    }
  }

  /** Changes one message wherever it is on screen. */
  private patchMessage(
    m: { id: string; channelId: string; parentId: string | null },
    patch: (m: ChatMessageDto) => ChatMessageDto,
  ): void {
    const change = (items: readonly ChatMessageDto[]) =>
      items.some((x) => x.id === m.id) ? items.map((x) => (x.id === m.id ? patch(x) : x)) : items;
    if (m.parentId) {
      const t = this.threads.get(m.parentId);
      if (t) this.setThread(m.parentId, { items: change(t.items) });
      return;
    }
    const c = this.conversations.get(m.channelId);
    if (c) this.set(m.channelId, { items: change(c.items) });
    const t = this.threads.get(m.id);
    if (t?.root) this.setThread(m.id, { root: patch(t.root) });
  }

  // ---- pushes ----------------------------------------------------------------------------------

  get live(): boolean {
    return this.connected;
  }

  /** The socket opened or closed. After an interruption the list and the open conversation catch up. */
  setLive(connected: boolean, emit?: (event: string, data: unknown) => void): void {
    this.say = connected ? emit : undefined;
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

  onMessage(told: ChatMessageDto, isNew: boolean): void {
    // While presses on a reaction are on their way, an answer to an earlier one would show the wrong state.
    const m = this.marks.has(told.id) ? this.withMyReactions(told) : told;
    if (m.update?.type === 'task_completed') this.askTask(m.update.taskId);
    if (isNew && !m.update) this.stopTyping(m.channelId, m.parentId, m.author.userId);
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
      // What happens in the project is never unread, and doing it is not reading the conversation.
      if (m.update)
        return { ...ch, lastSeq: m.seq, lastChange: Math.max(ch.lastChange, m.changeNo) };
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

  /** The malware scan of a file ended. */
  onFile(d: { channelId: string; fileId: string; status: 'ready' | 'blocked' }): void {
    const has = (m: ChatMessageDto) =>
      m.attachments.some((a) => a.id === d.fileId && a.status === 'scanning');
    const done = (m: ChatMessageDto): ChatMessageDto => ({
      ...m,
      attachments: m.attachments.map((a) => (a.id === d.fileId ? { ...a, status: d.status } : a)),
    });
    if (d.status === 'blocked') {
      this.stopped.add(d.fileId);
      for (const [draft, files] of this.draftFiles)
        for (const f of files)
          if (f.id === d.fileId) this.patchFile(draft, f.key, { id: null, error: 'quarantined' });
    }
    this.conversations
      .get(d.channelId)
      ?.items.filter(has)
      .forEach((m) => this.patchMessage(m, done));
    for (const t of this.threads.values())
      if (t.root?.channelId === d.channelId)
        t.items.filter(has).forEach((m) => this.patchMessage(m, done));
  }

  // ---- typing and presence -----------------------------------------------------------------------

  typing(draft: string): readonly ChatPersonDto[] {
    return this.typists.get(draft) ?? NOBODY;
  }

  onTyping(d: TypingPush): void {
    if (d.type !== 'chat_channel' || d.user.userId === this.me.userId) return;
    // Only somebody with a live connection can say this.
    if (!this.onlineIds.has(d.user.userId)) {
      this.onlineIds = new Set(this.onlineIds).add(d.user.userId);
      this.emit('online');
    }
    const key = draftKey(d.id, d.thread);
    const now = this.typing(key);
    if (!now.some((p) => p.userId === d.user.userId)) {
      this.typists.set(key, [...now, d.user]);
      this.emit(`typing:${key}`);
    }
    const timer = `${key}|${d.user.userId}`;
    clearTimeout(this.typingTimers.get(timer));
    this.typingTimers.set(
      timer,
      setTimeout(() => this.stopTyping(d.id, d.thread, d.user.userId), TYPING_HOLD_MS),
    );
  }

  private stopTyping(channelId: string, thread: string | null, userId: string): void {
    const key = draftKey(channelId, thread);
    const timer = `${key}|${userId}`;
    clearTimeout(this.typingTimers.get(timer));
    this.typingTimers.delete(timer);
    const now = this.typists.get(key);
    if (!now?.some((p) => p.userId === userId)) return;
    this.typists.set(
      key,
      now.filter((p) => p.userId !== userId),
    );
    this.emit(`typing:${key}`);
  }

  /** Called for every key; the others hear of it once in a while. */
  tellTyping(channelId: string, thread: string | null): void {
    const key = draftKey(channelId, thread);
    const now = Date.now();
    if (!this.say || now - (this.toldTyping.get(key) ?? 0) < TYPING_EVERY_MS) return;
    this.toldTyping.set(key, now);
    this.say('typing', { type: 'chat_channel', id: channelId, ...(thread ? { thread } : {}) });
  }

  get online(): ReadonlySet<string> {
    return this.onlineIds;
  }

  async loadPresence(): Promise<void> {
    try {
      const { userIds } = await this.api.presence();
      const same =
        userIds.length === this.onlineIds.size && userIds.every((u) => this.onlineIds.has(u));
      if (same) return;
      this.onlineIds = new Set(userIds);
      this.emit('online');
    } catch {
      // Only a hint: the old one stays.
    }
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
  send(
    id: string,
    body: RichDoc,
    extra: { parentId?: string | null; files?: readonly ChatAttachmentDto[] } = {},
  ): void {
    const p: PendingMessage = {
      clientId: this.newId(),
      parentId: extra.parentId ?? null,
      body,
      files: extra.files ?? [],
      createdAt: new Date().toISOString(),
      failed: false,
      refusal: null,
    };
    // The next message says "is writing" at once again.
    this.toldTyping.delete(draftKey(id, p.parentId));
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

  private mark(id: string, clientId: string, failed: boolean, e?: unknown): void {
    const refusal = e instanceof ChatError && e.status >= 400 && e.status < 500 ? e : null;
    this.set(id, {
      pending: this.conversation(id).pending.map((p) =>
        p.clientId === clientId ? { ...p, failed, refusal } : p,
      ),
    });
  }

  /** One at a time per conversation, so messages keep the order they were typed in. */
  private readonly queues = new Map<string, Promise<void>>();
  private deliver(id: string, p: PendingMessage): Promise<void> {
    const next = (this.queues.get(id) ?? Promise.resolve()).then(async () => {
      try {
        // The same clientId again returns the stored message, so a retry never sends twice.
        const m = await this.api.send(id, p.body, p.clientId, {
          ...(p.parentId ? { parentId: p.parentId } : {}),
          ...(p.files.length ? { fileIds: p.files.map((f) => f.id) } : {}),
        });
        this.onMessage(m, true);
        if (this.conversation(id).pending.some((x) => x.clientId === p.clientId))
          this.discard(id, p.clientId);
      } catch (e) {
        this.mark(id, p.clientId, true, e);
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

  /** Shows at once; the server's answer (or its refusal) is the final word. Presses on one message stay in order. */
  async react(m: ChatMessageDto, emoji: string): Promise<void> {
    const mine = this.current(m).reactions.some(
      (r) => r.emoji === emoji && r.users.some((u) => u.userId === this.me.userId),
    );
    const on = !mine;
    this.patchMessage(m, (x) => ({ ...x, reactions: toggled(x.reactions, emoji, this.me, on) }));
    const before = this.marks.get(m.id) ?? Promise.resolve();
    const run = before.then(async () => {
      const stored = await this.api.react(m.id, emoji, on);
      if (this.marks.get(m.id) === settled) this.marks.delete(m.id);
      this.onMessage(stored, false);
    });
    const settled: Promise<void> = run.catch(() => undefined);
    this.marks.set(m.id, settled);
    void settled.then(() => {
      if (this.marks.get(m.id) === settled) this.marks.delete(m.id);
    });
    try {
      await run;
    } catch (e) {
      this.patchMessage(m, (x) => ({ ...x, reactions: toggled(x.reactions, emoji, this.me, !on) }));
      void this.refresh(m.channelId, m.id);
      throw e;
    }
  }

  /** A message as the server knows it, with this person's own reactions as they are on screen. */
  private withMyReactions(m: ChatMessageDto): ChatMessageDto {
    const mine = (x: ChatMessageDto) =>
      x.reactions
        .filter((r) => r.users.some((u) => u.userId === this.me.userId))
        .map((r) => r.emoji);
    const shown = mine(this.current(m));
    const stored = mine(m);
    let reactions = m.reactions;
    for (const e of shown)
      if (!stored.includes(e)) reactions = toggled(reactions, e, this.me, true);
    for (const e of stored)
      if (!shown.includes(e)) reactions = toggled(reactions, e, this.me, false);
    return { ...m, reactions };
  }

  private current(m: ChatMessageDto): ChatMessageDto {
    const items = m.parentId ? this.thread(m.parentId).items : this.conversation(m.channelId).items;
    return items.find((x) => x.id === m.id) ?? m;
  }

  async pin(m: ChatMessageDto, pinned: boolean): Promise<void> {
    this.onMessage(await this.api.pin(m.id, pinned), false);
  }

  /** Shows at once and goes back when it was not stored. */
  async mute(id: string, muted: boolean): Promise<void> {
    this.patchChannel(id, (c) => ({ ...c, muted }));
    try {
      await this.api.mute(id, muted);
    } catch (e) {
      this.patchChannel(id, (c) => ({ ...c, muted: !muted }));
      throw e;
    }
  }

  // ---- files of a message that is being written ------------------------------------------------

  files(draft: string): readonly DraftFile[] {
    return this.draftFiles.get(draft) ?? NO_FILES;
  }

  private setFiles(draft: string, files: readonly DraftFile[]): void {
    for (const old of this.files(draft))
      if (!files.some((f) => f.key === old.key)) {
        this.uploads.delete(old.key);
        if (old.preview) URL.revokeObjectURL(old.preview);
      }
    if (files.length) this.draftFiles.set(draft, files);
    else this.draftFiles.delete(draft);
    this.emit(`files:${draft}`);
  }

  /** Uploads go on while the person looks at another conversation. */
  attach(draft: string, chosen: readonly File[], upload: Uploader): void {
    const added = chosen.map((file) => ({
      file,
      draft: {
        key: this.newId(),
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        pct: 0,
        id: null,
        error: null,
        preview:
          file.type.startsWith('image/') && file.size < PREVIEW_BYTES
            ? (URL.createObjectURL?.(file) ?? null)
            : null,
      } satisfies DraftFile,
    }));
    this.setFiles(draft, [...this.files(draft), ...added.map((a) => a.draft)]);
    for (const a of added) {
      this.uploads.set(a.draft.key, { file: a.file, upload });
      this.upload(draft, a.draft.key);
    }
  }

  /** A file whose upload was cut off goes again from this device; nobody has to choose it a second time. */
  attachAgain(draft: string, key: string): void {
    if (!this.files(draft).some((f) => f.key === key && f.error === 'network')) return;
    this.patchFile(draft, key, { error: null, pct: 0 });
    this.upload(draft, key);
  }

  private upload(draft: string, key: string): void {
    const u = this.uploads.get(key);
    if (!u) return;
    const patch = (p: Partial<DraftFile>) => this.patchFile(draft, key, p);
    void u
      .upload(u.file, (pct) => patch({ pct }))
      .then(
        (r) =>
          patch(
            !r.ok
              ? { error: r.error }
              : this.stopped.has(r.file.id)
                ? { error: 'quarantined' }
                : { id: r.file.id, pct: 100 },
          ),
        () => patch({ error: 'network' }),
      );
  }

  private patchFile(draft: string, key: string, p: Partial<DraftFile>): void {
    // Removed meanwhile: nothing to show.
    if (this.files(draft).some((f) => f.key === key))
      this.setFiles(
        draft,
        this.files(draft).map((f) => (f.key === key ? { ...f, ...p } : f)),
      );
  }

  detach(draft: string, key: string): void {
    this.setFiles(
      draft,
      this.files(draft).filter((f) => f.key !== key),
    );
  }

  /** The stored files, which now belong to the message. */
  takeFiles(draft: string): ChatAttachmentDto[] {
    const files = this.files(draft).flatMap((f) =>
      f.id
        ? [
            {
              id: f.id,
              name: f.name,
              mimeType: f.mimeType,
              sizeBytes: f.sizeBytes,
              status: 'scanning' as const,
            },
          ]
        : [],
    );
    this.setFiles(draft, []);
    return files;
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
      const direct = c.kind === 'dm' || c.kind === 'group';
      count += direct && !c.muted ? c.unread : c.mentions;
      any ||= c.unread > 0 && !c.muted;
    }
    return { count, any };
  }

  // ---- tasks -----------------------------------------------------------------------------------

  private readonly cards = new Map<string, ChatTaskCardDto | null>();
  private readonly watched = new Map<string, number>();
  private readonly wanted = new Set<string>();
  private cardTimer: ReturnType<typeof setTimeout> | undefined;
  private cardRefresh: ReturnType<typeof setInterval> | undefined;

  /** A task as this person may see it: null = not theirs to see, undefined = not known yet. */
  taskCard(id: string): ChatTaskCardDto | null | undefined {
    return this.cards.get(id);
  }

  /** Keeps the card of a task on screen up to date. Many cards are one request. */
  watchTask(id: string): () => void {
    this.watched.set(id, (this.watched.get(id) ?? 0) + 1);
    this.askTask(id);
    this.cardRefresh ??= setInterval(() => {
      if (document.visibilityState === 'visible') this.watched.forEach((_, w) => this.askTask(w));
    }, CARD_REFRESH_MS);
    return () => {
      const left = (this.watched.get(id) ?? 1) - 1;
      if (left > 0) this.watched.set(id, left);
      else this.watched.delete(id);
      if (this.watched.size > 0) return;
      clearInterval(this.cardRefresh);
      this.cardRefresh = undefined;
    };
  }

  private askTask(id: string): void {
    if (!this.watched.has(id)) return;
    this.wanted.add(id);
    this.cardTimer ??= setTimeout(() => {
      this.cardTimer = undefined;
      const ids = [...this.wanted];
      this.wanted.clear();
      for (let i = 0; i < ids.length; i += CARDS_PER_CALL)
        void this.loadCards(ids.slice(i, i + CARDS_PER_CALL));
    }, 30);
  }

  private async loadCards(ids: readonly string[]): Promise<void> {
    try {
      const found = new Map((await this.api.taskCards(ids)).map((c) => [c.id, c]));
      ids.forEach((id) => this.putCard(id, found.get(id) ?? null));
    } catch {
      // What is shown stays; the next refresh asks again.
    }
  }

  private putCard(id: string, card: ChatTaskCardDto | null): void {
    const before = this.cards.get(id);
    if (before !== undefined && JSON.stringify(before) === JSON.stringify(card)) return;
    this.cards.set(id, card);
    this.emit(`task:${id}`);
  }

  async makeTask(m: ChatMessageDto, task: NewChatTask): Promise<ChatTaskCardDto> {
    const made = await this.api.createTask(m.id, task);
    this.putCard(made.task.id, made.task);
    this.onMessage(made.message, false);
    return made.task;
  }

  async setProjectUpdates(id: string, on: boolean): Promise<void> {
    this.putChannel(await this.api.projectUpdates(id, on));
  }

  dispose(): void {
    clearTimeout(this.cardTimer);
    clearInterval(this.cardRefresh);
    this.readTimers.forEach((t) => clearTimeout(t));
    this.readTimers.clear();
    this.typingTimers.forEach((t) => clearTimeout(t));
    this.typingTimers.clear();
    this.listeners.clear();
  }
}

/** Where a text that is being written belongs: a conversation, or a thread in it. */
export const draftKey = (channelId: string, thread: string | null): string =>
  thread ? `${channelId}:${thread}` : channelId;

/** The reactions after one person set or took back one of them. */
export function toggled(
  reactions: ChatMessageDto['reactions'],
  emoji: string,
  me: ChatPersonDto,
  on: boolean,
): ChatMessageDto['reactions'] {
  const without = (users: ChatPersonDto[]) => users.filter((u) => u.userId !== me.userId);
  if (on && !reactions.some((r) => r.emoji === emoji))
    return [...reactions, { emoji, users: [me] }];
  return reactions
    .map((r) =>
      r.emoji === emoji ? { ...r, users: [...without(r.users), ...(on ? [me] : [])] } : r,
    )
    .filter((r) => r.users.length > 0);
}

function mentions(body: unknown, userId: string): boolean {
  if (!body || typeof body !== 'object') return false;
  const n = body as { type?: string; attrs?: { id?: unknown }; content?: unknown[] };
  if (n.type === 'mention') return n.attrs?.id === userId;
  return (n.content ?? []).some((c) => mentions(c, userId));
}
