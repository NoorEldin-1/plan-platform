import { dayQuery, saveReportBody } from '../../daily-reports/daily-reports.schemas.js';
import { DailyReportsService } from '../../daily-reports/daily-reports.service.js';
import { routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/** Daily reports: the caller's own, and the team view of a manager. */
export const DAILY_REPORTS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_my_daily_report',
    module: 'daily-reports',
    kind: 'read',
    sensitive: false,
    permission: 'daily_report.submit',
    route: 'GET /daily-reports/mine',
    description:
      'Your daily report for a date (YYYY-MM-DD, default today), with the tasks you worked on.',
    input: routeInput({}, dayQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], dayQuery);
      return svc(DailyReportsService).mine(actor, rest);
    },
  }),
  tool({
    name: 'save_my_daily_report',
    module: 'daily-reports',
    kind: 'write',
    sensitive: false,
    permission: 'daily_report.submit',
    route: 'PUT /daily-reports/mine',
    description:
      'Write or update your daily report for a date (YYYY-MM-DD, default today; only the last few days can be edited).',
    input: routeInput({}, saveReportBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], saveReportBody);
      return svc(DailyReportsService).save(actor, rest);
    },
  }),
  tool({
    name: 'get_team_daily_reports',
    module: 'daily-reports',
    kind: 'read',
    sensitive: false,
    permission: 'daily_report.read',
    route: 'GET /daily-reports/team',
    description:
      'The daily reports of the people you oversee for a date (YYYY-MM-DD, default today), including who has not written one.',
    input: routeInput({}, dayQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], dayQuery);
      return svc(DailyReportsService).team(actor, rest);
    },
  }),
];
