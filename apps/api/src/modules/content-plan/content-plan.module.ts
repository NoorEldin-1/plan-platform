import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/index.js';
import { PlanAccess } from './content-plan.access.js';
import { PlanIdeasController } from './ideas.controller.js';
import { PlanIdeasService } from './ideas.service.js';
import { PlanImportsController } from './imports.controller.js';
import { PlanImportsService } from './imports.service.js';
import { PlanPostsController } from './posts.controller.js';
import { PlanPostsService } from './posts.service.js';

/** Monthly content plan: planned posts, idea bank and spreadsheet import. */
@Module({
  imports: [ProjectsModule],
  controllers: [PlanPostsController, PlanIdeasController, PlanImportsController],
  providers: [PlanAccess, PlanPostsService, PlanIdeasService, PlanImportsService],
  exports: [PlanAccess, PlanPostsService, PlanIdeasService, PlanImportsService],
})
export class ContentPlanModule {}
