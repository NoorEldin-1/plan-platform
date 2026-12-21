import { myDocumentsQuery, myGoalsQuery, myProjectsQuery } from '../../my-work/my-work.schemas.js';
import { MyWorkService } from '../../my-work/my-work.service.js';
import { routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/** The signed-in person's own work. (`list_my_tasks` is in core.) */
export const MY_WORK_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_my_projects',
    module: 'my-work',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /me/projects',
    description:
      'The projects you are a member of or manage. A quick way to find project ids for the other tools.',
    input: routeInput({}, myProjectsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], myProjectsQuery);
      return svc(MyWorkService).projects(actor, rest);
    },
  }),
  tool({
    name: 'list_my_goals',
    module: 'my-work',
    kind: 'read',
    sensitive: false,
    permission: 'goal.read',
    route: 'GET /me/goals',
    description: 'The goals you own or contribute to, with their progress.',
    input: routeInput({}, myGoalsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], myGoalsQuery);
      return svc(MyWorkService).goalsOf(actor, rest);
    },
  }),
  tool({
    name: 'list_my_documents',
    module: 'my-work',
    kind: 'read',
    sensitive: false,
    permission: 'knowledge.read',
    route: 'GET /me/documents',
    description: 'The knowledge pages you wrote or recently worked on.',
    input: routeInput({}, myDocumentsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], myDocumentsQuery);
      return svc(MyWorkService).documents(actor, rest);
    },
  }),
];
