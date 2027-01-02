import { Module } from '@nestjs/common';
import { ProjectCloseHooks } from './project-close.hooks.js';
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
  providers: [
    ProjectsService,
    ProjectItemsService,
    ProjectTemplatesService,
    ProjectCreateHooks,
    ProjectCloseHooks,
  ],
  exports: [ProjectsService, ProjectCreateHooks, ProjectCloseHooks],
})
export class ProjectsModule {}
