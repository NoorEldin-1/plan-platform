import { createRiskBody, riskListQuery, updateRiskBody } from '../../risks/risks.schemas.js';
import { RisksService } from '../../risks/risks.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const projectId = idParam('Project id (use search or list_my_projects to find it)');
const riskId = idParam('Risk id (use list_risks to find it)');

/** The risk register of a project. */
export const RISKS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_risks',
    module: 'risks',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /projects/:projectId/risks',
    description:
      'List the risks of a project, optionally by status (open, mitigated, accepted, closed, all), probability or impact (1-5).',
    input: routeInput({ projectId }, riskListQuery),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], riskListQuery);
      return svc(RisksService).list(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'create_risk',
    module: 'risks',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'POST /projects/:projectId/risks',
    description:
      'Record a risk on a project: title, probability and impact (1-5), ownerMembershipId (uuid), optional description, response, dueDate (YYYY-MM-DD), status, isBlocking.',
    input: routeInput({ projectId }, createRiskBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], createRiskBody);
      return svc(RisksService).create(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'get_risk',
    module: 'risks',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /risks/:id',
    description: 'Read one risk with its score, owner, response, status and version.',
    input: routeInput({ id: riskId }),
    run: (actor, args) => svc(RisksService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_risk',
    module: 'risks',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'PATCH /risks/:id',
    description:
      'Edit a risk (title, probability, impact, owner, response, dueDate YYYY-MM-DD, status, isBlocking). Pass expectedVersion from get_risk.',
    input: routeInput({ id: riskId }, updateRiskBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateRiskBody);
      return svc(RisksService).update(actor, params.id!, rest);
    },
  }),
];
