import { z } from 'zod';
import type { RichDoc } from '../comments/rich-text.js';
import { uuid } from '../org/index.js';
import { createTask } from '../tasks/index.js';

// ---------------------------------------------------------------------------
// Built-in chat
// ---------------------------------------------------------------------------

export const CHAT_GROUP_MAX = 9;
/** Files on one message. */
export const CHAT_FILES_MAX = 10;
/** Different emoji on one message. */
export const CHAT_REACTIONS_MAX = 20;
/** Pinned messages in one conversation. */
export const CHAT_PINS_MAX = 100;
/** Tasks made from one message. */
export const CHAT_TASKS_MAX = 10;

const name = z.string().trim().min(1).max(80);
const topic = z.string().trim().max(250);
const userIds = z.array(uuid);
/** Validated structurally here and rebuilt by `sanitizeRichText` in the service. */
const body = z.looseObject({ type: z.literal('doc'), content: z.array(z.unknown()).max(2000) });
const position = z.coerce.number().int().min(0).max(2_147_483_647);

export const createChatChannel = z.object({
  name,
  topic: topic.optional(),
  visibility: z.enum(['public', 'private']).default('public'),
  userIds: userIds.max(200).default([]),
});
export type CreateChatChannelInput = z.infer<typeof createChatChannel>;

export const updateChatChannel = z.object({
  name: name.optional(),
  topic: topic.nullable().optional(),
  archived: z.boolean().optional(),
  expectedVersion: z.number().int().min(1),
});
export type UpdateChatChannelInput = z.infer<typeof updateChatChannel>;

/** The other people of a direct message (one) or a group (two or more). */
export const openChatConversation = z.object({
  userIds: userIds.min(1).max(CHAT_GROUP_MAX - 1),
});
export type OpenChatConversationInput = z.infer<typeof openChatConversation>;

export const addChatMembers = z.object({ userIds: userIds.min(1).max(200) });
export type AddChatMembersInput = z.infer<typeof addChatMembers>;

export const browseChatChannelsQuery = z.object({
  q: z.string().trim().max(80).default(''),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type BrowseChatChannelsQuery = z.infer<typeof browseChatChannelsQuery>;

export const chatPeopleQuery = z.object({
  q: z.string().trim().max(80).default(''),
  /** Only people who can read this channel (the @ picker). */
  channelId: uuid.optional(),
});
export type ChatPeopleQuery = z.infer<typeof chatPeopleQuery>;

export const chatMessagesQuery = z
  .object({
    /** The messages around this seq (opening a link to an old message). */
    around: position.optional(),
    /** Messages older than this seq (scrolling up). */
    before: position.optional(),
    /** Messages newer than this seq (scrolling down from an old message). */
    after: position.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine(
    (q) => [q.around, q.before, q.after].filter((x) => x !== undefined).length <= 1,
    'Use one of around, before and after',
  );
export type ChatMessagesQuery = z.infer<typeof chatMessagesQuery>;

export const chatChangesQuery = z.object({ since: position });
export type ChatChangesQuery = z.infer<typeof chatChangesQuery>;

export const chatRepliesQuery = z.object({
  after: position.default(0),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type ChatRepliesQuery = z.infer<typeof chatRepliesQuery>;

export const sendChatMessage = z.object({
  body,
  /** Made by the sender: sending again with the same value returns the first message. */
  clientId: uuid,
  parentId: uuid.optional(),
  /** Files already uploaded to this conversation (`resourceType` chat_channel); the text may be empty then. */
  fileIds: z.array(uuid).max(CHAT_FILES_MAX).optional(),
});
export type SendChatMessageInput = z.infer<typeof sendChatMessage>;

export const updateChatMessage = z.object({
  body,
  expectedVersion: z.number().int().min(1).optional(),
});
export type UpdateChatMessageInput = z.infer<typeof updateChatMessage>;

export const markChatRead = z.object({ seq: z.number().int().min(0).max(2_147_483_647) });
export type MarkChatReadInput = z.infer<typeof markChatRead>;

/** One emoji (with its skin tone, joined sequence, flag or keycap), never text. */
const EMOJI =
  /^(?:\p{Extended_Pictographic}[\p{Emoji_Modifier}\uFE0F]*(?:\u200D\p{Extended_Pictographic}[\p{Emoji_Modifier}\uFE0F]*)*|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)$/u;

export const reactToChatMessage = z.object({
  emoji: z.string().min(1).max(32).regex(EMOJI, 'Use one emoji'),
  /** false takes the reaction back. */
  on: z.boolean().default(true),
});
export type ReactToChatMessageInput = z.infer<typeof reactToChatMessage>;

export const pinChatMessage = z.object({ pinned: z.boolean() });
export type PinChatMessageInput = z.infer<typeof pinChatMessage>;

export const muteChatChannel = z.object({ muted: z.boolean() });
export type MuteChatChannelInput = z.infer<typeof muteChatChannel>;

/** The normal fields of a new task, plus the project it goes to. */
export const createTaskFromChat = createTask.safeExtend({ projectId: uuid });
export type CreateTaskFromChatInput = z.output<typeof createTaskFromChat>;

export const chatTaskCardsQuery = z.object({
  /** Task ids, separated by commas. */
  ids: z
    .string()
    .max(2000)
    .transform((s) => [...new Set(s.split(',').filter(Boolean))])
    .pipe(z.array(uuid).min(1).max(50)),
});
export type ChatTaskCardsQuery = z.output<typeof chatTaskCardsQuery>;

export const setChatProjectUpdates = z.object({ on: z.boolean() });
export type SetChatProjectUpdatesInput = z.infer<typeof setChatProjectUpdates>;

export const chatSearchQuery = z.object({
  q: z.string().trim().min(1).max(200),
  /** Only this conversation. */
  channelId: uuid.optional(),
  /** Only messages of this person. */
  fromUserId: uuid.optional(),
  /** Older than this moment (the `createdAt` of the last hit). */
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ChatSearchQuery = z.infer<typeof chatSearchQuery>;

export const chatFilesQuery = z.object({
  /** Files of messages older than this seq. */
  before: position.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ChatFilesQuery = z.infer<typeof chatFilesQuery>;

export const summarizeChat = z.object({
  /** What came after this seq (where the reader stopped); without it, the last messages. */
  after: z.number().int().min(0).max(2_147_483_647).optional(),
  locale: z.enum(['en', 'ar']).default('en'),
});
export type SummarizeChatInput = z.output<typeof summarizeChat>;

export type ChatChannelKind = 'org' | 'project' | 'channel' | 'dm' | 'group';

export interface ChatPersonDto {
  userId: string;
  displayName: string;
}

export interface ChatChannelDto {
  id: string;
  kind: ChatChannelKind;
  visibility: 'public' | 'private';
  /** The channel's own name, the project title, or null (general channel, direct message, group). */
  name: string | null;
  topic: string | null;
  projectId: string | null;
  /** The other people of a direct message or group; empty for the rest. */
  people: ChatPersonDto[];
  joined: boolean;
  /** No badge and no thread notifications for the caller; a mention still counts. */
  muted: boolean;
  archived: boolean;
  lastSeq: number;
  lastChange: number;
  lastReadSeq: number;
  /** Top-level messages not read yet. */
  unread: number;
  /** Unread messages that mention the caller. */
  mentions: number;
  lastMessageAt: string | null;
  version: number;
  /** Project channels: what happens in the project is posted here. */
  projectUpdates: boolean;
  capabilities: {
    post: boolean;
    manage: boolean;
    leave: boolean;
    /** Turn the project's updates on and off. */
    projectUpdates: boolean;
  };
}

export interface ChatMemberDto extends ChatPersonDto {
  membershipId: string;
  role: 'admin' | 'member';
}

export interface ChatReactionDto {
  emoji: string;
  /** Who reacted, first one first. */
  users: ChatPersonDto[];
}

export interface ChatAttachmentDto {
  /** Id of the file: metadata and download are the normal `/files/:id` routes. */
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** Only a `ready` file can be opened; `blocked` did not pass the malware scan. */
  status: 'scanning' | 'ready' | 'blocked';
}

export interface ChatFileDto extends ChatAttachmentDto {
  messageId: string;
  seq: number;
  author: ChatPersonDto;
  createdAt: string;
}

/** What happened, when the message was written by the system. Its author is the person who did it. */
export type ChatUpdateDto =
  | { type: 'task_completed'; taskId: string; code: string; title: string }
  | { type: 'project_status'; status: string }
  | { type: 'milestone_achieved'; name: string; nameAr: string | null };

/** A task as it is now, for somebody who may read it. */
export interface ChatTaskCardDto {
  id: string;
  projectId: string;
  code: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string | null;
  overdue: boolean;
  assignees: ChatPersonDto[];
}

/** A message a task was made from. */
export interface ChatTaskSourceDto {
  messageId: string;
  channelId: string;
  seq: number;
  text: string | null;
  author: ChatPersonDto;
  createdAt: string;
}

/** The same object is stored, returned by REST and pushed over the socket: nothing in it depends on the viewer. */
export interface ChatMessageDto {
  id: string;
  channelId: string;
  seq: number;
  changeNo: number;
  parentId: string | null;
  clientId: string;
  author: ChatPersonDto;
  /** Sanitized document; null once deleted. */
  body: RichDoc | null;
  text: string | null;
  version: number;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  /** Replies of a top-level message. */
  replyCount: number;
  lastReplyAt: string | null;
  /** Up to three of the people who replied. */
  replyUsers: ChatPersonDto[];
  reactions: ChatReactionDto[];
  attachments: ChatAttachmentDto[];
  pinned: { at: string; by: ChatPersonDto } | null;
  /** Tasks made from the message: ids only, each reader asks for the ones they may see. */
  taskIds: string[];
  /** Null for a message somebody wrote. */
  update: ChatUpdateDto | null;
}

export interface ChatMessagePageDto {
  /** Oldest first. */
  items: ChatMessageDto[];
  hasMore: boolean;
  /** With `around`: newer messages exist after these. */
  hasNewer?: boolean;
  /** With `around`: the message asked for (a reply has its parent in the page). */
  focus?: { id: string; parentId: string | null } | null;
}

export interface ChatSearchDto {
  /** Newest first. */
  items: ChatMessageDto[];
  hasMore: boolean;
}

export interface ChatChangesDto {
  items: ChatMessageDto[];
  lastChange: number;
  /** Too much changed: load the newest page again. */
  reset: boolean;
}

export interface ChatSummaryDto {
  /** `ai`: the points were written by the model. `plain`: only counted. */
  source: 'ai' | 'plain';
  /** First and last message it covers; null when there is none. */
  from: number | null;
  to: number | null;
  count: number;
  /** Older messages were missed too; only the newest are covered. */
  more: boolean;
  /** Who wrote, most messages first, without the caller. */
  people: (ChatPersonDto & { messages: number })[];
  /** Messages that mention the caller, oldest first. */
  mentions: { seq: number; author: ChatPersonDto; text: string }[];
  /** Each point leads to the message it comes from. */
  points: { text: string; seq: number }[];
}

export interface ChatRevisionDto {
  revision: number;
  body: RichDoc;
  editedAt: string;
}

export const CHAT_EVENTS = {
  message: 'chat.message',
  messageChanged: 'chat.message_changed',
  read: 'chat.read',
  /** The caller's channel list changed (added, removed, renamed): load it again. */
  channels: 'chat.channels',
  /** The malware scan of an attached file finished. */
  file: 'chat.file',
} as const;

/** Outbox event: tell these people's devices about a message (web push). Holds names, never the text. */
export const CHAT_PUSH_REQUESTED = 'chat.push_requested';
export const chatPushRequest = z.object({
  channelId: uuid,
  seq: z.number().int().min(1),
  author: z.string().min(1).max(80),
  /** Name of the channel or project; null in a direct message. */
  where: z.string().min(1).max(80).nullable(),
  recipients: z
    .array(
      z.object({
        userId: uuid,
        locale: z.enum(['en', 'ar']),
        kind: z.enum(['mention', 'thread', 'direct']),
      }),
    )
    .min(1)
    .max(500),
});
export type ChatPushRequest = z.output<typeof chatPushRequest>;
export type ChatPushKind = ChatPushRequest['recipients'][number]['kind'];
