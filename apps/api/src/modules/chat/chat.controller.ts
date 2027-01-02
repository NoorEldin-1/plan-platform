import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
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
  type AddChatMembersInput,
  type BrowseChatChannelsQuery,
  type ChatChangesQuery,
  type ChatFilesQuery,
  type ChatMessagesQuery,
  type ChatPeopleQuery,
  type ChatRepliesQuery,
  type ChatSearchQuery,
  type ChatTaskCardsQuery,
  type CreateChatChannelInput,
  type CreateTaskFromChatInput,
  type MarkChatReadInput,
  type MuteChatChannelInput,
  type OpenChatConversationInput,
  type PinChatMessageInput,
  type ReactToChatMessageInput,
  type SendChatMessageInput,
  type SetChatProjectUpdatesInput,
  type SummarizeChatInput,
  type UpdateChatChannelInput,
  type UpdateChatMessageInput,
} from '@plan/validation';
import { RateLimit } from '../../common/security/rate-limit.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/require-feature.js';
import { ChatChannelsService } from './channels.service.js';
import { ChatPresence } from './chat.presence.js';
import { ChatMessageToolsService } from './message-tools.service.js';
import { ChatMessagesService } from './messages.service.js';
import { ChatSummaryService } from './summary.service.js';
import { ChatWorkService } from './work.service.js';

/**
 * `/chat`. No role permission: every active member of the staff may chat. Which conversations somebody sees is decided
 * per conversation by `ChatAccess` (and by row level security); clients are refused by the services.
 */
@Controller('chat')
@RequireFeature('chat')
export class ChatController {
  constructor(
    private readonly channels: ChatChannelsService,
    private readonly messages: ChatMessagesService,
    private readonly tools: ChatMessageToolsService,
    private readonly presence: ChatPresence,
    private readonly work: ChatWorkService,
    private readonly summaries: ChatSummaryService,
  ) {}

  @Get('channels')
  @SkipPermissionCheck()
  list(@CurrentActor() actor: Actor) {
    return this.channels.list(actor);
  }

  @Get('channels/browse')
  @SkipPermissionCheck()
  browse(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(browseChatChannelsQuery)) q: BrowseChatChannelsQuery,
  ) {
    return this.channels.browse(actor, q);
  }

  @Get('people')
  @SkipPermissionCheck()
  people(@CurrentActor() actor: Actor, @Query(new ZodPipe(chatPeopleQuery)) q: ChatPeopleQuery) {
    return this.channels.people(actor, q);
  }

  @Get('presence')
  @SkipPermissionCheck()
  online(@CurrentActor() actor: Actor) {
    return this.presence.online(actor);
  }

  @Get('search')
  @SkipPermissionCheck()
  search(@CurrentActor() actor: Actor, @Query(new ZodPipe(chatSearchQuery)) q: ChatSearchQuery) {
    return this.tools.search(actor, q);
  }

  @Get('tasks')
  @SkipPermissionCheck()
  taskCards(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(chatTaskCardsQuery)) q: ChatTaskCardsQuery,
  ) {
    return this.work.cards(actor, q.ids);
  }

  @Get('tasks/:id/messages')
  @SkipPermissionCheck()
  taskSources(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.work.sources(actor, id);
  }

  @Post('channels')
  @SkipPermissionCheck()
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createChatChannel)) body: CreateChatChannelInput,
  ) {
    return this.channels.create(actor, body);
  }

  @Post('conversations')
  @HttpCode(200)
  @SkipPermissionCheck()
  open(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(openChatConversation)) body: OpenChatConversationInput,
  ) {
    return this.channels.open(actor, body);
  }

  @Get('channels/:id')
  @SkipPermissionCheck()
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.channels.get(actor, id);
  }

  @Patch('channels/:id')
  @SkipPermissionCheck()
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateChatChannel)) body: UpdateChatChannelInput,
  ) {
    return this.channels.update(actor, id, body);
  }

  @Post('channels/:id/join')
  @HttpCode(200)
  @SkipPermissionCheck()
  join(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.channels.join(actor, id);
  }

  @Post('channels/:id/leave')
  @HttpCode(204)
  @SkipPermissionCheck()
  async leave(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<void> {
    await this.channels.leave(actor, id);
  }

  @Get('channels/:id/members')
  @SkipPermissionCheck()
  members(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.channels.members(actor, id);
  }

  @Post('channels/:id/members')
  @HttpCode(200)
  @SkipPermissionCheck()
  addMembers(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(addChatMembers)) body: AddChatMembersInput,
  ) {
    return this.channels.addMembers(actor, id, body);
  }

  @Delete('channels/:id/members/:userId')
  @HttpCode(204)
  @SkipPermissionCheck()
  async removeMember(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('userId', UuidPipe) userId: string,
  ): Promise<void> {
    await this.channels.removeMember(actor, id, userId);
  }

  @Get('channels/:id/messages')
  @SkipPermissionCheck()
  page(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Query(new ZodPipe(chatMessagesQuery)) q: ChatMessagesQuery,
  ) {
    return this.messages.page(actor, id, q);
  }

  @Post('channels/:id/messages')
  @SkipPermissionCheck()
  send(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(sendChatMessage)) body: SendChatMessageInput,
  ) {
    return this.messages.send(actor, id, body);
  }

  @Get('channels/:id/changes')
  @SkipPermissionCheck()
  changes(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Query(new ZodPipe(chatChangesQuery)) q: ChatChangesQuery,
  ) {
    return this.messages.changes(actor, id, q.since);
  }

  @Post('channels/:id/read')
  @HttpCode(200)
  @SkipPermissionCheck()
  read(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(markChatRead)) body: MarkChatReadInput,
  ) {
    return this.messages.markRead(actor, id, body.seq);
  }

  @Post('channels/:id/mute')
  @HttpCode(200)
  @SkipPermissionCheck()
  mute(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(muteChatChannel)) body: MuteChatChannelInput,
  ) {
    return this.channels.mute(actor, id, body.muted);
  }

  @Post('channels/:id/project-updates')
  @HttpCode(200)
  @SkipPermissionCheck()
  projectUpdates(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(setChatProjectUpdates)) body: SetChatProjectUpdatesInput,
  ) {
    return this.channels.setProjectUpdates(actor, id, body.on);
  }

  @Post('channels/:id/summary')
  @RateLimit('ai')
  @HttpCode(200)
  @SkipPermissionCheck()
  summary(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(summarizeChat)) body: SummarizeChatInput,
  ) {
    return this.summaries.summarize(actor, id, body);
  }

  @Get('channels/:id/pins')
  @SkipPermissionCheck()
  pins(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.tools.pins(actor, id);
  }

  @Get('channels/:id/files')
  @SkipPermissionCheck()
  files(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Query(new ZodPipe(chatFilesQuery)) q: ChatFilesQuery,
  ) {
    return this.tools.files(actor, id, q);
  }

  @Get('messages/:id')
  @SkipPermissionCheck()
  message(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.tools.get(actor, id);
  }

  @Post('messages/:id/reactions')
  @HttpCode(200)
  @SkipPermissionCheck()
  react(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(reactToChatMessage)) body: ReactToChatMessageInput,
  ) {
    return this.tools.react(actor, id, body);
  }

  @Post('messages/:id/pin')
  @HttpCode(200)
  @SkipPermissionCheck()
  pin(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(pinChatMessage)) body: PinChatMessageInput,
  ) {
    return this.tools.pin(actor, id, body.pinned);
  }

  @Post('messages/:id/tasks')
  @SkipPermissionCheck()
  createTask(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(createTaskFromChat)) body: CreateTaskFromChatInput,
  ) {
    return this.work.createTask(actor, id, body);
  }

  @Get('messages/:id/replies')
  @SkipPermissionCheck()
  replies(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Query(new ZodPipe(chatRepliesQuery)) q: ChatRepliesQuery,
  ) {
    return this.messages.replies(actor, id, q);
  }

  @Get('messages/:id/history')
  @SkipPermissionCheck()
  history(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.messages.history(actor, id);
  }

  @Patch('messages/:id')
  @SkipPermissionCheck()
  edit(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateChatMessage)) body: UpdateChatMessageInput,
  ) {
    return this.messages.update(actor, id, body);
  }

  @Delete('messages/:id')
  @HttpCode(204)
  @SkipPermissionCheck()
  async remove(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<void> {
    await this.messages.remove(actor, id);
  }
}
