import {
  checkInBody,
  createKeyResultBody,
  createObjectiveBody,
  objectiveListQuery,
  updateKeyResultBody,
  updateObjectiveBody,
} from '../../goals/goals.schemas.js';
import { GoalsService } from '../../goals/goals.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const objectiveId = idParam('Objective id (uuid; use list_objectives to find it)');
const keyResultId = idParam('Key result id (uuid; get_objective lists its key results)');

/** Goals / OKRs: objectives, key results and check-ins. */
export const GOALS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_objectives',
    module: 'goals',
    kind: 'read',
    sensitive: false,
    permission: 'goal.read',
    route: 'GET /goals/objectives',
    description:
      'List goals (OKR objectives) with their progress, pace against the calendar (on_track, behind, late, done) and linked projects, filtered by status, department (uuid) or a text query q.',
    input: routeInput({}, objectiveListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], objectiveListQuery);
      return svc(GoalsService).list(actor, rest);
    },
  }),
  tool({
    name: 'create_objective',
    module: 'goals',
    kind: 'write',
    sensitive: false,
    permission: 'goal.manage',
    route: 'POST /goals/objectives',
    description:
      'Create a goal (OKR objective) with a title and a period (periodStart and periodEnd as YYYY-MM-DD); owner, department and parent are optional uuids, and projectIds links the projects that deliver it (progress then follows their tasks until key results exist).',
    input: routeInput({}, createObjectiveBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createObjectiveBody);
      return svc(GoalsService).create(actor, rest);
    },
  }),
  tool({
    name: 'get_objective',
    module: 'goals',
    kind: 'read',
    sensitive: false,
    permission: 'goal.read',
    route: 'GET /goals/objectives/:id',
    description: 'Read one goal (OKR objective) with its key results, progress and version.',
    input: routeInput({ id: objectiveId }),
    run: (actor, args) => svc(GoalsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_objective',
    module: 'goals',
    kind: 'write',
    sensitive: false,
    permission: 'goal.manage',
    route: 'PATCH /goals/objectives/:id',
    description:
      'Edit a goal (title, description, owner, period as YYYY-MM-DD, status draft/active/closed). Pass expectedVersion from get_objective.',
    input: routeInput({ id: objectiveId }, updateObjectiveBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateObjectiveBody);
      return svc(GoalsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'add_key_result',
    module: 'goals',
    kind: 'write',
    sensitive: false,
    permission: 'goal.manage',
    route: 'POST /goals/objectives/:id/key-results',
    description:
      'Add a measurable key result to a goal: title, targetValue, optional startValue and unit (number, percent or currency).',
    input: routeInput({ id: objectiveId }, createKeyResultBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], createKeyResultBody);
      return svc(GoalsService).addKeyResult(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'update_key_result',
    module: 'goals',
    kind: 'write',
    sensitive: false,
    permission: 'goal.manage',
    route: 'PATCH /goals/key-results/:id',
    description:
      'Edit a key result (title, target value, owner). Pass expectedVersion from get_objective.',
    input: routeInput({ id: keyResultId }, updateKeyResultBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateKeyResultBody);
      return svc(GoalsService).updateKeyResult(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'check_in_key_result',
    module: 'goals',
    kind: 'write',
    sensitive: false,
    permission: 'goal.read',
    alsoAccepts: ['goal.manage'],
    route: 'POST /goals/key-results/:id/check-ins',
    description:
      'Record progress on a key result: the current value, a confidence (on_track, at_risk, off_track) and an optional note.',
    input: routeInput({ id: keyResultId }, checkInBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], checkInBody);
      return svc(GoalsService).checkIn(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_key_result_check_ins',
    module: 'goals',
    kind: 'read',
    sensitive: false,
    permission: 'goal.read',
    route: 'GET /goals/key-results/:id/check-ins',
    description: 'The progress history (check-ins) of one key result, newest first.',
    input: routeInput({ id: keyResultId }),
    run: (actor, args) => svc(GoalsService).listCheckIns(actor, args.id.toLowerCase()),
  }),
];
