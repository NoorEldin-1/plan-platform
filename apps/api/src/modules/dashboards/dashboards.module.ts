import { Module } from '@nestjs/common';
import { BudgetsModule } from '../budgets/index.js';
import { ChangeRequestsModule } from '../change-requests/index.js';
import { ProjectsModule } from '../projects/index.js';
import { RisksModule } from '../risks/index.js';
import { SprintsModule } from '../sprints/index.js';
import { DashboardsController } from './dashboards.controller.js';
import { DashboardsService } from './dashboards.service.js';

/** Executive dashboard (task 2.13): read models over projects, tasks, milestones, approvals, risks, budgets. */
@Module({
  imports: [ProjectsModule, BudgetsModule, RisksModule, SprintsModule, ChangeRequestsModule],
  controllers: [DashboardsController],
  providers: [DashboardsService],
})
export class DashboardsModule {}
