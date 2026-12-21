import {
  createExportBody,
  createScheduleBody,
  runReportQuery,
  updateScheduleBody,
} from '../../reports/reports.schemas.js';
import { ReportsService } from '../../reports/reports.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const exportId = idParam('Report export id (uuid; use list_report_exports to find it)');
const scheduleId = idParam('Report schedule id (uuid; use list_report_schedules to find it)');

/** Reports: report types, running a report, CSV exports (metadata + signed link) and scheduled reports. */
export const REPORTS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_report_types',
    module: 'reports',
    kind: 'read',
    sensitive: false,
    permission: 'report.read',
    route: 'GET /reports/types',
    description:
      'List the available report types and the filters each accepts. Use it before run_report, export_report or create_report_schedule.',
    input: routeInput({}),
    run: async () => ({ items: svc(ReportsService).types() }),
  }),
  tool({
    name: 'run_report',
    module: 'reports',
    kind: 'read',
    sensitive: false,
    permission: 'report.read',
    route: 'GET /reports/run',
    description:
      'Run one report (type from list_report_types) for a period (from/to as YYYY-MM-DD, default last 30 days), optionally filtered by workspace, department, project or brand uuid.',
    input: routeInput({}, runReportQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], runReportQuery);
      return svc(ReportsService).run(actor, rest);
    },
  }),
  tool({
    name: 'export_report',
    module: 'reports',
    kind: 'write',
    sensitive: false,
    permission: 'report.export',
    route: 'POST /reports/exports',
    description:
      'Start a CSV export of a report (same type and filters as run_report). It runs in the background: poll get_report_export, then get_report_download_link.',
    input: routeInput({}, createExportBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createExportBody);
      return svc(ReportsService).createExport(actor, rest);
    },
  }),
  tool({
    name: 'list_report_exports',
    module: 'reports',
    kind: 'read',
    sensitive: false,
    permission: 'report.export',
    route: 'GET /reports/exports',
    description: "List the user's recent report exports with their status.",
    input: routeInput({}),
    run: (actor) => svc(ReportsService).listExports(actor),
  }),
  tool({
    name: 'get_report_export',
    module: 'reports',
    kind: 'read',
    sensitive: false,
    permission: 'report.export',
    route: 'GET /reports/exports/:id',
    description: 'Read the status of one report export (queued, running, completed, failed).',
    input: routeInput({ id: exportId }),
    run: (actor, args) => svc(ReportsService).getExport(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'get_report_download_link',
    module: 'reports',
    kind: 'read',
    sensitive: false,
    permission: 'report.export',
    route: 'GET /reports/exports/:id/download',
    description:
      'Get a short-lived signed download link (url, expiry, file name, size) for a completed report export.',
    input: routeInput({ id: exportId }),
    run: (actor, args) => svc(ReportsService).download(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'create_report_schedule',
    module: 'reports',
    kind: 'write',
    sensitive: false,
    permission: 'report.export',
    route: 'POST /reports/schedules',
    description:
      'Email a report on a schedule: name, type, a relative window, cadence (daily; weekly with weekday 1-7; monthly with dayOfMonth 1-28), hour 0-23 and recipient membership uuids.',
    input: routeInput({}, createScheduleBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createScheduleBody);
      return svc(ReportsService).createSchedule(actor, rest);
    },
  }),
  tool({
    name: 'list_report_schedules',
    module: 'reports',
    kind: 'read',
    sensitive: false,
    permission: 'report.export',
    route: 'GET /reports/schedules',
    description: 'List the scheduled reports the user can manage.',
    input: routeInput({}),
    run: (actor) => svc(ReportsService).listSchedules(actor),
  }),
  tool({
    name: 'update_report_schedule',
    module: 'reports',
    kind: 'write',
    sensitive: false,
    permission: 'report.export',
    route: 'PATCH /reports/schedules/:id',
    description:
      'Change a scheduled report: name, active (false pauses it), recipients, cadence, hour, weekday or dayOfMonth.',
    input: routeInput({ id: scheduleId }, updateScheduleBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateScheduleBody);
      return svc(ReportsService).updateSchedule(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_report_schedule_runs',
    module: 'reports',
    kind: 'read',
    sensitive: false,
    permission: 'report.export',
    route: 'GET /reports/schedules/:id/runs',
    description: 'The recent runs of one scheduled report and whether each was delivered.',
    input: routeInput({ id: scheduleId }),
    run: (actor, args) => svc(ReportsService).scheduleRuns(actor, args.id.toLowerCase()),
  }),
];
