import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/index.js';
import { CustomFieldsService } from './custom-fields.service.js';
import { TaskEditHooks } from './task-edit-hooks.js';
import { TaskChecklistService } from './task-checklist.service.js';
import { TasksController } from './tasks.controller.js';
import { TasksService } from './tasks.service.js';

/**
 * Tasks core (task 2.2). Requires `DatabaseModule` (global `DB`), `AuthModule` (global guards) and the global
 * `NotificationsModule`. Exports `TasksService` for the modules that build on tasks (2.3 transitions,
 * 2.4 dependencies, 2.6 sprints).
 */
@Module({
  imports: [ProjectsModule],
  controllers: [TasksController],
  providers: [TasksService, TaskChecklistService, CustomFieldsService, TaskEditHooks],
  exports: [TasksService, TaskEditHooks],
})
export class TasksModule {}
