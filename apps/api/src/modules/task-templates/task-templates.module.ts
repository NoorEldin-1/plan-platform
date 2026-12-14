import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/index.js';
import { TasksModule } from '../tasks/index.js';
import { TaskTemplatesController } from './task-templates.controller.js';
import { TaskTemplatesService } from './task-templates.service.js';

/** Task templates and recurring tasks. Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards). */
@Module({
  imports: [ProjectsModule, TasksModule],
  controllers: [TaskTemplatesController],
  providers: [TaskTemplatesService],
  exports: [TaskTemplatesService],
})
export class TaskTemplatesModule {}
