import { Module } from '@nestjs/common';
import { TaskTransitionsModule } from '../tasks/transitions/index.js';
import { BlockersController } from './blockers.controller.js';
import { BlockersService } from './blockers.service.js';

/** "Flag a blocker" and the open-blockers lists. Needs the global `DatabaseModule`, `AuthModule` and `NotificationsModule`. */
@Module({
  imports: [TaskTransitionsModule],
  controllers: [BlockersController],
  providers: [BlockersService],
})
export class BlockersModule {}
