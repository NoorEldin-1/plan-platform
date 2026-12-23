import { Module } from '@nestjs/common';
import { FilesModule } from '../files/index.js';
import { TasksModule } from '../tasks/index.js';
import { ChatAccess } from './chat.access.js';
import { ChatController } from './chat.controller.js';
import { ChatFiles } from './chat.files.js';
import { ChatPresence } from './chat.presence.js';
import { ChatRealtime } from './chat.realtime.js';
import { ChatChannelsService } from './channels.service.js';
import { ChatMessageToolsService } from './message-tools.service.js';
import { ChatMessagesService } from './messages.service.js';
import { ChatWorkService } from './work.service.js';

/** Built-in chat (feature flag `chat`). Needs the global DB, notifications and realtime modules. */
@Module({
  imports: [FilesModule, TasksModule],
  controllers: [ChatController],
  providers: [
    ChatAccess,
    ChatFiles,
    ChatPresence,
    ChatRealtime,
    ChatChannelsService,
    ChatMessagesService,
    ChatMessageToolsService,
    ChatWorkService,
  ],
  exports: [
    ChatChannelsService,
    ChatMessagesService,
    ChatMessageToolsService,
    ChatWorkService,
    ChatRealtime,
  ],
})
export class ChatModule {}
