import { createOrganization, transferOwnership, updateOrganization } from '@plan/validation';
import { OrganizationsService } from '../../organizations/organizations.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam('Organization id (uuid; whoami gives the current one)');

/** The organization itself: profile, settings, a new organization, ownership transfer. */
export const ORGANIZATIONS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_organization',
    module: 'organizations',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /organizations/:id',
    description:
      "The organization's basic profile: name, default language, time zone and updatedAt.",
    input: routeInput({ id }),
    run: (actor, args) => svc(OrganizationsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_organization',
    module: 'organizations',
    kind: 'write',
    sensitive: true,
    permission: 'org.manage',
    gate: 'org',
    route: 'PATCH /organizations/:id',
    description:
      "Rename the organization or change its default language (en, ar) or IANA time zone. Pass expectedUpdatedAt (the organization's updatedAt from get_organization).",
    input: routeInput({ id }, updateOrganization),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateOrganization);
      return svc(OrganizationsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'create_organization',
    module: 'organizations',
    kind: 'write',
    sensitive: true,
    permission: 'org.transfer_ownership',
    gate: 'org',
    route: 'POST /organizations',
    description:
      'Create a NEW, separate organization that the signed-in owner will own (name, optional language and time zone).',
    input: routeInput({}, createOrganization),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createOrganization);
      return svc(OrganizationsService).create(actor, rest);
    },
  }),
  tool({
    name: 'transfer_organization_ownership',
    module: 'organizations',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'org.transfer_ownership',
    gate: 'org',
    route: 'POST /organizations/:id/transfer-ownership',
    description:
      'Hand ownership of the organization to another member (successorMembershipId uuid); confirm must be the word TRANSFER. Optionally keep a role (demoteToRoleId).',
    input: routeInput({ id }, transferOwnership),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], transferOwnership);
      return svc(OrganizationsService).transferOwnership(actor, params.id!, rest);
    },
  }),
];
