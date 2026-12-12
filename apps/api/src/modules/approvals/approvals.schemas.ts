import { z } from 'zod';

const uuid = z.guid();
const MAX_DATA_BYTES = 32_768;

const reason = z.string().trim().min(1).max(2000);

/** Query-string integers/booleans arrive as strings. */
const intParam = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);
const boolParam = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional();

const page = {
  limit: intParam(1, 100, 25),
  cursor: z.string().max(500).optional(),
};

// -- templates --------------------------------------------------------------

export const createTemplateBody = z.strictObject({
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'must be lowercase letters, digits, _ or -'),
  name: z.string().trim().min(1).max(200),
  resourceType: z.string().trim().min(1).max(100),
  /** Validated by the engine (`parseTemplateDefinition`), not here. */
  definition: z.unknown(),
});
export type CreateTemplateBody = z.infer<typeof createTemplateBody>;

export const createVersionBody = z.strictObject({
  definition: z.unknown(),
  /** Optimistic check: the latest version the caller based the change on. */
  expectedLatestVersion: z.number().int().min(1).optional(),
});
export type CreateVersionBody = z.infer<typeof createVersionBody>;

export const templateListQuery = z.strictObject({
  ...page,
  resourceType: z.string().max(100).optional(),
  includeArchived: boolParam,
});
export type TemplateListQuery = z.infer<typeof templateListQuery>;

// -- requests ---------------------------------------------------------------

export const submitBody = z
  .strictObject({
    templateId: uuid.optional(),
    templateKey: z.string().max(64).optional(),
    resourceType: z.string().trim().min(1).max(100),
    resourceId: uuid,
    resourceRevision: z.number().int().min(1).max(2_147_483_647),
    data: z
      .record(z.string(), z.unknown())
      .default({})
      .refine((d) => JSON.stringify(d).length <= MAX_DATA_BYTES, {
        message: `data must not exceed ${MAX_DATA_BYTES} bytes`,
      }),
  })
  .refine((v) => !(v.templateId && v.templateKey), {
    message: 'give templateId or templateKey, not both',
    path: ['templateKey'],
  });
export type SubmitBody = z.infer<typeof submitBody>;

export const decideBody = z.strictObject({
  decision: z.enum(['approve', 'reject', 'request_changes']),
  /** Required for reject and request_changes (enforced by the engine: 422 REASON_REQUIRED). */
  reason: z.string().max(2000).optional(),
  /** The revision the approver reviewed. */
  resourceRevision: z.number().int().min(1).max(2_147_483_647),
  /** The step the approver saw; a mismatch means the request moved on (409). */
  stepId: uuid.optional(),
  /** Decide on behalf of this approver under an active delegation. */
  onBehalfOf: uuid.optional(),
});
export type DecideBody = z.infer<typeof decideBody>;

export const cancelBody = z.strictObject({ reason: reason.optional() });
export type CancelBody = z.infer<typeof cancelBody>;

export const requestStatusParam = z.enum([
  'pending',
  'approved',
  'rejected',
  'changes_requested',
  'cancelled',
  'superseded',
]);

export const requestListQuery = z.strictObject({
  ...page,
  /** mine = submitted by me; assigned = I am (or was) an approver; all = every request (needs approval.read). */
  scope: z.enum(['mine', 'assigned', 'all']).default('mine'),
  status: requestStatusParam.optional(),
  resourceType: z.string().max(100).optional(),
  resourceId: uuid.optional(),
});
export type RequestListQuery = z.infer<typeof requestListQuery>;

export const inboxQuery = z.strictObject({
  ...page,
  resourceType: z.string().max(100).optional(),
  overdue: boolParam,
  includeDelegated: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .default(true),
});
export type InboxQuery = z.infer<typeof inboxQuery>;

// -- delegations ------------------------------------------------------------

export const createDelegationBody = z.strictObject({
  /** Defaults to the caller. Delegating someone else's work needs org-level approval.manage_templates. */
  delegatorMembershipId: uuid.optional(),
  delegateMembershipId: uuid,
  startsAt: z.iso.datetime({ offset: true }).optional(),
  endsAt: z.iso.datetime({ offset: true }),
  resourceTypes: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  reason: reason.optional(),
});
export type CreateDelegationBody = z.infer<typeof createDelegationBody>;

export const delegationListQuery = z.strictObject({
  ...page,
  scope: z.enum(['mine', 'all']).default('mine'),
  activeOnly: boolParam,
});
export type DelegationListQuery = z.infer<typeof delegationListQuery>;
