import { Module } from '@nestjs/common';
import { FilesModule } from '../files/index.js';
import { ChatAccess } from './chat.access.js';
import { ChatController } from './chat.controller.js';
import { ChatFiles } from './chat.files.js';
import { ChatPresence } from './chat.presence.js';
import { ChatRealtime } from './chat.realtime.js';
import { ChatChannelsService } from './channels.service.js';
import { ChatMessageToolsService } from './message-tools.service.js';
import { ChatMessagesService } from './messages.service.js';

/** Built-in chat (feature flag `chat`). Needs the global DB, notifications and realtime modules. */
@Module({
  imports: [FilesModule],
  controllers: [ChatController],
  providers: [
    ChatAccess,
    ChatFiles,
    ChatPresence,
    ChatRealtime,
    ChatChannelsService,
    ChatMessagesService,
    ChatMessageToolsService,
  ],
  exports: [ChatChannelsService, ChatMessagesService, ChatMessageToolsService, ChatRealtime],
})
export class ChatModule {}
