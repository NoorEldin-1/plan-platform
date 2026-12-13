import { z } from 'zod';
import { CronError, minCronIntervalMs, nextCronTime, parseCron } from './cron.js';

export {
  CronError,
  minCronIntervalMs,
  nextCronTime,
  parseCron,
  type CronSchedule,
} from './cron.js';

// ---------------------------------------------------------------------------
// Workflow automation (task 4.1): the shape of a workflow definition. The API adds the action-specific checks
// (registry key + the action's own input schema) on top of this structural schema.
// ---------------------------------------------------------------------------

/**
 * Domain events a workflow may start from. These are outbox event types (the automation engine sees an event in the
 * same transaction that records it). Append-only.
 */
export const AUTOMATION_TRIGGER_EVENTS = [
  'project.created',
  'project.updated',
  'project.status_changed',
  'project.member_added',
  'project.member_removed',
  'task.created',
  'task.updated',
  'task.assigned',
  'task.status_changed',
  'task.submitted',
  'task.completed',
  'task.reopened',
  'task.deleted',
  'approval.request.submitted',
  'approval.request.closed',
  'approval.finalized',
  'content.approved',
  'publication.confirmed',
  'timesheet.submitted',
  'timesheet.approved',
  'integration.disconnected',
  'social_account.disconnected',
] as const;
export type AutomationTriggerEvent = (typeof AUTOMATION_TRIGGER_EVENTS)[number];

export const AUTOMATION_LIMITS = {
  name: 120,
  description: 2000,
  actions: 10,
  conditions: 10,
  /** Serialized size of one action's input. */
  inputBytes: 8 * 1024,
  /** A schedule may not fire more often than this. */
  minScheduleIntervalMs: 5 * 60_000,
} as const;

/** `{{trigger.resourceId}}`, `{{trigger.payload.a.b}}`, `{{trigger.eventType}}`, `{{run.id}}`. */
export const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g;
const PLACEHOLDER_ROOT =
  /^(trigger\.(resourceId|eventType|occurredAt|payload(\.[A-Za-z0-9_]{1,64}){1,6})|run\.id)$/;

/** Paths a condition may read from the trigger snapshot. */
const CONDITION_PATH = /^(resourceId|eventType|payload(\.[A-Za-z0-9_]{1,64}){1,6})$/;

export function isPlaceholderPath(path: string): boolean {
  return PLACEHOLDER_ROOT.test(path);
}

const uuid = z.uuid();
const scalar = z.union([z.string().max(500), z.number(), z.boolean()]);

const cron = z
  .string()
  .trim()
  .max(120)
  .superRefine((value, ctx) => {
    try {
      parseCron(value);
      nextCronTime(value, new Date(Date.UTC(2026, 0, 1)));
      if (
        minCronIntervalMs(value, new Date(Date.UTC(2026, 0, 1))) <
        AUTOMATION_LIMITS.minScheduleIntervalMs
      ) {
        ctx.addIssue({ code: 'custom', message: 'a schedule may fire at most every 5 minutes' });
      }
    } catch (e) {
      ctx.addIssue({
        code: 'custom',
        message: e instanceof CronError ? e.message : 'invalid cron',
      });
    }
  });

export const automationTrigger = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('event'), event: z.enum(AUTOMATION_TRIGGER_EVENTS) }),
  z.strictObject({ type: z.literal('schedule'), cron }),
  z.strictObject({ type: z.literal('at'), at: z.iso.datetime({ offset: true }) }),
  z.strictObject({ type: z.literal('webhook'), hookId: uuid }),
]);
export type AutomationTrigger = z.output<typeof automationTrigger>;

export const automationCondition = z
  .strictObject({
    path: z.string().regex(CONDITION_PATH, 'unsupported condition path'),
    op: z.enum(['eq', 'neq', 'in', 'exists']),
    value: z.union([scalar, z.array(scalar).max(50)]).optional(),
  })
  .superRefine((c, ctx) => {
    if (c.op === 'exists' && c.value !== undefined)
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'exists takes no value' });
    if (c.op === 'in' && !Array.isArray(c.value))
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'in needs a list' });
    if ((c.op === 'eq' || c.op === 'neq') && (c.value === undefined || Array.isArray(c.value)))
      ctx.addIssue({ code: 'custom', path: ['value'], message: `${c.op} needs one value` });
  });
export type AutomationCondition = z.output<typeof automationCondition>;

export const automationActionStep = z.strictObject({
  key: z.string().regex(/^[a-z]+(\.[a-z_]+){1,2}$/, 'unknown action'),
  input: z
    .record(z.string(), z.unknown())
    .default({})
    .refine((v) => JSON.stringify(v).length <= AUTOMATION_LIMITS.inputBytes, {
      message: `input must not exceed ${AUTOMATION_LIMITS.inputBytes} bytes`,
    }),
});
export type AutomationActionStep = z.output<typeof automationActionStep>;

export const workflowDefinition = z.strictObject({
  trigger: automationTrigger,
  conditions: z.array(automationCondition).max(AUTOMATION_LIMITS.conditions).default([]),
  actions: z.array(automationActionStep).min(1).max(AUTOMATION_LIMITS.actions),
});
export type WorkflowDefinition = z.output<typeof workflowDefinition>;

/** A draft may be incomplete: everything optional, checked fully by `validate` / `publish`. */
export const draftDefinition = z
  .record(z.string(), z.unknown())
  .refine((v) => JSON.stringify(v).length <= 64 * 1024, { message: 'definition too large' });

export const createWorkflowBody = z.strictObject({
  name: z.string().trim().min(1).max(AUTOMATION_LIMITS.name),
  description: z.string().trim().max(AUTOMATION_LIMITS.description).optional(),
  definition: draftDefinition.default({}),
});
export type CreateWorkflowBody = z.output<typeof createWorkflowBody>;

export const updateWorkflowBody = z
  .strictObject({
    expectedVersion: z.number().int().min(1),
    name: z.string().trim().min(1).max(AUTOMATION_LIMITS.name).optional(),
    description: z.string().trim().max(AUTOMATION_LIMITS.description).nullable().optional(),
    definition: draftDefinition.optional(),
  })
  .refine(
    (v) => v.name !== undefined || v.description !== undefined || v.definition !== undefined,
    {
      message: 'nothing to change',
    },
  );
export type UpdateWorkflowBody = z.output<typeof updateWorkflowBody>;

export const versionedBody = z.strictObject({ expectedVersion: z.number().int().min(1) });
export type VersionedBody = z.output<typeof versionedBody>;

export const AUTOMATION_RUN_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'skipped',
  'failed',
  'blocked',
  'cancelled',
] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

export const listRunsQuery = z.strictObject({
  workflowId: uuid.optional(),
  status: z.enum(AUTOMATION_RUN_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(512).optional(),
});
export type ListRunsQuery = z.output<typeof listRunsQuery>;

export const createHookBody = z.strictObject({
  name: z.string().trim().min(1).max(AUTOMATION_LIMITS.name),
});
export type CreateHookBody = z.output<typeof createHookBody>;

export const createDestinationBody = z.strictObject({
  name: z.string().trim().min(1).max(AUTOMATION_LIMITS.name),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .refine(
      (u) => {
        // zod keeps running checks after a failed url(): never let new URL() throw here
        const parsed = URL.canParse(u) ? new URL(u) : null;
        return !parsed || (!parsed.username && !parsed.password);
      },
      {
        message: 'credentials in the URL are not allowed',
      },
    ),
});
export type CreateDestinationBody = z.output<typeof createDestinationBody>;

/** Resolves every `{{...}}` reference a value tree contains (used by the validator to vet the paths). */
export function placeholderPaths(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    for (const m of value.matchAll(PLACEHOLDER)) out.push(m[1]!);
  } else if (Array.isArray(value)) {
    for (const v of value) placeholderPaths(v, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) placeholderPaths(v, out);
  }
  return out;
}
