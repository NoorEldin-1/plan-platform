import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/index.js';
import { PlanAccess } from './content-plan.access.js';
import { PlanIdeasController } from './ideas.controller.js';
import { PlanIdeasService } from './ideas.service.js';
import { PlanImportsController } from './imports.controller.js';
import { PlanImportsService } from './imports.service.js';
import { loadOneOsRuntime, ONE_OS_RUNTIME } from './one-os.config.js';
import { OneOsController, PlanTakeBackController } from './one-os.controller.js';
import { OneOsRunner } from './one-os.runner.js';
import { OneOsService } from './one-os.service.js';
import { PlanPostsController } from './posts.controller.js';
import { PlanPostsService } from './posts.service.js';

/** Monthly content plan: planned posts, idea bank, spreadsheet import and the link to One OS. */
@Module({
  imports: [ProjectsModule],
  controllers: [
    PlanPostsController,
    PlanIdeasController,
    PlanImportsController,
    OneOsController,
    PlanTakeBackController,
  ],
  providers: [
    { provide: ONE_OS_RUNTIME, useFactory: () => loadOneOsRuntime() },
    PlanAccess,
    PlanPostsService,
    PlanIdeasService,
    PlanImportsService,
    OneOsService,
    OneOsRunner,
  ],
  exports: [PlanAccess, PlanPostsService, PlanIdeasService, PlanImportsService, OneOsService],
})
export class ContentPlanModule {}
