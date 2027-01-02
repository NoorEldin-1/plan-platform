import { Injectable } from '@nestjs/common';
import { Prisma, type Tx } from '@plan/database';
import { can } from '@plan/permissions';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound, ORG_ERROR, staleVersion, unprocessable } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import type { ProjectDetailRow } from '../projects/projects.service.js';
import {
  currencyLocked,
  currencyMismatch,
  currencyRequired,
  lineHasExpenses,
} from './budgets.errors.js';
import {
  figures,
  formatMoney,
  parseFraction,
  parseMoney,
  sum,
  totalsByCurrency,
  type CurrencyTotal,
  type Figures,
  type Money,
} from './budgets.math.js';
import type {
  BudgetSettingsBody,
  CreateLineBody,
  LogExpenseBody,
  UpdateLineBody,
} from './budgets.schemas.js';

const D = Prisma.Decimal;
const DEFAULT_THRESHOLD = '0.8';

export interface BudgetLineDto extends Figures {
  id: string;
  name: string;
  nameAr: string | null;
  position: number;
  changeRequestId: string | null;
  expenseCount: number;
  version: number;
}

export interface BudgetDto {
  currency: string | null;
  /** The fraction of planned spend at which the budget is flagged, e.g. "0.8000". */
  alertThreshold: string;
  settingsVersion: number | null;
  /** The headline budget entered when the project was created (informational; the lines are authoritative). */
  projectBudget: string | null;
  lines: BudgetLineDto[];
  totals: Figures;
  canEdit: boolean;
  readOnly: boolean;
}

export interface ExpenseDto {
  id: string;
  lineId: string;
  amount: string;
  note: string | null;
  incurredOn: string;
  createdByMembershipId: string;
  createdAt: string;
}

/** What the executive dashboard (task 2.13) reads: one row per project that has a budget currency. */
export interface ProjectBudgetSummary extends Figures {
  projectId: string;
  currency: string;
  alertThreshold: string;
  /** Actual has reached the alert threshold (or exceeded the plan). */
  overThreshold: boolean;
}

/**
 * Project budget (task 2.6): planned amounts per budget line, actual = the exact sum of the line's expense ledger.
 * All amounts are NUMERIC(18,2) in the database and decimal.js in code; the project currency is fixed once the
 * budget has lines. Reading needs `project.manage_budget` or `report.read` on the project (hidden from other roles,
 * like the design reference); every change needs `project.manage_budget`. An archived project is read-only (also
 * enforced by database triggers).
 */
@Injectable()
export class BudgetsService {
  constructor(private readonly projects: ProjectsService) {}

  private async readable(tx: Tx, actor: Actor, projectId: string): Promise<ProjectDetailRow> {
    const project = await this.projects.loadReadable(tx, actor, projectId);
    // Budget figures are visible to budget managers and to roles that read project reports (executives).
    if (!can(actor.principal, 'report.read', projectResource(project))) {
      authorize(actor.principal, 'project.manage_budget', projectResource(project));
    }
    return project;
  }

  private writable(tx: Tx, actor: Actor, projectId: string): Promise<ProjectDetailRow> {
    return this.projects.loadWritable(tx, actor, projectId, 'project.manage_budget');
  }

  private async lock(tx: Tx, projectId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:budget:${projectId}`}, 0))`;
  }

  private settings(tx: Tx, actor: Actor, projectId: string) {
    return tx.projectBudgetSettings.findFirst({
      where: { organizationId: actor.organizationId, projectId },
    });
  }

  /** The settings row; created from the project's currency (or `currency`) on first use. */
  private async ensureSettings(tx: Tx, actor: Actor, project: ProjectDetailRow, currency?: string) {
    const existing = await this.settings(tx, actor, project.id);
    if (existing) return existing;
    const projectCurrency = project.currency?.trim() || null;
    if (projectCurrency && currency && currency !== projectCurrency) {
      throw currencyMismatch(projectCurrency);
    }
    const chosen = projectCurrency ?? currency ?? null;
    if (!chosen) throw currencyRequired();
    return tx.projectBudgetSettings.create({
      data: {
        organizationId: actor.organizationId,
        projectId: project.id,
        currency: chosen,
        alertThreshold: new D(DEFAULT_THRESHOLD),
      },
    });
  }

  private async buildDto(tx: Tx, actor: Actor, project: ProjectDetailRow): Promise<BudgetDto> {
    const settings = await this.settings(tx, actor, project.id);
    const threshold = settings?.alertThreshold ?? new D(DEFAULT_THRESHOLD);
    const [lines, spend, counts] = await Promise.all([
      tx.budgetLine.findMany({
        where: { organizationId: actor.organizationId, projectId: project.id },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }),
      tx.budgetExpense.groupBy({
        by: ['lineId'],
        where: { organizationId: actor.organizationId, projectId: project.id },
        _sum: { amount: true },
      }),
      tx.budgetExpense.groupBy({
        by: ['lineId'],
        where: { organizationId: actor.organizationId, projectId: project.id },
        _count: { _all: true },
      }),
    ]);
    const actualOf = new Map(spend.map((s) => [s.lineId, s._sum.amount ?? new D(0)]));
    const countOf = new Map(counts.map((c) => [c.lineId, c._count._all]));
    const dtos: BudgetLineDto[] = lines.map((l) => ({
      id: l.id,
      name: l.name,
      nameAr: l.nameAr,
      position: l.position,
      changeRequestId: l.changeRequestId,
      expenseCount: countOf.get(l.id) ?? 0,
      version: l.version,
      ...figures(l.planned, actualOf.get(l.id) ?? new D(0), threshold),
    }));
    const planned = sum(lines.map((l) => l.planned));
    const actual = sum(lines.map((l) => actualOf.get(l.id) ?? new D(0)));
    let canEdit: boolean;
    try {
      authorize(actor.principal, 'project.manage_budget', projectResource(project));
      canEdit = project.status !== 'archived';
    } catch {
      canEdit = false;
    }
    return {
      currency: settings?.currency ?? project.currency?.trim() ?? null,
      alertThreshold: threshold.toFixed(4),
      settingsVersion: settings?.version ?? null,
      projectBudget: project.budget ? formatMoney(project.budget) : null,
      lines: dtos,
      totals: figures(planned, actual, threshold),
      canEdit,
      readOnly: project.status === 'archived',
    };
  }

  async get(actor: Actor, projectId: string): Promise<BudgetDto> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.readable(tx, actor, projectId);
      return this.buildDto(tx, actor, project);
    });
  }

  async updateSettings(
    actor: Actor,
    projectId: string,
    body: BudgetSettingsBody,
  ): Promise<BudgetDto> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.writable(tx, actor, projectId);
      await this.lock(tx, projectId);
      const projectCurrency = project.currency?.trim() || null;
      if (projectCurrency && body.currency && body.currency !== projectCurrency) {
        throw currencyMismatch(projectCurrency);
      }
      const existing = await this.settings(tx, actor, projectId);
      if (!existing) {
        const created = await this.ensureSettings(tx, actor, project, body.currency);
        if (body.alertThreshold !== undefined) {
          await tx.projectBudgetSettings.updateMany({
            where: { organizationId: actor.organizationId, projectId },
            data: { alertThreshold: parseFraction(body.alertThreshold) as Money },
          });
        }
        await recordChange(tx, actor, {
          operation: 'budget.settings',
          resourceType: 'project_budget',
          resourceId: projectId,
          summary: {
            currency: created.currency,
            alertThreshold: body.alertThreshold ?? DEFAULT_THRESHOLD,
          },
        });
        return this.buildDto(tx, actor, project);
      }
      // Only the first settings of a project have no version to send.
      if (body.expectedVersion === undefined) {
        throw unprocessable(ORG_ERROR.VALIDATION_FAILED, 'The request is not valid', {
          fields: { expectedVersion: ['required: send settingsVersion from the budget'] },
        });
      }
      if (body.expectedVersion !== existing.version) throw staleVersion('Budget settings');
      if (body.currency && body.currency !== existing.currency) {
        const lines = await tx.budgetLine.count({
          where: { organizationId: actor.organizationId, projectId },
        });
        if (lines > 0) throw currencyLocked();
      }
      const saved = await tx.projectBudgetSettings.updateMany({
        where: { organizationId: actor.organizationId, projectId, version: existing.version },
        data: {
          ...(body.currency ? { currency: body.currency } : {}),
          ...(body.alertThreshold !== undefined
            ? { alertThreshold: parseFraction(body.alertThreshold) as Money }
            : {}),
        },
      });
      if (saved.count === 0) throw staleVersion('Budget settings');
      await recordChange(tx, actor, {
        operation: 'budget.settings',
        resourceType: 'project_budget',
        resourceId: projectId,
        summary: {
          before: {
            currency: existing.currency,
            alertThreshold: existing.alertThreshold.toFixed(4),
          },
          after: {
            currency: body.currency ?? existing.currency,
            alertThreshold: body.alertThreshold ?? existing.alertThreshold.toFixed(4),
          },
        },
      });
      return this.buildDto(tx, actor, project);
    });
  }

  async createLine(actor: Actor, projectId: string, body: CreateLineBody): Promise<BudgetDto> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.writable(tx, actor, projectId);
      await this.lock(tx, projectId);
      await this.ensureSettings(tx, actor, project);
      const count = await tx.budgetLine.count({
        where: { organizationId: actor.organizationId, projectId },
      });
      const line = await tx.budgetLine.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          name: body.name,
          nameAr: body.nameAr ?? null,
          planned: parseMoney(body.planned),
          position: count,
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'budget.line.create',
        resourceType: 'budget_line',
        resourceId: line.id,
        summary: { projectId, name: body.name, planned: formatMoney(line.planned) },
        eventType: 'budget.line.created',
      });
      return this.buildDto(tx, actor, project);
    });
  }

  private async line(tx: Tx, actor: Actor, id: string) {
    const row = await tx.budgetLine.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row) throw notFound('Budget line');
    return row;
  }

  async updateLine(actor: Actor, id: string, body: UpdateLineBody): Promise<BudgetDto> {
    return this.projects.run(actor, async (tx) => {
      const row = await this.line(tx, actor, id);
      const project = await this.writable(tx, actor, row.projectId);
      await this.lock(tx, row.projectId);
      const res = await tx.budgetLine.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.nameAr !== undefined ? { nameAr: body.nameAr } : {}),
          ...(body.planned !== undefined ? { planned: parseMoney(body.planned) } : {}),
        },
      });
      if (res.count !== 1) throw staleVersion('Budget line');
      await recordChange(tx, actor, {
        operation: 'budget.line.update',
        resourceType: 'budget_line',
        resourceId: id,
        summary: {
          projectId: row.projectId,
          changed: Object.keys(body).filter((k) => k !== 'expectedVersion'),
          ...(body.planned !== undefined
            ? { planned: { before: formatMoney(row.planned), after: body.planned } }
            : {}),
        },
        eventType: 'budget.line.updated',
      });
      return this.buildDto(tx, actor, project);
    });
  }

  async deleteLine(actor: Actor, id: string): Promise<BudgetDto> {
    return this.projects.run(actor, async (tx) => {
      const row = await this.line(tx, actor, id);
      const project = await this.writable(tx, actor, row.projectId);
      await this.lock(tx, row.projectId);
      const expenses = await tx.budgetExpense.count({
        where: { organizationId: actor.organizationId, lineId: id },
      });
      if (expenses > 0) throw lineHasExpenses();
      await tx.budgetLine.deleteMany({ where: { id, organizationId: actor.organizationId } });
      await recordChange(tx, actor, {
        operation: 'budget.line.delete',
        resourceType: 'budget_line',
        resourceId: id,
        summary: { projectId: row.projectId, name: row.name, planned: formatMoney(row.planned) },
      });
      return this.buildDto(tx, actor, project);
    });
  }

  async logExpense(actor: Actor, lineId: string, body: LogExpenseBody): Promise<BudgetDto> {
    return this.projects.run(actor, async (tx) => {
      const row = await this.line(tx, actor, lineId);
      const project = await this.writable(tx, actor, row.projectId);
      await this.lock(tx, row.projectId);
      const expense = await tx.budgetExpense.create({
        data: {
          organizationId: actor.organizationId,
          projectId: row.projectId,
          lineId,
          amount: parseMoney(body.amount),
          note: body.note ?? null,
          ...(body.incurredOn ? { incurredOn: new Date(`${body.incurredOn}T00:00:00Z`) } : {}),
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'budget.expense.log',
        resourceType: 'budget_expense',
        resourceId: expense.id,
        summary: { projectId: row.projectId, lineId, amount: formatMoney(expense.amount) },
        eventType: 'budget.expense.logged',
      });
      return this.buildDto(tx, actor, project);
    });
  }

  async listExpenses(actor: Actor, lineId: string): Promise<{ items: ExpenseDto[] }> {
    return this.projects.run(actor, async (tx) => {
      const row = await this.line(tx, actor, lineId);
      await this.readable(tx, actor, row.projectId);
      const items = await tx.budgetExpense.findMany({
        where: { organizationId: actor.organizationId, lineId },
        orderBy: [{ incurredOn: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        take: 200,
      });
      return {
        items: items.map((e) => ({
          id: e.id,
          lineId: e.lineId,
          amount: formatMoney(e.amount),
          note: e.note,
          incurredOn: e.incurredOn.toISOString().slice(0, 10),
          createdByMembershipId: e.createdByMembershipId,
          createdAt: e.createdAt.toISOString(),
        })),
      };
    });
  }

  // ---- interfaces for other modules ----------------------------------------------------------------

  /**
   * Called by the change-request approval hook INSIDE the decision's transaction: an approved request with a
   * positive cost impact becomes a planned budget line. Returns the line id, or null when nothing was added
   * (no cost, or the project has no currency yet).
   */
  async applyApprovedChange(
    tx: Tx,
    organizationId: string,
    projectId: string,
    change: { id: string; title: string; costImpact: Money; actorMembershipId: string },
  ): Promise<string | null> {
    if (change.costImpact.lte(0)) return null;
    const project = await tx.project.findFirst({ where: { id: projectId, organizationId } });
    if (!project) return null;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:budget:${projectId}`}, 0))`;
    const settings = await tx.projectBudgetSettings.findFirst({
      where: { organizationId, projectId },
    });
    if (!settings) {
      const currency = project.currency?.trim();
      if (!currency) return null;
      await tx.projectBudgetSettings.create({
        data: { organizationId, projectId, currency, alertThreshold: new D(DEFAULT_THRESHOLD) },
      });
    }
    const count = await tx.budgetLine.count({ where: { organizationId, projectId } });
    const line = await tx.budgetLine.create({
      data: {
        organizationId,
        projectId,
        name: change.title.slice(0, 200),
        planned: change.costImpact,
        position: count,
        changeRequestId: change.id,
        createdByMembershipId: change.actorMembershipId,
      },
    });
    return line.id;
  }

  /**
   * Read model for the executive dashboard (task 2.13), per project with a budget currency: exact planned, actual,
   * variance (planned - actual), utilization and whether the alert threshold is reached. Amounts are strings in
   * the project's own currency; use `totalsByCurrency` to aggregate (currencies are never mixed).
   * Call inside a tenant transaction; the caller decides who may see budgets (`project.manage_budget`).
   */
  async summaryForProjects(
    tx: Tx,
    organizationId: string,
    projectIds: string[],
  ): Promise<ProjectBudgetSummary[]> {
    if (projectIds.length === 0) return [];
    const [settings, lines, spend] = await Promise.all([
      tx.projectBudgetSettings.findMany({
        where: { organizationId, projectId: { in: projectIds } },
      }),
      tx.budgetLine.findMany({
        where: { organizationId, projectId: { in: projectIds } },
        select: { id: true, projectId: true, planned: true },
      }),
      tx.budgetExpense.groupBy({
        by: ['projectId'],
        where: { organizationId, projectId: { in: projectIds } },
        _sum: { amount: true },
      }),
    ]);
    const actualOf = new Map(spend.map((s) => [s.projectId, s._sum.amount ?? new D(0)]));
    return settings.map((s) => {
      const planned = sum(lines.filter((l) => l.projectId === s.projectId).map((l) => l.planned));
      const actual = actualOf.get(s.projectId) ?? new D(0);
      const f = figures(planned, actual, s.alertThreshold);
      return {
        projectId: s.projectId,
        currency: s.currency,
        alertThreshold: s.alertThreshold.toFixed(4),
        overThreshold: f.status !== 'ok',
        ...f,
      };
    });
  }

  /** Aggregates summaries per currency (never across currencies). */
  aggregate(rows: readonly ProjectBudgetSummary[]): CurrencyTotal[] {
    return totalsByCurrency(rows);
  }
}
