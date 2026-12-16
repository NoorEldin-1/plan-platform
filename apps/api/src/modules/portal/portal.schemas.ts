import { z } from 'zod';
import { MAX_TTL_DAYS, MIN_TTL_DAYS } from '../invitations/invitation-token.js';
import { SHAREABLE_TYPES } from './portal.constants.js';

const id = z.guid().transform((s) => s.toLowerCase());

export const grantBody = z.strictObject({
  membershipId: id,
  expiresAt: z.iso
    .datetime({ offset: true })
    .transform((s) => new Date(s))
    .refine((d) => d.getTime() > Date.now(), { message: 'must be in the future' })
    .optional(),
});
export type GrantBody = z.output<typeof grantBody>;

/** Invite a client to this project by e-mail (Client access page). */
export const inviteClientBody = z.strictObject({
  email: z.email().max(254), // normalized (trim, lower case) by the invitations service
  locale: z.enum(['en', 'ar']).optional(),
  expiresInDays: z.number().int().min(MIN_TTL_DAYS).max(MAX_TTL_DAYS).optional(),
});
export type InviteClientBody = z.output<typeof inviteClientBody>;

export const shareBody = z
  .strictObject({
    resourceType: z.enum(SHAREABLE_TYPES),
    resourceId: id,
    /** Deliverables only: the version number to share (default: the latest). */
    revision: z.number().int().min(1).max(2_147_483_647).optional(),
    /** Who sees it: every client with access to the project (default) or only the named clients. */
    audience: z.enum(['all', 'named']).default('all'),
    membershipIds: z.array(id).max(50).optional(),
  })
  .refine(
    (v) =>
      (v.audience === 'named') === (v.membershipIds !== undefined && v.membershipIds.length > 0),
    {
      message: 'name at least one client for a named share, and none for an all-clients share',
      path: ['membershipIds'],
    },
  )
  .refine((v) => v.revision === undefined || v.resourceType === 'deliverable', {
    message: 'only a deliverable has revisions',
    path: ['revision'],
  });
export type ShareBody = z.output<typeof shareBody>;

export const requestApprovalBody = z.strictObject({ deliverableId: id });
export type RequestApprovalBody = z.output<typeof requestApprovalBody>;

export const clientDecisionBody = z.strictObject({
  decision: z.enum(['approve', 'reject', 'request_changes']),
  reason: z.string().trim().max(2000).optional(),
  /** The revision the client reviewed (what the portal showed). */
  resourceRevision: z.number().int().min(1).max(2_147_483_647),
});
export type ClientDecisionBody = z.output<typeof clientDecisionBody>;

/** A client's decision on a frozen content version: approve, or ask for changes (the comment is required then). */
export const contentDecisionBody = z
  .strictObject({
    decision: z.enum(['approve', 'request_changes']),
    reason: z.string().trim().max(2000).optional(),
    /** The post revision the request froze (what the portal showed). */
    resourceRevision: z.number().int().min(1).max(2_147_483_647),
  })
  .refine((v) => v.decision !== 'request_changes' || (v.reason ?? '').length > 0, {
    message: 'tell us what to change',
    path: ['reason'],
  });
export type ContentDecisionBody = z.output<typeof contentDecisionBody>;
