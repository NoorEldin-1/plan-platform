import { SupportAccessService } from '../../support-access/support-access.service.js';
import { idParam, routeInput, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam('Support access grant id (uuid; use list_support_access_grants)');

/**
 * Support access by platform operators. Approving a request is excluded (it needs a fresh MFA step-up and lets an
 * outsider in, so a person does it in the app); seeing, denying and revoking are tools so access can be cut quickly.
 */
export const SUPPORT_ACCESS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_active_support_access',
    module: 'support-access',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /support-access/active',
    description:
      'Whether platform support currently has access to this organization, until when and with what scope.',
    input: routeInput({}),
    run: (actor) => svc(SupportAccessService).active(actor),
  }),
  tool({
    name: 'list_support_access_grants',
    module: 'support-access',
    kind: 'read',
    sensitive: false,
    permission: 'support_access.manage',
    gate: 'org',
    route: 'GET /support-access/grants',
    description:
      'For owners: the support access requests and grants of the organization (pending, active, denied, revoked, expired).',
    input: routeInput({}),
    run: (actor) => svc(SupportAccessService).list(actor),
  }),
  tool({
    name: 'deny_support_access',
    module: 'support-access',
    kind: 'write',
    sensitive: true,
    permission: 'support_access.manage',
    gate: 'org',
    route: 'POST /support-access/grants/:id/deny',
    description: 'Refuse a pending support access request from the platform operators.',
    input: routeInput({ id }),
    run: (actor, args) => svc(SupportAccessService).deny(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'revoke_support_access',
    module: 'support-access',
    kind: 'write',
    sensitive: true,
    permission: 'support_access.manage',
    gate: 'org',
    route: 'POST /support-access/grants/:id/revoke',
    description: 'End an active support access grant now, before it expires.',
    input: routeInput({ id }),
    run: (actor, args) => svc(SupportAccessService).revoke(actor, args.id.toLowerCase()),
  }),
];
