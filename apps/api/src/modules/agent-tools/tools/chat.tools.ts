import {
  addChatMembers,
  browseChatChannelsQuery,
  chatChangesQuery,
  chatFilesQuery,
  chatMessagesQuery,
  chatPeopleQuery,
  chatRepliesQuery,
  chatSearchQuery,
  chatTaskCardsQuery,
  createChatChannel,
  createTaskFromChat,
  markChatRead,
  muteChatChannel,
  openChatConversation,
  pinChatMessage,
  reactToChatMessage,
  sendChatMessage,
  setChatProjectUpdates,
  summarizeChat,
  updateChatChannel,
  updateChatMessage,
} from '@plan/validation';
import { ChatChannelsService } from '../../chat/channels.service.js';
import { ChatMessageToolsService } from '../../chat/message-tools.service.js';
import { ChatMessagesService } from '../../chat/messages.service.js';
import { ChatSummaryService } from '../../chat/summary.service.js';
import { ChatWorkService } from '../../chat/work.service.js';
import { ChatPresence } from '../../chat/chat.presence.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam('Conversation id (use list_chat_channels to find it)');
const messageId = idParam('Message id (use list_chat_messages to find it)');
const userId = idParam('User id (use list_chat_members to find it)');

/** Built-in chat. Every tool acts as the signed-in user: it reads and writes only what that person can in the app. */
export const CHAT_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_chat_channels',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/channels',
    description:
      'The conversations of the signed-in user (project channels, channels, direct messages) with unread counts and mentions.',
    input: routeInput({}),
    run: (actor) => svc(ChatChannelsService).list(actor),
  }),
  tool({
    name: 'browse_chat_channels',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/channels/browse',
    description: 'Find open chat channels that can be joined, filtered by name with q.',
    input: routeInput({}, browseChatChannelsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], browseChatChannelsQuery);
      return svc(ChatChannelsService).browse(actor, rest);
    },
  }),
  tool({
    name: 'list_chat_people',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/people',
    description:
      'Find people to write to by name (q); with channelId, only people who can read that conversation. Returns user ids.',
    input: routeInput({}, chatPeopleQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], chatPeopleQuery);
      return svc(ChatChannelsService).people(actor, rest);
    },
  }),
  tool({
    name: 'create_chat_channel',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/channels',
    description:
      'Create a chat channel (public or private) and add people by user id (use list_chat_people).',
    input: routeInput({}, createChatChannel),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createChatChannel);
      return svc(ChatChannelsService).create(actor, rest);
    },
  }),
  tool({
    name: 'open_chat_conversation',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/conversations',
    description:
      'Open the direct message with one person, or the group with several (userIds). The same people always get the same conversation.',
    input: routeInput({}, openChatConversation),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], openChatConversation);
      return svc(ChatChannelsService).open(actor, rest);
    },
  }),
  tool({
    name: 'get_chat_channel',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/channels/:id',
    description: 'Read one conversation: name, topic, unread count and version.',
    input: routeInput({ id }),
    run: (actor, args) => {
      const { params } = splitArgs(args, ['id']);
      return svc(ChatChannelsService).get(actor, params.id!);
    },
  }),
  tool({
    name: 'update_chat_channel',
    module: 'chat',
    kind: 'write',
    sensitive: true,
    permission: null,
    route: 'PATCH /chat/channels/:id',
    description:
      'Rename a channel, change its topic, or archive it (archived true) and bring it back. Needs expectedVersion from get_chat_channel.',
    input: routeInput({ id }, updateChatChannel),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateChatChannel);
      return svc(ChatChannelsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'join_chat_channel',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/channels/:id/join',
    description: 'Join an open chat channel.',
    input: routeInput({ id }),
    run: (actor, args) => {
      const { params } = splitArgs(args, ['id']);
      return svc(ChatChannelsService).join(actor, params.id!);
    },
  }),
  tool({
    name: 'leave_chat_channel',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/channels/:id/leave',
    description: 'Leave a chat channel.',
    input: routeInput({ id }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['id']);
      await svc(ChatChannelsService).leave(actor, params.id!);
      return { done: true };
    },
  }),
  tool({
    name: 'list_chat_members',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/channels/:id/members',
    description: 'The people in a conversation.',
    input: routeInput({ id }),
    run: (actor, args) => {
      const { params } = splitArgs(args, ['id']);
      return svc(ChatChannelsService).members(actor, params.id!);
    },
  }),
  tool({
    name: 'add_chat_members',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/channels/:id/members',
    description: 'Add people to a named chat channel by user id. They can read its whole history.',
    input: routeInput({ id }, addChatMembers),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], addChatMembers);
      return svc(ChatChannelsService).addMembers(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'remove_chat_member',
    module: 'chat',
    kind: 'write',
    sensitive: true,
    permission: null,
    route: 'DELETE /chat/channels/:id/members/:userId',
    description: 'Remove somebody from a named chat channel.',
    input: routeInput({ id, userId }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['id', 'userId']);
      await svc(ChatChannelsService).removeMember(actor, params.id!, params.userId!);
      return { done: true };
    },
  }),
  tool({
    name: 'list_chat_messages',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/channels/:id/messages',
    description:
      'Read messages of a conversation, oldest first: the newest page, or before / after a seq.',
    input: routeInput({ id }, chatMessagesQuery),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], chatMessagesQuery);
      return svc(ChatMessagesService).page(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_chat_changes',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/channels/:id/changes',
    description:
      'Messages sent, edited or deleted in a conversation after a change number (since).',
    input: routeInput({ id }, chatChangesQuery),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], chatChangesQuery);
      return svc(ChatMessagesService).changes(actor, params.id!, rest.since);
    },
  }),
  tool({
    name: 'send_chat_message',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/channels/:id/messages',
    description:
      'Send a chat message as the signed-in user: body is a rich-text doc like add_comment, clientId a new random uuid, parentId to reply in a thread, fileIds of files uploaded with resourceType chat_channel.',
    input: routeInput({ id }, sendChatMessage),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], sendChatMessage);
      return svc(ChatMessagesService).send(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'mark_chat_read',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/channels/:id/read',
    description: 'Mark a conversation as read up to a message seq.',
    input: routeInput({ id }, markChatRead),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], markChatRead);
      return svc(ChatMessagesService).markRead(actor, params.id!, rest.seq);
    },
  }),
  tool({
    name: 'list_chat_replies',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/messages/:id/replies',
    description: 'The replies in the thread of a message, oldest first.',
    input: routeInput({ id: messageId }, chatRepliesQuery),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], chatRepliesQuery);
      return svc(ChatMessagesService).replies(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'get_chat_message_history',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/messages/:id/history',
    description: 'Earlier versions of a message you edited or deleted.',
    input: routeInput({ id: messageId }),
    run: (actor, args) => {
      const { params } = splitArgs(args, ['id']);
      return svc(ChatMessagesService).history(actor, params.id!);
    },
  }),
  tool({
    name: 'update_chat_message',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'PATCH /chat/messages/:id',
    description: 'Edit your own chat message (rich-text doc) with expectedVersion.',
    input: routeInput({ id: messageId }, updateChatMessage),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateChatMessage);
      return svc(ChatMessagesService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'delete_chat_message',
    module: 'chat',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: null,
    route: 'DELETE /chat/messages/:id',
    description:
      'Delete a chat message (yours, or in a channel you manage). Its text disappears for everybody.',
    input: routeInput({ id: messageId }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['id']);
      await svc(ChatMessagesService).remove(actor, params.id!);
      return { done: true };
    },
  }),
  tool({
    name: 'search_chat',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/search',
    description:
      'Search the messages of the conversations of the signed-in user, newest first. Words match from their beginning; narrow with channelId, fromUserId or before.',
    input: routeInput({}, chatSearchQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], chatSearchQuery);
      return svc(ChatMessageToolsService).search(actor, rest);
    },
  }),
  tool({
    name: 'get_chat_message',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/messages/:id',
    description: 'One chat message with its reactions, files and number of replies.',
    input: routeInput({ id: messageId }),
    run: (actor, args) =>
      svc(ChatMessageToolsService).get(actor, splitArgs(args, ['id']).params.id!),
  }),
  tool({
    name: 'react_to_chat_message',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/messages/:id/reactions',
    description:
      'Add an emoji reaction to a chat message as the signed-in user, or take it back with on: false.',
    input: routeInput({ id: messageId }, reactToChatMessage),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], reactToChatMessage);
      return svc(ChatMessageToolsService).react(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'pin_chat_message',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/messages/:id/pin',
    description: 'Pin a chat message in its conversation, or unpin it with pinned: false.',
    input: routeInput({ id: messageId }, pinChatMessage),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], pinChatMessage);
      return svc(ChatMessageToolsService).pin(actor, params.id!, rest.pinned);
    },
  }),
  tool({
    name: 'list_pinned_chat_messages',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/channels/:id/pins',
    description: 'The pinned messages of a conversation.',
    input: routeInput({ id }),
    run: (actor, args) =>
      svc(ChatMessageToolsService).pins(actor, splitArgs(args, ['id']).params.id!),
  }),
  tool({
    name: 'list_chat_files',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/channels/:id/files',
    description:
      'Files sent in a conversation, newest first. Open one with get_file_download_link.',
    input: routeInput({ id }, chatFilesQuery),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], chatFilesQuery);
      return svc(ChatMessageToolsService).files(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'mute_chat_channel',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/channels/:id/mute',
    description:
      'Mute a conversation for the signed-in user (no badge, no thread notifications; mentions still arrive), or unmute it with muted: false.',
    input: routeInput({ id }, muteChatChannel),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], muteChatChannel);
      return svc(ChatChannelsService).mute(actor, params.id!, rest.muted);
    },
  }),
  tool({
    name: 'create_task_from_chat_message',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/messages/:id/tasks',
    description:
      'Create a task in a project from a chat message. The message then shows the task, and the task shows the message.',
    input: routeInput({ id: messageId }, createTaskFromChat),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], createTaskFromChat);
      return svc(ChatWorkService).createTask(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'get_chat_task_cards',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/tasks',
    description:
      'Status, due date and assignees of up to 50 tasks named in chat (ids separated by commas); tasks the user may not read are left out.',
    input: routeInput({}, chatTaskCardsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], chatTaskCardsQuery);
      return svc(ChatWorkService).cards(actor, rest.ids);
    },
  }),
  tool({
    name: 'list_task_chat_messages',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/tasks/:id/messages',
    description:
      'The chat messages a task was created from, where the signed-in user can read them.',
    input: routeInput({ id: idParam('Task id (use list_tasks to find it)') }),
    run: (actor, args) => svc(ChatWorkService).sources(actor, splitArgs(args, ['id']).params.id!),
  }),
  tool({
    name: 'set_chat_project_updates',
    module: 'chat',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /chat/channels/:id/project-updates',
    description:
      'Turn the automatic updates in the channel of a project (finished tasks, reached milestones, status) on or off. For whoever runs the project.',
    input: routeInput({ id }, setChatProjectUpdates),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], setChatProjectUpdates);
      return svc(ChatChannelsService).setProjectUpdates(actor, params.id!, rest.on);
    },
  }),
  tool({
    name: 'summarize_chat',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    usesAi: true,
    permission: null,
    route: 'POST /chat/channels/:id/summary',
    description:
      'What the signed-in user missed in a conversation: the main points, who wrote and where they are mentioned. Pass after = lastReadSeq from get_chat_channel; without it the last messages are summarized.',
    input: routeInput({ id }, summarizeChat),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], summarizeChat);
      return svc(ChatSummaryService).summarize(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_people_online',
    module: 'chat',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /chat/presence',
    description: 'User ids of the people who have Plane open now.',
    input: routeInput({}),
    run: (actor) => svc(ChatPresence).online(actor),
  }),
];
