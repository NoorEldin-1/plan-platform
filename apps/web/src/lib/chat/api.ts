import type {
  ChatChangesDto,
  ChatChannelDto,
  ChatFileDto,
  ChatMemberDto,
  ChatMessageDto,
  ChatMessagePageDto,
  ChatPersonDto,
  ChatSearchDto,
  ChatSummaryDto,
  ChatTaskCardDto,
  RichDoc,
} from '@plan/validation';

export class ChatError extends Error {
  constructor(
    /** 0 = the request never got an answer (offline, timeout). */
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export interface NewChatTask {
  projectId: string;
  title: string;
  status: 'todo';
  description?: string;
  assigneeMembershipIds?: string[];
  dueDate?: string;
}

export interface ChatApi {
  channels(): Promise<ChatChannelDto[]>;
  channel(id: string): Promise<ChatChannelDto>;
  browse(q: string): Promise<ChatChannelDto[]>;
  people(q: string, channelId?: string): Promise<ChatPersonDto[]>;
  members(id: string): Promise<ChatMemberDto[]>;
  page(
    id: string,
    q?: { before?: number; after?: number; around?: number },
  ): Promise<ChatMessagePageDto>;
  changes(id: string, since: number): Promise<ChatChangesDto>;
  message(messageId: string): Promise<ChatMessageDto>;
  replies(messageId: string, after: number): Promise<ChatMessagePageDto>;
  send(
    id: string,
    body: RichDoc,
    clientId: string,
    extra?: { parentId?: string; fileIds?: string[] },
  ): Promise<ChatMessageDto>;
  edit(messageId: string, body: RichDoc, expectedVersion: number): Promise<ChatMessageDto>;
  remove(messageId: string): Promise<void>;
  react(messageId: string, emoji: string, on: boolean): Promise<ChatMessageDto>;
  pin(messageId: string, pinned: boolean): Promise<ChatMessageDto>;
  pins(id: string): Promise<ChatMessageDto[]>;
  files(id: string, before?: number): Promise<{ items: ChatFileDto[]; hasMore: boolean }>;
  search(q: { q: string; channelId?: string; before?: string }): Promise<ChatSearchDto>;
  summary(id: string, after: number | undefined, locale: 'en' | 'ar'): Promise<ChatSummaryDto>;
  mute(id: string, muted: boolean): Promise<ChatChannelDto>;
  projectUpdates(id: string, on: boolean): Promise<ChatChannelDto>;
  taskCards(ids: readonly string[]): Promise<ChatTaskCardDto[]>;
  createTask(
    messageId: string,
    task: NewChatTask,
  ): Promise<{ task: ChatTaskCardDto; message: ChatMessageDto }>;
  presence(): Promise<{ userIds: string[] }>;
  read(id: string, seq: number): Promise<{ unread: number }>;
  create(input: {
    name: string;
    topic?: string;
    visibility: 'public' | 'private';
    userIds: string[];
  }): Promise<ChatChannelDto>;
  update(
    id: string,
    input: {
      name?: string;
      topic?: string | null;
      archived?: boolean;
      expectedVersion: number;
    },
  ): Promise<ChatChannelDto>;
  open(userIds: string[]): Promise<ChatChannelDto>;
  join(id: string): Promise<ChatChannelDto>;
  leave(id: string): Promise<void>;
  addMembers(id: string, userIds: string[]): Promise<unknown>;
  removeMember(id: string, userId: string): Promise<void>;
}

const query = (q: Record<string, string | number | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

const TIMEOUT_MS = 12_000;
/** A model may write the summary; the site itself gives up a little earlier. */
const SUMMARY_TIMEOUT_MS = 50_000;

/** The chat API from the browser, through `/rt/chat` (same origin, session cookie). */
export function createChatApi(organizationId: string, fetcher: typeof fetch = fetch): ChatApi {
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    timeout = TIMEOUT_MS,
  ): Promise<T> {
    let res: Response;
    let text: string;
    try {
      res = await fetcher(`/rt/chat/${path}`, {
        method,
        headers: {
          'x-org-id': organizationId,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeout),
      });
      text = await res.text();
    } catch {
      throw new ChatError(0, 'OFFLINE');
    }
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (res.ok) return parsed as T;
    const code = (parsed as { error?: { code?: string } } | undefined)?.error?.code;
    throw new ChatError(res.status, code ?? 'UNKNOWN');
  }
  return {
    channels: () => call('GET', 'channels'),
    channel: (id) => call('GET', `channels/${id}`),
    browse: (q) => call('GET', `channels/browse${query({ q })}`),
    people: (q, channelId) => call('GET', `people${query({ q, channelId })}`),
    members: (id) => call('GET', `channels/${id}/members`),
    page: (id, q = {}) =>
      call(
        'GET',
        `channels/${id}/messages${query({ before: q.before, after: q.after, around: q.around })}`,
      ),
    changes: (id, since) => call('GET', `channels/${id}/changes${query({ since })}`),
    message: (id) => call('GET', `messages/${id}`),
    replies: (id, after) => call('GET', `messages/${id}/replies${query({ after, limit: 200 })}`),
    send: (id, body, clientId, extra = {}) =>
      call('POST', `channels/${id}/messages`, { body, clientId, ...extra }),
    react: (id, emoji, on) => call('POST', `messages/${id}/reactions`, { emoji, on }),
    pin: (id, pinned) => call('POST', `messages/${id}/pin`, { pinned }),
    pins: (id) => call('GET', `channels/${id}/pins`),
    files: (id, before) => call('GET', `channels/${id}/files${query({ before })}`),
    search: (q) =>
      call('GET', `search${query({ q: q.q, channelId: q.channelId, before: q.before })}`),
    summary: (id, after, locale) =>
      call('POST', `channels/${id}/summary`, { after, locale }, SUMMARY_TIMEOUT_MS),
    mute: (id, muted) => call('POST', `channels/${id}/mute`, { muted }),
    projectUpdates: (id, on) => call('POST', `channels/${id}/project-updates`, { on }),
    taskCards: (ids) => call('GET', `tasks${query({ ids: ids.join(',') })}`),
    createTask: (id, task) => call('POST', `messages/${id}/tasks`, task),
    presence: () => call('GET', 'presence'),
    edit: (id, body, expectedVersion) => call('PATCH', `messages/${id}`, { body, expectedVersion }),
    remove: (id) => call('DELETE', `messages/${id}`),
    read: (id, seq) => call('POST', `channels/${id}/read`, { seq }),
    create: (input) => call('POST', 'channels', input),
    update: (id, input) => call('PATCH', `channels/${id}`, input),
    open: (userIds) => call('POST', 'conversations', { userIds }),
    join: (id) => call('POST', `channels/${id}/join`, {}),
    leave: (id) => call('POST', `channels/${id}/leave`, {}),
    addMembers: (id, userIds) => call('POST', `channels/${id}/members`, { userIds }),
    removeMember: (id, userId) => call('DELETE', `channels/${id}/members/${userId}`),
  };
}
