import { createTeam, listQuery, updateTeam, uuid } from '@plan/validation';
import { TeamsService } from '../../teams/teams.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/** The controller's own query schema (`teams.controller.ts`). */
const teamListQuery = listQuery.extend({ departmentId: uuid.optional() });
const id = idParam('Team id (uuid; use list_teams)');

/** Teams. Deleting a team is a hard delete (excluded). */
export const TEAMS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_teams',
    module: 'teams',
    kind: 'read',
    sensitive: false,
    permission: 'team.manage',
    alsoAccepts: ['member.read'],
    route: 'GET /teams',
    description:
      'List the teams of the organization, searchable with q and filterable by department uuid (cursor paging).',
    input: routeInput({}, teamListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], teamListQuery);
      return svc(TeamsService).list(actor, rest);
    },
  }),
  tool({
    name: 'get_team',
    module: 'teams',
    kind: 'read',
    sensitive: false,
    permission: 'team.manage',
    alsoAccepts: ['member.read'],
    route: 'GET /teams/:id',
    description: 'Read one team: its name, department and updatedAt.',
    input: routeInput({ id }),
    run: (actor, args) => svc(TeamsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'create_team',
    module: 'teams',
    kind: 'write',
    sensitive: false,
    permission: 'team.manage',
    route: 'POST /teams',
    description: 'Create a team with a name, optionally inside a department (departmentId uuid).',
    input: routeInput({}, createTeam),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createTeam);
      return svc(TeamsService).create(actor, rest);
    },
  }),
  tool({
    name: 'update_team',
    module: 'teams',
    kind: 'write',
    sensitive: true,
    permission: 'team.manage',
    route: 'PATCH /teams/:id',
    description:
      "Rename a team or move it to another department. Pass expectedUpdatedAt (the team's updatedAt from get_team).",
    input: routeInput({ id }, updateTeam),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateTeam);
      return svc(TeamsService).update(actor, params.id!, rest);
    },
  }),
];
