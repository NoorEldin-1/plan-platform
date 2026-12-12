import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  budgetSettingsBody,
  createLineBody,
  logExpenseBody,
  updateLineBody,
  type BudgetSettingsBody,
  type CreateLineBody,
  type LogExpenseBody,
  type UpdateLineBody,
} from './budgets.schemas.js';
import { BudgetsService } from './budgets.service.js';

/** Project budget: reads need `project.manage_budget` or `report.read`, changes `project.manage_budget` (exact scope checked by the service). */
@Controller()
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  @Get('projects/:projectId/budget')
  @RequireAnyScope('project.manage_budget', 'report.read')
  get(@CurrentActor() actor: Actor, @Param('projectId', UuidPipe) projectId: string) {
    return this.budgets.get(actor, projectId);
  }

  @Put('projects/:projectId/budget/settings')
  @RequireAnyScope('project.manage_budget')
  settings(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(budgetSettingsBody)) body: BudgetSettingsBody,
  ) {
    return this.budgets.updateSettings(actor, projectId, body);
  }

  @Post('projects/:projectId/budget/lines')
  @RequireAnyScope('project.manage_budget')
  createLine(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(createLineBody)) body: CreateLineBody,
  ) {
    return this.budgets.createLine(actor, projectId, body);
  }

  @Patch('budget/lines/:id')
  @RequireAnyScope('project.manage_budget')
  updateLine(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateLineBody)) body: UpdateLineBody,
  ) {
    return this.budgets.updateLine(actor, id, body);
  }

  @Delete('budget/lines/:id')
  @HttpCode(200)
  @RequireAnyScope('project.manage_budget')
  deleteLine(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.budgets.deleteLine(actor, id);
  }

  @Post('budget/lines/:id/expenses')
  @RequireAnyScope('project.manage_budget')
  logExpense(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(logExpenseBody)) body: LogExpenseBody,
  ) {
    return this.budgets.logExpense(actor, id, body);
  }

  @Get('budget/lines/:id/expenses')
  @RequireAnyScope('project.manage_budget', 'report.read')
  expenses(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.budgets.listExpenses(actor, id);
  }
}
