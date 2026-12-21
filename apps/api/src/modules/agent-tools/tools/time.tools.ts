import {
  correctEntryBody,
  listEntriesQuery,
  startTimerBody,
  stopTimerBody,
  voidEntryBody,
} from '../../time/time.schemas.js';
import { TimeService } from '../../time/time.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const entryId = idParam('Time entry id (use list_time_entries to find it)');

/** The caller's own time tracking: timer, entries, corrections. (Manual logging is `log_time` in core.) */
export const TIME_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_running_timer',
    module: 'time',
    kind: 'read',
    sensitive: false,
    permission: 'timesheet.log',
    route: 'GET /time/current',
    description: 'The timer you have running now, if any (null when none).',
    input: routeInput({}),
    run: (actor) => svc(TimeService).current(actor),
  }),
  tool({
    name: 'start_timer',
    module: 'time',
    kind: 'write',
    sensitive: false,
    permission: 'timesheet.log',
    route: 'POST /time/start',
    description:
      'Start a timer on a task (taskId) or a project (projectId), with an optional note and IANA timeZone (e.g. "Africa/Cairo").',
    input: routeInput({}, startTimerBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], startTimerBody);
      return svc(TimeService).start(actor, rest);
    },
  }),
  tool({
    name: 'stop_timer',
    module: 'time',
    kind: 'write',
    sensitive: false,
    permission: 'timesheet.log',
    route: 'POST /time/stop',
    description: 'Stop your running timer (or the one with entryId), optionally setting its note.',
    input: routeInput({}, stopTimerBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], stopTimerBody);
      return svc(TimeService).stop(actor, rest);
    },
  }),
  tool({
    name: 'list_time_entries',
    module: 'time',
    kind: 'read',
    sensitive: false,
    permission: 'timesheet.log',
    route: 'GET /time/entries',
    description:
      'List your own time entries, optionally from / to (YYYY-MM-DD) and for one projectId or taskId.',
    input: routeInput({}, listEntriesQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listEntriesQuery);
      return svc(TimeService).list(actor, rest);
    },
  }),
  tool({
    name: 'get_time_entry',
    module: 'time',
    kind: 'read',
    sensitive: false,
    permission: 'timesheet.log',
    route: 'GET /time/entries/:id',
    description: 'Read one of your time entries with its corrections and version.',
    input: routeInput({ id: entryId }),
    run: (actor, args) => svc(TimeService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'correct_time_entry',
    module: 'time',
    kind: 'write',
    sensitive: false,
    permission: 'timesheet.log',
    route: 'PATCH /time/entries/:id',
    description:
      'Correct one of your time entries (task, project, note, times, durationMinutes, workDate YYYY-MM-DD) with a reason. Pass expectedVersion from get_time_entry.',
    input: routeInput({ id: entryId }, correctEntryBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], correctEntryBody);
      return svc(TimeService).correct(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'void_time_entry',
    module: 'time',
    kind: 'write',
    sensitive: true,
    permission: 'timesheet.log',
    route: 'POST /time/entries/:id/void',
    description:
      'Cancel one of your time entries (it stays in the history as void) with a reason. Pass expectedVersion from get_time_entry.',
    input: routeInput({ id: entryId }, voidEntryBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], voidEntryBody);
      return svc(TimeService).voidEntry(actor, params.id!, rest);
    },
  }),
];
