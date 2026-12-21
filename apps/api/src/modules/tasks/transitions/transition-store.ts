import type { Prisma, Tx } from '@plan/database';
import type { TaskStatus } from '@plan/validation';
import type { TransitionAction } from './transition-table.js';
import { auditChannel } from '../../organizations/audit.js';

/** Who made a change: a person (membership + user) or the system (an automatic approval has nobody). */
export interface Doer {
  organizationId: string;
  membershipId: string | null;
  userId: string | null;
  correlationId?: string | undefined;
  channel?: 'ui' | 'mcp' | 'assistant';
  clientName?: string;
}

export interface TaskFacts {
  id: string;
  projectId: string;
  code: string;
  title: string;
  version: number;
}

/**
 * The task's current revision (0: never submitted): the highest revision of its submissions and of its history
 * (a material edit after approval opens a new revision without a submission). It is the approval engine's
 * resource revision.
 */
export async function currentRevision(
  tx: Tx,
  organizationId: string,
  taskId: string,
): Promise<number> {
  const [subs, hist] = await Promise.all([
    tx.taskSubmission.aggregate({ where: { organizationId, taskId }, _max: { revision: true } }),
    tx.taskStatusHistory.aggregate({ where: { organizationId, taskId }, _max: { revision: true } }),
  ]);
  return Math.max(subs._max.revision ?? 0, hist._max.revision ?? 0);
}

/** The task row, locked until the end of the transaction (serialises with the approval engine's hook). */
export async function lockTask(
  tx: Tx,
  organizationId: string,
  taskId: string,
): Promise<{
  id: string;
  projectId: string;
  status: TaskStatus;
  version: number;
  code: string;
  title: string;
} | null> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      project_id: string;
      status: TaskStatus;
      version: number;
      code: string;
      title: string;
    }[]
  >`SELECT "id", "project_id", "status", "version", "code", "title" FROM "tasks"
     WHERE "organization_id" = ${organizationId}::uuid AND "id" = ${taskId}::uuid AND "deleted_at" IS NULL
     FOR UPDATE`;
  const r = rows[0];
  return r
    ? {
        id: r.id,
        projectId: r.project_id,
        status: r.status,
        version: r.version,
        code: r.code,
        title: r.title,
      }
    : null;
}

/** The state a blocked task was in before it was blocked (from its latest block entry), or null when unknown. */
export async function blockedFrom(
  tx: Tx,
  organizationId: string,
  taskId: string,
): Promise<TaskStatus | null> {
  const row = await tx.taskStatusHistory.findFirst({
    where: { organizationId, taskId, toStatus: 'blocked' },
    orderBy: { seq: 'desc' },
    select: { fromStatus: true },
  });
  return row?.fromStatus ?? null;
}

export interface HistoryInput {
  task: TaskFacts;
  from: TaskStatus | null;
  to: TaskStatus;
  action: TransitionAction;
  reason?: string | null | undefined;
  revision: number;
  submissionId?: string | null | undefined;
  approvalRequestId?: string | null | undefined;
  meta?: Record<string, unknown> | undefined;
}

/** Appends the status history row, the audit record and the outbox events of one transition. */
export async function writeTransition(tx: Tx, who: Doer, h: HistoryInput) {
  const entry = await tx.taskStatusHistory.create({
    data: {
      organizationId: who.organizationId,
      projectId: h.task.projectId,
      taskId: h.task.id,
      fromStatus: h.from,
      toStatus: h.to,
      action: h.action,
      actorMembershipId: who.membershipId,
      reason: h.reason?.trim() || null,
      revision: h.revision,
      submissionId: h.submissionId ?? null,
      approvalRequestId: h.approvalRequestId ?? null,
      taskVersion: h.task.version,
      meta: (h.meta ?? {}) as Prisma.InputJsonValue,
    },
  });
  const payload = {
    taskId: h.task.id,
    projectId: h.task.projectId,
    code: h.task.code,
    from: h.from,
    to: h.to,
    action: h.action,
    revision: h.revision,
    version: h.task.version,
    actorMembershipId: who.membershipId,
  };
  await tx.auditLog.create({
    data: {
      organizationId: who.organizationId,
      actorUserId: who.userId,
      operation: `task.transition.${h.action}`,
      resourceType: 'task',
      resourceId: h.task.id,
      summary: { ...payload, reason: h.reason?.trim() || null },
      outcome: 'success',
      correlationId: who.correlationId ?? null,
      ...auditChannel(who),
    },
  });
  // One status event for every move; completion and reopening additionally have their own (project progress
  // follows them through this same path: it is computed from the task rows the move just changed).
  const events = ['task.status_changed'];
  if (h.to === 'completed') events.push('task.completed');
  if (h.from === 'completed') events.push('task.reopened');
  for (const eventType of events) {
    await tx.outboxEvent.create({
      data: {
        organizationId: who.organizationId,
        eventType,
        resourceId: h.task.id,
        payload,
        correlationId: who.correlationId ?? null,
      },
    });
  }
  return entry;
}
