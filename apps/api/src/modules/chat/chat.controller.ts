import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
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
  type AddChatMembersInput,
  type BrowseChatChannelsQuery,
  type ChatChangesQuery,
  type ChatMessagesQuery,
  type ChatPeopleQuery,
  type ChatRepliesQuery,
  type CreateChatChannelInput,
  type MarkChatReadInput,
  type OpenChatConversationInput,
  type SendChatMessageInput,
  type UpdateChatChannelInput,
  type UpdateChatMessageInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/require-feature.js';
import { ChatChannelsService } from './channels.service.js';
import { ChatMessagesService } from './messages.service.js';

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
