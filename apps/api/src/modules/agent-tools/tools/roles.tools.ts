import { createRole, updateRole } from '@plan/validation';
import { RolesService } from '../../roles/roles.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam('Role id (uuid; use list_roles)');
const readers = ['role.grant', 'member.invite', 'member.read'] as const;

/** Roles and the permission catalog. Deleting a role is a hard delete (excluded). */
export const ROLES_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_permissions',
    module: 'roles',
    kind: 'read',
    sensitive: false,
    permission: 'role.manage',
    alsoAccepts: ['role.grant'],
    route: 'GET /permissions',
    description:
      'The catalog of every permission key (e.g. task.create) with its meaning. Use it to build or explain a role.',
    input: routeInput({}),
    run: async () => ({ items: svc(RolesService).catalog() }),
  }),
  tool({
    name: 'list_roles',
    module: 'roles',
    kind: 'read',
    sensitive: false,
    permission: 'role.manage',
    alsoAccepts: readers,
    route: 'GET /roles',
    description:
      'List the roles of the organization (system and custom) with their permissions. Gives the role ids needed to invite or grant.',
    input: routeInput({}),
    run: async (actor) => ({ items: await svc(RolesService).list(actor) }),
  }),
  tool({
    name: 'get_role',
    module: 'roles',
    kind: 'read',
    sensitive: false,
    permission: 'role.manage',
    alsoAccepts: readers,
    route: 'GET /roles/:id',
    description: 'Read one role: its name, permissions and whether it is a system role.',
    input: routeInput({ id }),
    run: (actor, args) => svc(RolesService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'create_role',
    module: 'roles',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'role.manage',
    gate: 'org',
    route: 'POST /roles',
    description:
      'Create a custom role: a name and a list of permission keys (see list_permissions). You can only include permissions you hold.',
    input: routeInput({}, createRole),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createRole);
      return svc(RolesService).create(actor, rest);
    },
  }),
  tool({
    name: 'update_role',
    module: 'roles',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'role.manage',
    gate: 'org',
    route: 'PATCH /roles/:id',
    description:
      "Rename a custom role or replace its permission keys (it changes access for everyone holding it). Pass expectedUpdatedAt (the role's updatedAt).",
    input: routeInput({ id }, updateRole),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateRole);
      return svc(RolesService).update(actor, params.id!, rest);
    },
  }),
];
