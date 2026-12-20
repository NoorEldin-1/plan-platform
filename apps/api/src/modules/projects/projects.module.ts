import { Module } from '@nestjs/common';
import { ProjectCreateHooks } from './project-create.hooks.js';
import { ProjectItemsService } from './project-items.service.js';
import { ProjectTemplatesService } from './project-templates.service.js';
import { ProjectTemplatesController, ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';

/**
 * Projects core (task 2.1). Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards).
 * Exports `ProjectsService` (`loadReadable` / `loadWritable`) for the modules that build on projects.
 */
@Module({
  controllers: [ProjectsController, ProjectTemplatesController],
  providers: [ProjectsService, ProjectItemsService, ProjectTemplatesService, ProjectCreateHooks],
  exports: [ProjectsService, ProjectCreateHooks],
})
export class ProjectsModule {}
