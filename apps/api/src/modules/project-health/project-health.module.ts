import { Module } from '@nestjs/common';
import { BudgetsModule } from '../budgets/index.js';
import { ProjectsModule } from '../projects/index.js';
import { RisksModule } from '../risks/index.js';
import { ProjectHealthController } from './project-health.controller.js';
import { ProjectHealthService } from './project-health.service.js';

/** Project health and its manual override. Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards). */
@Module({
  imports: [ProjectsModule, BudgetsModule, RisksModule],
  controllers: [ProjectHealthController],
  providers: [ProjectHealthService],
})
export class ProjectHealthModule {}
