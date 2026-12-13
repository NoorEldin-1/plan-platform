import { z } from 'zod';

const id = z.guid().transform((s) => s.toLowerCase());
const TEMPLATE_KEY = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);

/** Replaces the approval settings of a brand. `expectedVersion` is required once settings exist. */
export const putApprovalSettingsBody = z
  .strictObject({
    expectedVersion: z.number().int().min(1).optional(),
    templateKey: TEMPLATE_KEY.nullable(),
    brandApprovalRequired: z.boolean(),
    brandApproverMembershipIds: z.array(id).max(20).default([]),
    clientApprovalRequired: z.boolean(),
    clientRecipientIds: z.array(id).max(50).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.brandApprovalRequired && v.brandApproverMembershipIds.length === 0)
      ctx.addIssue({
        code: 'custom',
        path: ['brandApproverMembershipIds'],
        message: 'Brand approval needs at least one approver',
      });
    if (v.clientApprovalRequired && v.clientRecipientIds.length === 0)
      ctx.addIssue({
        code: 'custom',
        path: ['clientRecipientIds'],
        message: 'Client approval needs at least one recipient',
      });
  });
export type PutApprovalSettingsBody = z.output<typeof putApprovalSettingsBody>;

export const summariesQuery = z.strictObject({
  requestIds: z
    .string()
    .transform((s) =>
      s
        .split(',')
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean),
    )
    .pipe(z.array(z.guid()).min(1).max(50)),
});
export type SummariesQuery = z.output<typeof summariesQuery>;
