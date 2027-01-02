import { z } from 'zod';
import { PortalAccessService } from '../../portal/portal-access.service.js';
import {
  grantBody,
  inviteClientBody,
  requestApprovalBody,
  shareBody,
} from '../../portal/portal.schemas.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const projectId = idParam('Project id (use list_projects to find it)');

// `expiresAt` stays an ISO string in the flat input; the route's schema turns it into a date in `run`.
const grantInput = z.object({
  ...grantBody.shape,
  expiresAt: z
    .string()
    .optional()
    .describe('When the access ends, ISO date-time with offset (must be in the future)'),
});

/** Staff side of the client portal: which clients may see a project and what is shared with them. */
export const PORTAL_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_project_client_access',
    module: 'portal',
    kind: 'read',
    sensitive: false,
    permission: 'client.manage_access',
    route: 'GET /projects/:projectId/client-access',
    description:
      'Show who on the client side can see a project (grants, pending invitations) and what is shared with them.',
    input: routeInput({ projectId }),
    run: (actor, args) => svc(PortalAccessService).overview(actor, args.projectId.toLowerCase()),
  }),
  tool({
    name: 'grant_project_client_access',
    module: 'portal',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'client.manage_access',
    route: 'POST /projects/:projectId/client-access/grants',
    description:
      'Give an existing client member (membershipId uuid) access to a project in the client portal; expiresAt optional.',
    input: routeInput({ projectId }, grantInput),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], grantBody);
      return svc(PortalAccessService).grant(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'invite_project_client',
    module: 'portal',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'client.manage_access',
    route: 'POST /projects/:projectId/client-access/invitations',
    description:
      'Invite a client by e-mail to see this project in the client portal; locale "en" or "ar" and expiresInDays optional.',
    input: routeInput({ projectId }, inviteClientBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], inviteClientBody);
      return svc(PortalAccessService).inviteClient(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'revoke_project_client_access',
    module: 'portal',
    kind: 'write',
    sensitive: true,
    permission: 'client.manage_access',
    route: 'DELETE /projects/:projectId/client-access/grants/:grantId',
    description:
      'Revoke a client grant on a project (the client loses portal access to it). grantId comes from get_project_client_access.',
    input: routeInput({ projectId, grantId: idParam('Client grant id') }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['projectId', 'grantId']);
      await svc(PortalAccessService).revoke(actor, params.projectId!, params.grantId!);
      return { revoked: true };
    },
  }),
  tool({
    name: 'share_with_project_clients',
    module: 'portal',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'client.manage_access',
    route: 'PUT /projects/:projectId/client-access/shares',
    description:
      'Share a project item (e.g. a deliverable) with all clients of the project or only named client memberships.',
    input: routeInput({ projectId }, shareBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], shareBody);
      return svc(PortalAccessService).share(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'unshare_from_project_clients',
    module: 'portal',
    kind: 'write',
    sensitive: true,
    permission: 'client.manage_access',
    route: 'DELETE /projects/:projectId/client-access/shares/:shareId',
    description:
      'Stop sharing an item with the clients of a project. shareId comes from get_project_client_access.',
    input: routeInput({ projectId, shareId: idParam('Client share id') }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['projectId', 'shareId']);
      await svc(PortalAccessService).unshare(actor, params.projectId!, params.shareId!);
      return { unshared: true };
    },
  }),
  tool({
    name: 'request_client_deliverable_approval',
    module: 'portal',
    kind: 'write',
    sensitive: false,
    permission: 'client.manage_access',
    route: 'POST /projects/:projectId/client-access/approvals',
    description:
      'Ask the clients of a project to approve a deliverable (deliverableId uuid) in the client portal.',
    input: routeInput({ projectId }, requestApprovalBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], requestApprovalBody);
      return svc(PortalAccessService).requestApproval(actor, params.projectId!, rest);
    },
  }),
];
