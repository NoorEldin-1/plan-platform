import { Module } from '@nestjs/common';
import { ChatAccess } from './chat.access.js';
import { ChatController } from './chat.controller.js';
import { ChatRealtime } from './chat.realtime.js';
import { ChatChannelsService } from './channels.service.js';
import { ChatMessagesService } from './messages.service.js';

/** Built-in chat (feature flag `chat`). Needs the global DB, notifications and realtime modules. */
@Module({
  controllers: [ChatController],
  providers: [ChatAccess, ChatRealtime, ChatChannelsService, ChatMessagesService],
  exports: [ChatChannelsService, ChatMessagesService, ChatRealtime],
})
export class ChatModule {}
