import { blockersQuery, flagBlockerBody } from '../../blockers/blockers.schemas.js';
import { BlockersService } from '../../blockers/blockers.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/** Blockers: flag one on a task, and see the blocked tasks to act on. */
export const BLOCKERS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_blockers',
    module: 'blockers',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    gate: 'task',
    route: 'GET /blockers',
    description:
      'The tasks blocked right now: scope "mine" (assigned to me) or "team" (projects I plan, default), with the reason and who can unblock.',
    input: routeInput({}, blockersQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], blockersQuery);
      return svc(BlockersService).list(actor, rest);
    },
  }),
  tool({
    name: 'flag_blocker',
    module: 'blockers',
    kind: 'write',
    sensitive: false,
    permission: 'task.transition',
    gate: 'task',
    route: 'POST /tasks/:id/blockers',
    description:
      'Mark a task as blocked: reason, impact (low, medium, high), optional unblockerMembershipId (uuid). Pass expectedVersion from get_task.',
    input: routeInput({ id: idParam('Task id (use list_tasks or search)') }, flagBlockerBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], flagBlockerBody);
      return svc(BlockersService).flag(actor, params.id!, rest);
    },
  }),
];
