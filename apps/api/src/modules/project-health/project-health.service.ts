import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { can } from '@plan/permissions';
import type {
  ProjectHealthValue,
  ResetProjectHealthOverrideQuery,
  SetProjectHealthOverrideInput,
} from '@plan/validation';
import { BudgetsService } from '../budgets/index.js';
import { projectHealth, type HealthReason } from '../dashboards/dashboards.math.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { staleVersion } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import type { ProjectDetailRow } from '../projects/projects.service.js';
import { RisksService } from '../risks/index.js';

export interface ProjectHealthDto {
  projectId: string;
  status: string;
  /** From the schedule, risks and budget; null for a project that is not Active. */
  calculated: { value: 'on_track' | 'at_risk' | null; reasons: HealthReason[] };
  /** The manual override that replaces the calculated value until it is reset. */
  override: {
    value: ProjectHealthValue;
    reason: string;
    by: { membershipId: string; displayName: string };
    at: string;
  } | null;
  /** What everyone sees: the override when there is one, the calculated value otherwise. */
  effective: ProjectHealthValue | null;
  /** The caller may override or reset it (project.update on the project, not archived). */
  canOverride: boolean;
  version: number;
  /** Open milestones past their due date (these drive the calculated value). */
  overdueMilestones: number;
  /** Open tasks (not completed or cancelled) past their due date; informational, not part of the calculation. */
  overdueTasks: number;
}

const todayUtc = (): string => new Date().toISOString().slice(0, 10);

/**
 * Project health and its manual override. The calculation is the executive dashboard's (overdue milestones,
 * blocking risks, the budget alert threshold); an override replaces it for everyone who sees the project, with the
 * reason, the person and the time kept on the project and every change (and reset) written to the audit log.
 */
@Injectable()
export class ProjectHealthService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly budgets: BudgetsService,
    private readonly risks: RisksService,
  ) {}

  async get(actor: Actor, projectId: string): Promise<ProjectHealthDto> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'project.read', projectResource(project));
      return this.dto(tx, actor, project);
    });
  }

  async setOverride(
    actor: Actor,
    projectId: string,
    input: SetProjectHealthOverrideInput,
  ): Promise<ProjectHealthDto> {
    return this.projects.run(actor, async (tx) => {
      const before = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      if (before.version !== input.expectedVersion) throw staleVersion('Project');
      const at = new Date();
      const res = await tx.project.updateMany({
        where: { id: projectId, organizationId: actor.organizationId, version: before.version },
        data: {
          healthOverride: input.value,
          healthOverrideReason: input.reason,
          healthOverrideByMembershipId: actor.membershipId,
          healthOverrideAt: at,
          version: { increment: 1 },
        },
      });
      if (res.count === 0) throw staleVersion('Project');
      await recordChange(tx, actor, {
        operation: 'project.health_override',
        resourceType: 'project',
        resourceId: projectId,
        summary: {
          code: before.code,
          before: { health: before.healthOverride },
          after: { health: input.value },
          reason: input.reason,
        },
        eventType: 'project.health_changed',
        payload: { projectId, from: before.healthOverride, to: input.value, overridden: true },
      });
      return this.dto(tx, actor, await this.projects.loadReadable(tx, actor, projectId));
    });
  }

  async reset(
    actor: Actor,
    projectId: string,
    query: ResetProjectHealthOverrideQuery,
  ): Promise<ProjectHealthDto> {
    return this.projects.run(actor, async (tx) => {
      const before = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      if (before.version !== query.expectedVersion) throw staleVersion('Project');
      if (before.healthOverride === null) return this.dto(tx, actor, before);
      const res = await tx.project.updateMany({
        where: { id: projectId, organizationId: actor.organizationId, version: before.version },
        data: {
          healthOverride: null,
          healthOverrideReason: null,
          healthOverrideByMembershipId: null,
          healthOverrideAt: null,
          version: { increment: 1 },
        },
      });
      if (res.count === 0) throw staleVersion('Project');
      await recordChange(tx, actor, {
        operation: 'project.health_reset',
        resourceType: 'project',
        resourceId: projectId,
        summary: {
          code: before.code,
          before: { health: before.healthOverride, reason: before.healthOverrideReason },
          after: { health: null },
        },
        eventType: 'project.health_changed',
        payload: { projectId, from: before.healthOverride, to: null, overridden: false },
      });
      return this.dto(tx, actor, await this.projects.loadReadable(tx, actor, projectId));
    });
  }

  private async dto(tx: Tx, actor: Actor, project: ProjectDetailRow): Promise<ProjectHealthDto> {
    const org = actor.organizationId;
    const before = new Date(`${todayUtc()}T00:00:00Z`);
    const [overdueMilestones, overdueTasks, riskStats, budgetRows, by] = await Promise.all([
      tx.milestone.count({
        where: {
          organizationId: org,
          projectId: project.id,
          status: 'open',
          dueDate: { lt: before },
        },
      }),
      tx.task.count({
        where: {
          organizationId: org,
          projectId: project.id,
          deletedAt: null,
          status: { notIn: ['completed', 'cancelled'] },
          dueDate: { not: null, lt: before },
        },
      }),
      this.risks.projectRiskStats(tx, org, [project.id]),
      this.budgets.summaryForProjects(tx, org, [project.id]),
      project.healthOverrideByMembershipId
        ? tx.membership.findFirst({
            where: { organizationId: org, id: project.healthOverrideByMembershipId },
            select: { id: true, user: { select: { displayName: true } } },
          })
        : null,
    ]);
    const calculated = projectHealth(project.status, {
      overdueMilestones,
      blockingRisks: riskStats[0]?.blocking ?? 0,
      budgetOverThreshold: budgetRows[0]?.overThreshold ?? false,
    });
    const value = project.healthOverride as ProjectHealthValue | null;
    return {
      projectId: project.id,
      status: project.status,
      calculated: { value: calculated.health, reasons: calculated.reasons },
      override:
        value && project.healthOverrideReason && project.healthOverrideAt
          ? {
              value,
              reason: project.healthOverrideReason,
              by: {
                membershipId: project.healthOverrideByMembershipId ?? '',
                displayName: by?.user.displayName ?? '',
              },
              at: project.healthOverrideAt.toISOString(),
            }
          : null,
      effective: value ?? calculated.health,
      canOverride:
        project.status !== 'archived' &&
        can(actor.principal, 'project.update', projectResource(project)),
      version: project.version,
      overdueMilestones,
      overdueTasks,
    };
  }
}
