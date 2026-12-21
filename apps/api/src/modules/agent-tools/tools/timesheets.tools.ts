import {
  exportQuery,
  listMineQuery,
  periodDateParam,
  reopenBody,
  reviewQuery,
  settingsBody,
  submitBody,
  withdrawBody,
} from '../../timesheets/timesheets.schemas.js';
import { TimesheetsService } from '../../timesheets/timesheets.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const sheetId = idParam('Timesheet id (use list_my_timesheets or review_timesheets to find it)');
const periodDate = periodDateParam.describe('Any day (YYYY-MM-DD) inside the period');

/** Timesheets: my periods, submission, the review list, corrections, the export and the period setting. */
export const TIMESHEETS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_timesheet_settings',
    module: 'timesheets',
    kind: 'read',
    sensitive: false,
    permission: 'timesheet.log',
    alsoAccepts: ['timesheet.submit', 'timesheet.read', 'timesheet.approve', 'admin.settings'],
    route: 'GET /timesheets/settings',
    description: 'The timesheet period of the organization (weekly, every two weeks or monthly).',
    input: routeInput({}),
    run: (actor) => svc(TimesheetsService).getSettings(actor),
  }),
  tool({
    name: 'update_timesheet_settings',
    module: 'timesheets',
    kind: 'write',
    sensitive: true,
    permission: 'admin.settings',
    route: 'PUT /timesheets/settings',
    description: 'Change the timesheet period of the organization (an organization setting).',
    input: routeInput({}, settingsBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], settingsBody);
      return svc(TimesheetsService).setSettings(actor, rest.period);
    },
  }),
  tool({
    name: 'list_my_timesheets',
    module: 'timesheets',
    kind: 'read',
    sensitive: false,
    permission: 'timesheet.log',
    alsoAccepts: ['timesheet.submit'],
    route: 'GET /timesheets/mine',
    description:
      'List your own timesheets with their status and totals, optionally from / to (YYYY-MM-DD).',
    input: routeInput({}, listMineQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listMineQuery);
      return svc(TimesheetsService).listMine(actor, rest);
    },
  }),
  tool({
    name: 'get_my_timesheet_period',
    module: 'timesheets',
    kind: 'read',
    sensitive: false,
    permission: 'timesheet.log',
    alsoAccepts: ['timesheet.submit'],
    route: 'GET /timesheets/period/:date',
    description:
      'Your timesheet for the period containing a date (YYYY-MM-DD): days, entries, totals and status.',
    input: routeInput({ date: periodDate }),
    run: (actor, args) => svc(TimesheetsService).period(actor, args.date),
  }),
  tool({
    name: 'submit_timesheet',
    module: 'timesheets',
    kind: 'write',
    sensitive: false,
    permission: 'timesheet.submit',
    route: 'POST /timesheets/period/:date/submit',
    description:
      'Submit your timesheet of the period containing a date (YYYY-MM-DD) for approval, optionally with a templateKey.',
    input: routeInput({ date: periodDate }, submitBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['date'], submitBody);
      return svc(TimesheetsService).submit(actor, params.date!, rest);
    },
  }),
  tool({
    name: 'export_timesheets',
    module: 'timesheets',
    kind: 'read',
    sensitive: false,
    permission: 'timesheet.export',
    route: 'GET /timesheets/export',
    description:
      'Export timesheet lines between from and to (YYYY-MM-DD), optionally for one membershipId, as CSV text.',
    input: routeInput({}, exportQuery),
    run: async (actor, args) => {
      const { rest } = splitArgs(args, [], exportQuery);
      const { csv } = await svc(TimesheetsService).exportCsv(actor, rest);
      return { fileName: `timesheets-${rest.from}-${rest.to}.csv`, csv };
    },
  }),
  tool({
    name: 'review_timesheets',
    module: 'timesheets',
    kind: 'read',
    sensitive: false,
    permission: 'timesheet.read',
    alsoAccepts: ['timesheet.approve'],
    route: 'GET /timesheets',
    description:
      'The timesheets of the people you oversee, optionally by status, membershipId and from / to (YYYY-MM-DD).',
    input: routeInput({}, reviewQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], reviewQuery);
      return svc(TimesheetsService).review(actor, rest);
    },
  }),
  tool({
    name: 'get_timesheet',
    module: 'timesheets',
    kind: 'read',
    sensitive: false,
    permission: 'timesheet.log',
    alsoAccepts: ['timesheet.submit', 'timesheet.read', 'timesheet.approve'],
    route: 'GET /timesheets/:id',
    description: 'Read one timesheet with its entries, totals, status, history and version.',
    input: routeInput({ id: sheetId }),
    run: (actor, args) => svc(TimesheetsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'withdraw_timesheet',
    module: 'timesheets',
    kind: 'write',
    sensitive: false,
    permission: 'timesheet.submit',
    route: 'POST /timesheets/:id/withdraw',
    description: 'Withdraw your submitted timesheet to edit it again, with an optional reason.',
    input: routeInput({ id: sheetId }, withdrawBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], withdrawBody);
      return svc(TimesheetsService).withdraw(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'reopen_timesheet',
    module: 'timesheets',
    kind: 'write',
    sensitive: false,
    permission: 'timesheet.approve',
    route: 'POST /timesheets/:id/reopen',
    description:
      'Reopen an approved timesheet for correction, with a reason (kept in the history). expectedVersion from get_timesheet is optional.',
    input: routeInput({ id: sheetId }, reopenBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], reopenBody);
      return svc(TimesheetsService).reopen(actor, params.id!, rest);
    },
  }),
];
