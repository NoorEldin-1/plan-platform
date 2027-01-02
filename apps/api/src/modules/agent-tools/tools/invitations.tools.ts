import type { PrismaClient } from '@plan/database';
import { DB } from '../../../database/database.module.js';
import {
  createInvitationSchema,
  listInvitationsSchema,
} from '../../invitations/invitations.schemas.js';
import { InvitationsService, type InviterActor } from '../../invitations/invitations.service.js';
import type { Actor } from '../../organizations/actor.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const orgId = idParam(
  'Organization id (uuid). Optional: defaults to the organization this connection acts in (whoami).',
).optional();
const id = idParam('Invitation id (uuid; use list_invitations)');

/** The controller's `CurrentInviter`: the acting membership plus the inviter's display name (used in the e-mail). */
async function inviter(actor: Actor): Promise<InviterActor> {
  const user = await svc<PrismaClient>(DB).user.findUniqueOrThrow({
    where: { id: actor.userId },
    select: { displayName: true },
  });
  return { ...actor, displayName: user.displayName };
}

const org = (actor: Actor, value: unknown): string =>
  typeof value === 'string' ? value.toLowerCase() : actor.organizationId;

/**
 * Invitations. The routes skip the static permission guard on purpose: `member.invite` is checked by the service AT
 * THE SCOPE the invitee lands in (plus `canGrant` for the role), so `permission` is null here too.
 */
export const INVITATIONS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'invite_member',
    module: 'invitations',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: null,
    route: 'POST /organizations/:orgId/invitations',
    description:
      'Invite someone by e-mail with a role (roleId uuid from list_roles), optionally limited to a workspace or department scope ({type, id}). They get an e-mail link.',
    input: routeInput({ orgId }, createInvitationSchema),
    run: async (actor, args) => {
      const { params, rest } = splitArgs(args, ['orgId'], createInvitationSchema);
      const a = await inviter(actor);
      const o = org(actor, params.orgId);
      const service = svc(InvitationsService);
      service.assertMayInvite(a, o);
      return service.create(a, o, rest);
    },
  }),
  tool({
    name: 'get_invitation_policy',
    module: 'invitations',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /organizations/:orgId/invitations/policy',
    description:
      'Whether this organization allows inviting guests and clients (check it before inviting someone with a client role).',
    input: routeInput({ orgId }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['orgId']);
      return svc(InvitationsService).policy(await inviter(actor), org(actor, params.orgId));
    },
  }),
  tool({
    name: 'list_invitations',
    module: 'invitations',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /organizations/:orgId/invitations',
    description:
      'List the invitations the user may manage, by status (pending, accepted, revoked, expired, all) with limit/offset paging.',
    input: routeInput({ orgId }, listInvitationsSchema),
    run: async (actor, args) => {
      const { params, rest } = splitArgs(args, ['orgId'], listInvitationsSchema);
      const a = await inviter(actor);
      const o = org(actor, params.orgId);
      const service = svc(InvitationsService);
      service.assertMayInvite(a, o);
      return service.list(a, o, rest);
    },
  }),
  tool({
    name: 'revoke_invitation',
    module: 'invitations',
    kind: 'write',
    sensitive: true,
    permission: null,
    route: 'POST /organizations/:orgId/invitations/:id/revoke',
    description: 'Cancel a pending invitation so its link no longer works.',
    input: routeInput({ orgId, id }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['orgId', 'id']);
      return svc(InvitationsService).revoke(
        await inviter(actor),
        org(actor, params.orgId),
        params.id!,
      );
    },
  }),
  tool({
    name: 'resend_invitation',
    module: 'invitations',
    kind: 'write',
    sensitive: true,
    permission: null,
    route: 'POST /organizations/:orgId/invitations/:id/resend',
    description:
      'Send a pending or expired invitation again with a new link (the old link stops working) and a fresh expiry.',
    input: routeInput({ orgId, id }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['orgId', 'id']);
      return svc(InvitationsService).resend(
        await inviter(actor),
        org(actor, params.orgId),
        params.id!,
      );
    },
  }),
];
