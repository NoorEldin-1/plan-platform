import {
  createChangeRequestBody,
  submitChangeRequestBody,
  updateChangeRequestBody,
  withdrawChangeRequestBody,
} from '../../change-requests/change-requests.schemas.js';
import { ChangeRequestsService } from '../../change-requests/change-requests.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const projectId = idParam('Project id (use search or list_my_projects to find it)');
const changeId = idParam('Change request id (use list_change_requests to find it)');

/** Change requests: scope, time and cost changes of a project, decided through the approval engine. */
export const CHANGE_REQUESTS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_change_requests',
    module: 'change-requests',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /projects/:projectId/change-requests',
    description:
      'List the change requests of a project (scope, time and cost changes) with their status.',
    input: routeInput({ projectId }),
    run: (actor, args) => svc(ChangeRequestsService).list(actor, args.projectId.toLowerCase()),
  }),
  tool({
    name: 'create_change_request',
    module: 'change-requests',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_budget',
    route: 'POST /projects/:projectId/change-requests',
    description:
      'Draft a change request on a project: title, optional description, timeImpactDays, costImpact as a decimal string (e.g. "1250.50"), deliverables; submit true to send it for approval at once.',
    input: routeInput({ projectId }, createChangeRequestBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], createChangeRequestBody);
      return svc(ChangeRequestsService).create(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'get_change_request',
    module: 'change-requests',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /change-requests/:id',
    description: 'Read one change request with its impact, status, approval and version.',
    input: routeInput({ id: changeId }),
    run: (actor, args) => svc(ChangeRequestsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_change_request',
    module: 'change-requests',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_budget',
    route: 'PATCH /change-requests/:id',
    description:
      'Edit a draft change request (title, description, timeImpactDays, costImpact as a decimal string, deliverables). Pass expectedVersion from get_change_request.',
    input: routeInput({ id: changeId }, updateChangeRequestBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateChangeRequestBody);
      return svc(ChangeRequestsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'submit_change_request',
    module: 'change-requests',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_budget',
    route: 'POST /change-requests/:id/submit',
    description:
      'Send a draft change request for approval (optionally with a templateKey). Pass expectedVersion from get_change_request.',
    input: routeInput({ id: changeId }, submitChangeRequestBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], submitChangeRequestBody);
      return svc(ChangeRequestsService).submit(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'withdraw_change_request',
    module: 'change-requests',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_budget',
    route: 'POST /change-requests/:id/withdraw',
    description:
      'Withdraw a change request (cancels its pending approval), with an optional reason. Pass expectedVersion from get_change_request.',
    input: routeInput({ id: changeId }, withdrawChangeRequestBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], withdrawChangeRequestBody);
      return svc(ChangeRequestsService).withdraw(actor, params.id!, rest);
    },
  }),
];
