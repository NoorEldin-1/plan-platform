import { Injectable } from '@nestjs/common';
import { buildStarterPlan, type StarterPlanRequest } from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import { lockStages } from './engine.js';

export interface StarterResultDto {
  tasks: number;
  risks: number;
  sprints: number;
  milestones: number;
}

const date = (d: string): Date => new Date(`${d}T00:00:00Z`);
const dayOf = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * Fills a procedure project with its starter plan: tasks for every stage that has none, and risks, sprints and
 * milestones when the project has none of that kind. Safe to run again: what exists is never touched or repeated.
 */
@Injectable()
export class StarterService {
  constructor(private readonly projects: ProjectsService) {}

  apply(actor: Actor, projectId: string, input: StarterPlanRequest): Promise<StarterResultDto> {
    const org = actor.organizationId;
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      authorize(actor.principal, 'task.create', projectResource(project));
      if (!project.procedureTemplateVersionId) throw notFound('Project procedure');
      // One run at a time per project: the second one sees what the first created.
      await lockStages(tx, org, projectId);

      const where = { organizationId: org, projectId };
      const [stages, phases, taken, risks, sprints, milestones] = [
        await tx.projectStage.findMany({
          where: { ...where, kind: 'stage', status: { not: 'merged' } },
          orderBy: { position: 'asc' },
        }),
        await tx.projectPhase.findMany({ where, orderBy: { position: 'asc' } }),
        await tx.task.findMany({
          where: { ...where, deletedAt: null, stageCode: { not: null } },
          select: { stageCode: true },
          distinct: ['stageCode'],
        }),
        await tx.risk.count({ where }),
        await tx.sprint.count({ where }),
        await tx.milestone.count({ where }),
      ];
      const plan = buildStarterPlan({
        locale: input.locale,
        startDate: dayOf(project.startDate),
        targetDate: dayOf(project.targetDate),
        brief: [project.title, project.titleAr, project.objective, project.scope]
          .filter(Boolean)
          .join(' '),
        stages: stages.map((s) => ({ code: s.code, phaseId: s.phaseId, weight: s.weight })),
        phases: phases.map((p) => ({ id: p.id, name: p.name, nameAr: p.nameAr })),
      });

      const has = new Set(taken.map((t) => t.stageCode));
      const open = new Set(
        stages.filter((s) => s.status !== 'done' && !has.has(s.code)).map((s) => s.code),
      );
      const tasks = plan.tasks.filter((t) => open.has(t.stageCode));
      if (tasks.length) {
        const counter = await tx.$queryRaw<{ last_number: number }[]>`
          INSERT INTO "project_task_counters" ("organization_id", "project_id", "last_number")
          VALUES (${org}::uuid, ${projectId}::uuid, ${tasks.length})
          ON CONFLICT ("organization_id", "project_id")
          DO UPDATE SET "last_number" = "project_task_counters"."last_number" + ${tasks.length}
          RETURNING "last_number"`;
        const first = counter[0]!.last_number - tasks.length + 1;
        for (const [i, t] of tasks.entries()) {
          const code = `${project.code}-${first + i}`;
          const row = await tx.task.create({
            data: {
              ...where,
              number: first + i,
              code,
              title: t.title,
              status: 'todo',
              priority: t.priority,
              phaseId: t.phaseId,
              stageCode: t.stageCode,
              startDate: date(t.startDate),
              dueDate: date(t.dueDate),
              createdByMembershipId: actor.membershipId,
              updatedByMembershipId: actor.membershipId,
            },
            select: { id: true },
          });
          await recordChange(tx, actor, {
            operation: 'task.create',
            resourceType: 'task',
            resourceId: row.id,
            summary: { after: { code, projectId, title: t.title, stageCode: t.stageCode } },
            eventType: 'task.created',
            payload: { taskId: row.id, projectId, code },
          });
        }
      }
      const newRisks = risks ? [] : plan.risks;
      if (newRisks.length) {
        await tx.risk.createMany({
          data: newRisks.map((r, i) => ({
            ...where,
            number: i + 1,
            title: r.title,
            response: r.response,
            probability: r.probability,
            impact: r.impact,
            ownerMembershipId: project.ownerMembershipId,
            createdByMembershipId: actor.membershipId,
          })),
        });
      }
      const newSprints = sprints ? [] : plan.sprints;
      if (newSprints.length) {
        await tx.sprint.createMany({
          data: newSprints.map((s) => ({
            ...where,
            name: s.name,
            startDate: date(s.startDate),
            endDate: date(s.endDate),
            createdByMembershipId: actor.membershipId,
          })),
        });
      }
      const newMilestones = milestones ? [] : plan.milestones;
      if (newMilestones.length) {
        await tx.milestone.createMany({
          data: newMilestones.map((m) => ({
            ...where,
            phaseId: m.phaseId,
            name: m.name,
            nameAr: m.nameAr,
            dueDate: date(m.dueDate),
          })),
        });
      }
      const result: StarterResultDto = {
        tasks: tasks.length,
        risks: newRisks.length,
        sprints: newSprints.length,
        milestones: newMilestones.length,
      };
      await recordChange(tx, actor, {
        operation: 'procedure.project.starter_applied',
        resourceType: 'project',
        resourceId: projectId,
        summary: { ...result },
      });
      return result;
    });
  }
}
