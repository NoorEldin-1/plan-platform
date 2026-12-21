import {
  closeSprintBody,
  createSprintBody,
  moveTaskBody,
  startSprintBody,
  storyPointsBody,
  updateSprintBody,
} from '../../sprints/sprints.schemas.js';
import { SprintsService } from '../../sprints/sprints.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const projectId = idParam('Project id (use search or list_my_projects to find it)');
const sprintId = idParam('Sprint id (use list_sprints to find it)');

/** Sprints and the backlog of a project, and story points. */
export const SPRINTS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_sprints',
    module: 'sprints',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /projects/:projectId/sprints',
    description:
      'List the sprints of a project (planned, active and closed) with their dates and goals.',
    input: routeInput({ projectId }),
    run: (actor, args) => svc(SprintsService).list(actor, args.projectId.toLowerCase()),
  }),
  tool({
    name: 'create_sprint',
    module: 'sprints',
    kind: 'write',
    sensitive: false,
    permission: 'task.assign',
    route: 'POST /projects/:projectId/sprints',
    description:
      'Plan a sprint in a project: name, startDate and endDate (YYYY-MM-DD), optional goal.',
    input: routeInput({ projectId }, createSprintBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], createSprintBody);
      return svc(SprintsService).create(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'get_sprint',
    module: 'sprints',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /sprints/:id',
    description: 'Read one sprint with its tasks, points and version.',
    input: routeInput({ id: sprintId }),
    run: (actor, args) => svc(SprintsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_sprint',
    module: 'sprints',
    kind: 'write',
    sensitive: false,
    permission: 'task.assign',
    route: 'PATCH /sprints/:id',
    description:
      'Edit a sprint (name, goal, startDate / endDate as YYYY-MM-DD). Pass expectedVersion from get_sprint.',
    input: routeInput({ id: sprintId }, updateSprintBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateSprintBody);
      return svc(SprintsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'start_sprint',
    module: 'sprints',
    kind: 'write',
    sensitive: false,
    permission: 'task.assign',
    route: 'POST /sprints/:id/start',
    description: 'Start a planned sprint. Pass expectedVersion from get_sprint.',
    input: routeInput({ id: sprintId }, startSprintBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], startSprintBody);
      return svc(SprintsService).start(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'close_sprint',
    module: 'sprints',
    kind: 'write',
    sensitive: true,
    permission: 'task.assign',
    route: 'POST /sprints/:id/close',
    description:
      'Close the active sprint; unfinished tasks move to moveTo: { type "backlog" } or { type "sprint", sprintId }. Pass expectedVersion from get_sprint.',
    input: routeInput({ id: sprintId }, closeSprintBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], closeSprintBody);
      return svc(SprintsService).close(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'get_backlog',
    module: 'sprints',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /projects/:projectId/backlog',
    description: 'The backlog of a project: the tasks not planned in any sprint, in order.',
    input: routeInput({ projectId }),
    run: (actor, args) => svc(SprintsService).backlog(actor, args.projectId.toLowerCase()),
  }),
  tool({
    name: 'move_backlog_task',
    module: 'sprints',
    kind: 'write',
    sensitive: false,
    permission: 'task.assign',
    route: 'POST /projects/:projectId/backlog/move',
    description:
      'Plan or reorder a task: sprintId (null = backlog) and afterTaskId (null = first). Pass taskId and its expectedVersion from get_task.',
    input: routeInput({ projectId }, moveTaskBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], moveTaskBody);
      return svc(SprintsService).moveTask(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'set_story_points',
    module: 'sprints',
    kind: 'write',
    sensitive: false,
    permission: 'task.update',
    gate: 'task',
    route: 'PUT /tasks/:id/story-points',
    description:
      'Set the story points of a task (1 to 21, or null to clear). Pass expectedVersion from get_task.',
    input: routeInput({ id: idParam('Task id') }, storyPointsBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], storyPointsBody);
      return svc(SprintsService).setStoryPoints(
        actor,
        params.id!,
        rest.expectedVersion,
        rest.storyPoints,
      );
    },
  }),
];
