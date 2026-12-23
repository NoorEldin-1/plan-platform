import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/index.js';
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
import { ChatSummaryService } from './summary.service.js';
import { ChatWorkService } from './work.service.js';

/** Built-in chat (feature flag `chat`). Needs the global DB, notifications and realtime modules. */
@Module({
  imports: [AiGatewayModule, FilesModule, TasksModule],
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
    ChatSummaryService,
  ],
  exports: [
    ChatChannelsService,
    ChatMessagesService,
    ChatMessageToolsService,
    ChatWorkService,
    ChatSummaryService,
    ChatRealtime,
  ],
})
export class ChatModule {}
