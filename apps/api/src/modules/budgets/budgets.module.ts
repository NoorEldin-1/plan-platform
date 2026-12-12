import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/index.js';
import { BudgetsController } from './budgets.controller.js';
import { BudgetsService } from './budgets.service.js';

/**
 * Project budget (task 2.6). Exports `BudgetsService`: `summaryForProjects` (executive dashboard, 2.13) and
 * `applyApprovedChange` (change requests).
 */
@Module({
  imports: [ProjectsModule],
  controllers: [BudgetsController],
  providers: [BudgetsService],
  exports: [BudgetsService],
})
export class BudgetsModule {}
