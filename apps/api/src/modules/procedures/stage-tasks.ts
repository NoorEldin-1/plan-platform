import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';

export interface StageTask {
  title: string;
  priority: 'low' | 'normal' | 'high';
  phaseId: string | null;
  stageCode: string;
  /** `YYYY-MM-DD` */
  startDate: string;
  dueDate: string;
  /** A project member who starts with the task. */
  assigneeMembershipId?: string | null;
}

const date = (d: string): Date => new Date(`${d}T00:00:00Z`);

/** Creates tasks inside stages with the project's next numbers, each one audited like a task made by hand. */
export async function createStageTasks(
  tx: Tx,
  actor: Actor,
  project: { id: string; code: string },
  tasks: readonly StageTask[],
): Promise<void> {
  if (!tasks.length) return;
  const org = actor.organizationId;
  const counter = await tx.$queryRaw<{ last_number: number }[]>`
    INSERT INTO "project_task_counters" ("organization_id", "project_id", "last_number")
    VALUES (${org}::uuid, ${project.id}::uuid, ${tasks.length})
    ON CONFLICT ("organization_id", "project_id")
    DO UPDATE SET "last_number" = "project_task_counters"."last_number" + ${tasks.length}
    RETURNING "last_number"`;
  const first = counter[0]!.last_number - tasks.length + 1;
  for (const [i, t] of tasks.entries()) {
    const code = `${project.code}-${first + i}`;
    const row = await tx.task.create({
      data: {
        organizationId: org,
        projectId: project.id,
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
    if (t.assigneeMembershipId) {
      await tx.taskAssignee.create({
        data: {
          organizationId: org,
          projectId: project.id,
          taskId: row.id,
          membershipId: t.assigneeMembershipId,
          assignedByMembershipId: actor.membershipId,
        },
      });
    }
    await recordChange(tx, actor, {
      operation: 'task.create',
      resourceType: 'task',
      resourceId: row.id,
      summary: { after: { code, projectId: project.id, title: t.title, stageCode: t.stageCode } },
      eventType: 'task.created',
      payload: { taskId: row.id, projectId: project.id, code },
    });
  }
}
