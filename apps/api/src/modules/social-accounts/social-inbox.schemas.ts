import { z } from 'zod';

export const INBOX_STATUS_FILTERS = ['open', 'done', 'all'] as const;

/** `GET /studio/inbox`. */
export const listInboxQuery = z
  .object({
    status: z.enum(INBOX_STATUS_FILTERS).default('open'),
    accountId: z.uuid().optional(),
    kind: z.enum(['comment', 'message', 'mention']).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();
export type ListInboxQuery = z.infer<typeof listInboxQuery>;

/** `PATCH /studio/inbox/:id`: close or reopen an item and/or (un)assign it. Provider content is never editable. */
export const updateInboxItemBody = z
  .object({
    expectedVersion: z.number().int().min(1),
    status: z.enum(['open', 'done']).optional(),
    assigneeMembershipId: z.uuid().nullable().optional(),
  })
  .strict()
  .refine((b) => b.status !== undefined || b.assigneeMembershipId !== undefined, {
    message: 'status or assigneeMembershipId is required',
    path: ['status'],
  });
export type UpdateInboxItemBody = z.infer<typeof updateInboxItemBody>;
