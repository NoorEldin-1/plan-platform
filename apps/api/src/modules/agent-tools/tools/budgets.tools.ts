import {
  budgetSettingsBody,
  createLineBody,
  logExpenseBody,
  updateLineBody,
} from '../../budgets/budgets.schemas.js';
import { BudgetsService } from '../../budgets/budgets.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const projectId = idParam('Project id (use search or list_my_projects to find it)');
const lineId = idParam('Budget line id (use get_project_budget to find it)');

/** Project budgets: lines, expenses and settings. Every change is money, so every write is sensitive. */
export const BUDGETS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_project_budget',
    module: 'budgets',
    kind: 'read',
    sensitive: false,
    permission: 'project.manage_budget',
    alsoAccepts: ['report.read'],
    route: 'GET /projects/:projectId/budget',
    description:
      'Read the budget of a project: currency, alert threshold, budget lines with planned and spent amounts, totals and version.',
    input: routeInput({ projectId }),
    run: (actor, args) => svc(BudgetsService).get(actor, args.projectId.toLowerCase()),
  }),
  tool({
    name: 'update_budget_settings',
    module: 'budgets',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_budget',
    route: 'PUT /projects/:projectId/budget/settings',
    description:
      'Change the budget settings of a project: currency (3-letter code) and/or alertThreshold (a fraction string, e.g. "0.8"). Pass expectedVersion: settingsVersion from get_project_budget (leave it out only while that is null).',
    input: routeInput({ projectId }, budgetSettingsBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], budgetSettingsBody);
      return svc(BudgetsService).updateSettings(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'create_budget_line',
    module: 'budgets',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_budget',
    route: 'POST /projects/:projectId/budget/lines',
    description:
      'Add a budget line to a project: name, optional nameAr, planned amount as a decimal string (e.g. "1250.50").',
    input: routeInput({ projectId }, createLineBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], createLineBody);
      return svc(BudgetsService).createLine(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'update_budget_line',
    module: 'budgets',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_budget',
    route: 'PATCH /budget/lines/:id',
    description:
      'Edit a budget line (name, nameAr, planned as a decimal string). Pass expectedVersion from get_project_budget.',
    input: routeInput({ id: lineId }, updateLineBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateLineBody);
      return svc(BudgetsService).updateLine(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'log_budget_expense',
    module: 'budgets',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_budget',
    route: 'POST /budget/lines/:id/expenses',
    description:
      'Record an expense on a budget line: amount as a decimal string (not zero; negative for a refund), optional note and incurredOn (YYYY-MM-DD).',
    input: routeInput({ id: lineId }, logExpenseBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], logExpenseBody);
      return svc(BudgetsService).logExpense(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_budget_expenses',
    module: 'budgets',
    kind: 'read',
    sensitive: false,
    permission: 'project.manage_budget',
    alsoAccepts: ['report.read'],
    route: 'GET /budget/lines/:id/expenses',
    description: 'List the expenses recorded on one budget line.',
    input: routeInput({ id: lineId }),
    run: (actor, args) => svc(BudgetsService).listExpenses(actor, args.id.toLowerCase()),
  }),
];
