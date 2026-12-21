import { resetProjectHealthOverrideQuery, setProjectHealthOverride } from '@plan/validation';
import { ProjectHealthService } from '../../project-health/project-health.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const projectId = idParam('Project id (uuid; use list_projects or search to find it)');

/** Project health and its manual override. */
export const PROJECT_HEALTH_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_project_health',
    module: 'project-health',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /projects/:projectId/health',
    description:
      'The health of a project (on track, at risk, off track), the signals behind it and any manual override.',
    input: routeInput({ projectId }),
    run: (actor, args) => svc(ProjectHealthService).get(actor, args.projectId.toLowerCase()),
  }),
  tool({
    name: 'set_project_health_override',
    module: 'project-health',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'PUT /projects/:projectId/health/override',
    description:
      'Override the calculated health of a project (on_track, at_risk, off_track) with a mandatory reason, when the numbers miss the real situation. Pass expectedVersion from get_project_health.',
    input: routeInput({ projectId }, setProjectHealthOverride),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], setProjectHealthOverride);
      return svc(ProjectHealthService).setOverride(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'reset_project_health_override',
    module: 'project-health',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'DELETE /projects/:projectId/health/override',
    description:
      'Remove the manual health override of a project so its calculated health applies again. Pass expectedVersion from get_project_health.',
    input: routeInput({ projectId }, resetProjectHealthOverrideQuery),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], resetProjectHealthOverrideQuery);
      return svc(ProjectHealthService).reset(actor, params.projectId!, rest);
    },
  }),
];
