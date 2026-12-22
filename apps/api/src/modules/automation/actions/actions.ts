import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { setTenantContext, type PrismaClient, type Tx } from '@plan/database';
import { TASK_PRIORITIES, TASK_STATUSES, createTask, transitionTask } from '@plan/validation';
import { z } from 'zod';
import type { ApprovalsService } from '../../approvals/index.js';
import type { NotificationsService } from '../../notifications/index.js';
import { createExportBody } from '../../reports/reports.schemas.js';
import type { ReportsService } from '../../reports/index.js';
import type { TasksService } from '../../tasks/index.js';
import type { TaskTransitionsService } from '../../tasks/transitions/index.js';
import type { AutomationSecrets } from '../automation.config.js';
import { chainMarker } from '../hmac.js';
import { sendOutbound, type OutboundConfig } from '../outbound/http-client.js';
import { ActionError } from '../engine/sanitize.js';
import type { AutomationAction } from './types.js';

const id = z.uuid().transform((s) => s.toLowerCase());
const text = (max: number) => z.string().trim().min(1).max(max);

export interface ActionDeps {
  db: PrismaClient;
  tasks: TasksService;
  transitions: TaskTransitionsService;
  approvals: ApprovalsService;
  notifications: NotificationsService;
  reports: ReportsService;
  secrets: AutomationSecrets | null;
  outbound: OutboundConfig;
}

/** Tenant transaction of an organization (RLS-bound), for the few reads an action does itself. */
export function inOrg<T>(
  db: PrismaClient,
  organizationId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.$transaction(
    async (tx) => {
      await setTenantContext(tx, { orgId: organizationId });
      return fn(tx);
    },
    { timeout: 15_000, maxWait: 5_000 },
  );
}

// ---- task.create ---------------------------------------------------------------------------------------------

const createTaskInput = z.strictObject({
  projectId: id,
  title: text(300),
  description: z.string().max(20_000).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  status: z.enum(['backlog', 'todo']).optional(),
  assigneeMembershipIds: z.array(id).max(20).optional(),
  dueDate: z.iso.date().optional(),
});

function createTaskAction(d: ActionDeps): AutomationAction<z.output<typeof createTaskInput>> {
  return {
    key: 'task.create',
    inputSchema: createTaskInput,
    requiredPermission: 'task.create',
    async execute({ actor, input, seal }) {
      const { projectId, ...rest } = input;
      const task = await d.tasks.create(actor, projectId, createTask.parse(rest), {
        inTransaction: (tx, taskId) => seal(tx, { taskId }),
      });
      return { taskId: task.id, code: task.code };
    },
  };
}

// ---- task.transition (through the task state machine) --------------------------------------------------------

const transitionInput = z.strictObject({
  taskId: id,
  to: z.enum(TASK_STATUSES),
  reason: z.string().trim().min(1).max(2000).optional(),
});

function transitionAction(d: ActionDeps): AutomationAction<z.output<typeof transitionInput>> {
  return {
    key: 'task.transition',
    inputSchema: transitionInput,
    requiredPermission: 'task.transition',
    // Idempotent by itself: a retry finds the task already in the target state (and `expectedVersion` refuses a
    // transition based on a stale read), so it is never applied twice.
    async execute({ actor, input }) {
      // Detail through the tasks module (visibility enforced: an unknown or hidden task is a 404 = denied).
      const task = await d.tasks.get(actor, input.taskId);
      if (task.status === input.to)
        return { taskId: task.id, status: task.status, unchanged: true };
      const res = await d.transitions.transition(
        actor,
        input.taskId,
        transitionTask.parse({
          to: input.to,
          expectedVersion: task.version,
          ...(input.reason ? { reason: input.reason } : {}),
        }),
      );
      return { taskId: input.taskId, status: res.task.status };
    },
  };
}

// ---- notification.send (reminder delivery) ------------------------------------------------------------------

const reminderFields = z.strictObject({
  recipientMembershipIds: z.array(id).max(50).optional(),
  /** Also everyone assigned to this task when the run happens, e.g. `{{trigger.payload.taskId}}`. */
  assigneesOfTaskId: id.optional(),
  /** Also the owner of this project when the run happens, e.g. `{{trigger.payload.projectId}}`. */
  ownerOfProjectId: id.optional(),
  title: text(200),
  titleAr: text(200).optional(),
  body: z.string().trim().max(2000).optional(),
  link: z
    .string()
    .max(500)
    .regex(/^\/(?!\/)[^\s]*$/, 'an app-relative path')
    .optional(),
});
const reminderInput = reminderFields.refine(
  (i) => i.recipientMembershipIds?.length || i.assigneesOfTaskId || i.ownerOfProjectId,
  { path: ['recipientMembershipIds'], message: 'add at least one recipient' },
);

function reminderAction(d: ActionDeps): AutomationAction<z.output<typeof reminderInput>> {
  return {
    key: 'notification.send',
    inputSchema: reminderInput,
    requiredPermission: 'automation.manage',
    async execute({ actor, input, idempotencyKey, seal }) {
      return inOrg(d.db, actor.organizationId, async (tx) => {
        const organizationId = actor.organizationId;
        const assignees = input.assigneesOfTaskId
          ? await tx.taskAssignee.findMany({
              where: { organizationId, taskId: input.assigneesOfTaskId },
              select: { membershipId: true },
            })
          : [];
        const project = input.ownerOfProjectId
          ? await tx.project.findFirst({
              where: { organizationId, id: input.ownerOfProjectId },
              select: { ownerMembershipId: true },
            })
          : null;
        const recipients = new Set([
          ...(input.recipientMembershipIds ?? []),
          ...assignees.map((a) => a.membershipId),
          ...(project ? [project.ownerMembershipId] : []),
        ]);
        // Recipients must be ACTIVE members of this organization (another tenant's ids simply match nothing).
        const members = await tx.membership.findMany({
          where: {
            organizationId,
            id: { in: [...recipients] },
            status: 'active',
          },
          select: { userId: true },
        });
        const result = await d.notifications.notify(
          tx,
          { organizationId: actor.organizationId, correlationId: actor.correlationId },
          {
            eventType: 'automation.reminder',
            recipients: members.map((m) => m.userId),
            title: { en: input.title, ...(input.titleAr ? { ar: input.titleAr } : {}) },
            ...(input.body ? { body: { en: input.body } } : {}),
            ...(input.link ? { link: input.link } : {}),
            dedupKey: `automation:${idempotencyKey}`,
          },
        );
        const output = { recipients: result.recipientCount };
        await seal(tx, output);
        return output;
      });
    },
  };
}

// ---- approval.request (the approval engine's own duplicate rule is the deduplication key) --------------------

const approvalInput = z.strictObject({
  templateKey: z.string().trim().min(1).max(64),
  resourceType: z.string().trim().min(1).max(100),
  resourceId: id,
  resourceRevision: z.coerce.number().int().min(1).max(2_147_483_647),
  data: z.record(z.string(), z.unknown()).optional(),
});

function approvalAction(d: ActionDeps): AutomationAction<z.output<typeof approvalInput>> {
  return {
    key: 'approval.request',
    inputSchema: approvalInput,
    requiredPermission: 'approval.request',
    async execute({ actor, input }) {
      try {
        const req = await d.approvals.submit(actor, {
          templateKey: input.templateKey,
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          resourceRevision: input.resourceRevision,
          data: input.data ?? {},
        });
        return { requestId: req.id, created: true };
      } catch (e) {
        // Several events may want the same request: the engine refuses a second request for the same
        // resource revision, and that is a success for the automation (the request exists).
        if (e instanceof ConflictException) {
          const body = e.getResponse() as { code?: string; details?: { requestId?: string } };
          if (body.code === 'DUPLICATE_SUBMISSION')
            return { requestId: body.details?.requestId ?? null, created: false };
        }
        throw e;
      }
    },
  };
}

// ---- report.export (3.12 export jobs) ------------------------------------------------------------------------

function exportAction(d: ActionDeps): AutomationAction<z.output<typeof createExportBody>> {
  return {
    key: 'report.export',
    inputSchema: createExportBody,
    requiredPermission: 'report.export',
    async execute({ actor, input, seal }) {
      const job = await d.reports.createExport(actor, input, {
        inTransaction: (tx, exportJobId) => seal(tx, { exportJobId }),
      });
      return { exportJobId: job.id, status: job.status };
    },
  };
}

// ---- http.request (outbound, only to an approved destination) ------------------------------------------------

const httpInput = z.strictObject({
  destinationId: id,
  payload: z
    .record(z.string(), z.unknown())
    .default({})
    .refine((v) => JSON.stringify(v).length <= 8 * 1024, {
      message: 'payload must not exceed 8192 bytes',
    }),
});

export const destinationAad = (organizationId: string, destinationId: string): string =>
  `automation-destination:${organizationId}:${destinationId}`;

function httpAction(d: ActionDeps): AutomationAction<z.output<typeof httpInput>> {
  return {
    key: 'http.request',
    inputSchema: httpInput,
    requiredPermission: 'automation.manage',
    async execute({ actor, input, idempotencyKey, run, now, signal }) {
      if (!d.secrets)
        throw new ActionError(
          'AUTOMATION_SECRETS_UNAVAILABLE',
          'Automation secret storage is not configured',
          {
            retryable: true,
          },
        );
      const dest = await inOrg(d.db, actor.organizationId, (tx) =>
        tx.automationDestination.findFirst({
          where: { id: input.destinationId, organizationId: actor.organizationId },
        }),
      );
      if (!dest || !dest.enabled)
        throw new ActionError(
          'DESTINATION_NOT_APPROVED',
          'The destination is not an approved destination',
          {
            denied: true,
          },
        );
      const secret = d.secrets.open(
        dest.secretCiphertext,
        destinationAad(actor.organizationId, dest.id),
      );
      const body = JSON.stringify({
        id: randomUUID(),
        deliveryId: idempotencyKey,
        organizationId: actor.organizationId,
        workflowId: run.workflowId,
        runId: run.id,
        sentAt: now.toISOString(),
        data: input.payload,
      });
      const res = await sendOutbound(d.outbound, {
        url: dest.url,
        secret,
        body,
        deliveryId: idempotencyKey,
        chain: chainMarker(d.secrets.chainKey, actor.organizationId, run.correlationId),
        now,
        signal,
      });
      return { destinationId: dest.id, status: res.status };
    },
  };
}

/** Every action the engine supports. Anything else is refused at validation and at execution. */
export function buildActions(d: ActionDeps): AutomationAction<unknown>[] {
  return [
    createTaskAction(d),
    transitionAction(d),
    reminderAction(d),
    approvalAction(d),
    exportAction(d),
    httpAction(d),
  ] as AutomationAction<unknown>[];
}
