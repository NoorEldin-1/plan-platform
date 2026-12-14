import { Module } from '@nestjs/common';
import { ProjectsModule } from '../../projects/index.js';
import { TasksModule } from '../tasks.module.js';
import { TaskTransitionsModule } from '../transitions/transitions.module.js';
import { TaskBulkController } from './task-bulk.controller.js';
import { TaskBulkService } from './task-bulk.service.js';

/** Bulk edit of tasks (list and backlog). Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards). */
@Module({
  imports: [ProjectsModule, TasksModule, TaskTransitionsModule],
  controllers: [TaskBulkController],
  providers: [TaskBulkService],
})
export class TaskBulkModule {}
