import { createGrant, memberAction, memberListQuery, updateMember } from '@plan/validation';
import { GrantsService } from '../../members/grants.service.js';
import { MembersService } from '../../members/members.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam('Membership id (uuid; use list_members or whoami to find it)');

/**
 * Members and their role grants. `DELETE /members/:id` deletes the membership (hard delete, excluded): suspending is
 * the reversible way to take someone's access away.
 */
export const MEMBERS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_members',
    module: 'members',
    kind: 'read',
    sensitive: false,
    permission: 'member.read',
    route: 'GET /members',
    description:
      'List the members of the organization (name, email, department, roles, status), searchable with q and filterable by status or department uuid. Gives membership ids.',
    input: routeInput({}, memberListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], memberListQuery);
      return svc(MembersService).list(actor, rest);
    },
  }),
  tool({
    name: 'get_member',
    module: 'members',
    kind: 'read',
    sensitive: false,
    permission: 'member.read',
    route: 'GET /members/:id',
    description:
      'Read one member of the organization: profile, department, status and role grants.',
    input: routeInput({ id }),
    run: (actor, args) => svc(MembersService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_member',
    module: 'members',
    kind: 'write',
    sensitive: true,
    permission: 'member.manage',
    route: 'PATCH /members/:id',
    description:
      "Move a member to another department (departmentId uuid, or null for none). Pass expectedUpdatedAt (the member's updatedAt from get_member).",
    input: routeInput({ id }, updateMember),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateMember);
      return svc(MembersService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'suspend_member',
    module: 'members',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'member.suspend',
    route: 'POST /members/:id/suspend',
    description:
      'Suspend a member: they lose access to the organization until reactivated (their data stays). Give an optional reason.',
    input: routeInput({ id }, memberAction),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], memberAction);
      return svc(MembersService).suspend(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'reactivate_member',
    module: 'members',
    kind: 'write',
    sensitive: true,
    permission: 'member.suspend',
    route: 'POST /members/:id/reactivate',
    description: 'Give a suspended member their access back. Give an optional reason.',
    input: routeInput({ id }, memberAction),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], memberAction);
      return svc(MembersService).reactivate(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_member_grants',
    module: 'members',
    kind: 'read',
    sensitive: false,
    permission: 'member.read',
    route: 'GET /memberships/:id/grants',
    description:
      'List the role grants of a member: which role they hold where (organization, workspace, department or project).',
    input: routeInput({ id }),
    run: (actor, args) => svc(GrantsService).list(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'grant_role',
    module: 'members',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'role.grant',
    alsoAccepts: ['client.manage_access'],
    route: 'POST /memberships/:id/grants',
    description:
      'Organization owners only. Give a member a role (roleId uuid from list_roles) at a scope: scopeType organization (no scopeId) or workspace, department or project with scopeId uuid.',
    input: routeInput({ id }, createGrant),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], createGrant);
      return svc(GrantsService).create(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'revoke_role_grant',
    module: 'members',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'role.grant',
    alsoAccepts: ['client.manage_access'],
    route: 'DELETE /memberships/:id/grants/:grantId',
    description:
      'Organization owners only. Take a role grant away from a member (the grant is revoked and kept in history). Find grantId with list_member_grants.',
    input: routeInput({ id, grantId: idParam('Role grant id (uuid; use list_member_grants)') }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['id', 'grantId']);
      await svc(GrantsService).revoke(actor, params.id!, params.grantId!);
      return { revoked: true };
    },
  }),
];
