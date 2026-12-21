import { z } from 'zod';
import {
  DRILLDOWN_METRICS,
  drilldownQuery,
  executiveQuery,
} from '../../dashboards/dashboards.schemas.js';
import { DashboardsService } from '../../dashboards/dashboards.service.js';
import { routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/** Executive dashboard and its drill-downs. */
export const DASHBOARDS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_executive_dashboard',
    module: 'dashboards',
    kind: 'read',
    sensitive: false,
    permission: 'report.read',
    route: 'GET /dashboards/executive',
    description:
      'The executive dashboard: project, task, milestone, approval and budget headline figures for a period (from/to YYYY-MM-DD), optionally for one workspace, department or project uuid.',
    input: routeInput({}, executiveQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], executiveQuery);
      return svc(DashboardsService).executive(actor, rest);
    },
  }),
  tool({
    name: 'get_dashboard_drilldown',
    module: 'dashboards',
    kind: 'read',
    sensitive: false,
    permission: 'report.read',
    route: 'GET /dashboards/executive/drilldown/:metric',
    description:
      'The records behind one executive dashboard figure (for example overdue-tasks or at-risk-projects), with the same filters as get_executive_dashboard.',
    input: routeInput(
      { metric: z.enum(DRILLDOWN_METRICS).describe('Which dashboard figure to open') },
      drilldownQuery,
    ),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['metric'], drilldownQuery);
      return svc(DashboardsService).drilldown(
        actor,
        params.metric as (typeof DRILLDOWN_METRICS)[number],
        rest,
      );
    },
  }),
];
