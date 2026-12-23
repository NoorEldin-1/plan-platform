import {
  addChatMembers,
  browseChatChannelsQuery,
  chatChangesQuery,
  chatMessagesQuery,
  chatPeopleQuery,
  chatRepliesQuery,
  createChatChannel,
  markChatRead,
  openChatConversation,
  sendChatMessage,
  updateChatChannel,
  updateChatMessage,
} from '@plan/validation';
import { ChatChannelsService } from '../../chat/channels.service.js';
import { ChatMessagesService } from '../../chat/messages.service.js';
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
      'Send a chat message as the signed-in user: body is a rich-text doc like add_comment, clientId a new random uuid, parentId to reply in a thread.',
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
];
