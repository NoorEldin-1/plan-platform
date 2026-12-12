import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/index.js';
import { TasksModule } from '../tasks/index.js';
import { SprintsController } from './sprints.controller.js';
import { SprintsService } from './sprints.service.js';

/**
 * Sprints and the ordered backlog (task 2.6). Requires `DatabaseModule` (global `DB`) and `AuthModule` (global
 * guards). Exports `SprintsService` (`activeSprintSummary` for dashboards).
 */
@Module({
  imports: [ProjectsModule, TasksModule],
  controllers: [SprintsController],
  providers: [SprintsService],
  exports: [SprintsService],
})
export class SprintsModule {}
