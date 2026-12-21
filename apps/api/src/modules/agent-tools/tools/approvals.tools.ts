import { ApprovalDelegationsService } from '../../approvals/approvals.delegations.service.js';
import {
  cancelBody,
  createDelegationBody,
  createTemplateBody,
  createVersionBody,
  decideBody,
  delegationListQuery,
  requestListQuery,
  submitBody,
  templateListQuery,
} from '../../approvals/approvals.schemas.js';
import { ApprovalsService } from '../../approvals/approvals.service.js';
import { ApprovalTemplatesService } from '../../approvals/approvals.templates.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const templateId = idParam('Approval template id (use list_approval_templates to find it)');
const requestId = idParam('Approval request id (use list_approval_requests or list_my_approvals)');
const delegationId = idParam('Delegation id (use list_approval_delegations to find it)');

/** Approvals: templates, requests and decisions, delegations. (The inbox is `list_my_approvals` in core.) */
export const APPROVALS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_approval_templates',
    module: 'approvals',
    kind: 'read',
    sensitive: false,
    permission: 'approval.read',
    alsoAccepts: ['approval.request', 'approval.decide', 'approval.manage_templates'],
    route: 'GET /approvals/templates',
    description:
      'List the approval templates (the approval flows) of the organization, optionally for one resourceType; includeArchived "true" to see archived ones. Cursor paging.',
    input: routeInput({}, templateListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], templateListQuery);
      return svc(ApprovalTemplatesService).list(actor, rest);
    },
  }),
  tool({
    name: 'get_approval_template',
    module: 'approvals',
    kind: 'read',
    sensitive: false,
    permission: 'approval.read',
    alsoAccepts: ['approval.request', 'approval.decide', 'approval.manage_templates'],
    route: 'GET /approvals/templates/:id',
    description: 'Read one approval template with its versions and step definition.',
    input: routeInput({ id: templateId }),
    run: (actor, args) => svc(ApprovalTemplatesService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'create_approval_template',
    module: 'approvals',
    kind: 'write',
    sensitive: true,
    permission: 'approval.manage_templates',
    route: 'POST /approvals/templates',
    description:
      'Create an approval template (an organization setting): a lowercase key, a name, the resourceType it approves and its step definition.',
    input: routeInput({}, createTemplateBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createTemplateBody);
      return svc(ApprovalTemplatesService).create(actor, rest);
    },
  }),
  tool({
    name: 'create_approval_template_version',
    module: 'approvals',
    kind: 'write',
    sensitive: true,
    permission: 'approval.manage_templates',
    route: 'POST /approvals/templates/:id/versions',
    description:
      'Publish a new version of an approval template with a changed step definition. Pass expectedLatestVersion from get_approval_template.',
    input: routeInput({ id: templateId }, createVersionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], createVersionBody);
      return svc(ApprovalTemplatesService).createVersion(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'archive_approval_template',
    module: 'approvals',
    kind: 'write',
    sensitive: true,
    permission: 'approval.manage_templates',
    route: 'POST /approvals/templates/:id/archive',
    description:
      'Archive an approval template so no new requests use it. Requests already running are not affected.',
    input: routeInput({ id: templateId }),
    run: (actor, args) => svc(ApprovalTemplatesService).archive(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'request_approval',
    module: 'approvals',
    kind: 'write',
    sensitive: false,
    permission: 'approval.request',
    route: 'POST /approvals/requests',
    description:
      'Submit something for approval: resourceType, resourceId (uuid) and its current resourceRevision, with templateId or templateKey (not both) and optional data.',
    input: routeInput({}, submitBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], submitBody);
      return svc(ApprovalsService).submit(actor, rest);
    },
  }),
  tool({
    name: 'list_approval_requests',
    module: 'approvals',
    kind: 'read',
    sensitive: false,
    permission: 'approval.read',
    alsoAccepts: ['approval.request', 'approval.decide'],
    route: 'GET /approvals/requests',
    description:
      'List approval requests: scope "mine" (submitted by me, default), "assigned" (I approve) or "all"; filter by status, resourceType or resourceId. Cursor paging.',
    input: routeInput({}, requestListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], requestListQuery);
      return svc(ApprovalsService).list(actor, rest);
    },
  }),
  tool({
    name: 'get_approval_request',
    module: 'approvals',
    kind: 'read',
    sensitive: false,
    permission: 'approval.read',
    alsoAccepts: ['approval.request', 'approval.decide'],
    route: 'GET /approvals/requests/:id',
    description:
      'Read one approval request with its steps, approvers and decisions. Use it before decide_approval to get the stepId and resourceRevision.',
    input: routeInput({ id: requestId }),
    run: (actor, args) => svc(ApprovalsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'decide_approval',
    module: 'approvals',
    kind: 'write',
    sensitive: false,
    permission: 'approval.decide',
    route: 'POST /approvals/requests/:id/decisions',
    description:
      'Approve, reject or request changes on an approval request you are an approver of. Pass resourceRevision (and stepId) from get_approval_request; a reason is required to reject or request changes.',
    input: routeInput({ id: requestId }, decideBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], decideBody);
      return svc(ApprovalsService).decide(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'cancel_approval_request',
    module: 'approvals',
    kind: 'write',
    sensitive: false,
    permission: 'approval.request',
    alsoAccepts: ['approval.manage_templates'],
    route: 'POST /approvals/requests/:id/cancel',
    description:
      'Cancel a pending approval request (yours, or any as a template manager), with an optional reason.',
    input: routeInput({ id: requestId }, cancelBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], cancelBody);
      return svc(ApprovalsService).cancel(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_approval_delegations',
    module: 'approvals',
    kind: 'read',
    sensitive: false,
    permission: 'approval.delegate',
    alsoAccepts: ['approval.manage_templates', 'approval.decide'],
    route: 'GET /approvals/delegations',
    description:
      'List approval delegations: scope "mine" (default) or "all"; activeOnly "true" for the ones in effect now. Cursor paging.',
    input: routeInput({}, delegationListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], delegationListQuery);
      return svc(ApprovalDelegationsService).list(actor, rest);
    },
  }),
  tool({
    name: 'create_approval_delegation',
    module: 'approvals',
    kind: 'write',
    sensitive: true,
    permission: 'approval.delegate',
    alsoAccepts: ['approval.manage_templates'],
    route: 'POST /approvals/delegations',
    description:
      'Let another member decide your approvals for a while: delegateMembershipId (uuid), endsAt (ISO date-time with offset), optional startsAt, resourceTypes and reason.',
    input: routeInput({}, createDelegationBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createDelegationBody);
      return svc(ApprovalDelegationsService).create(actor, rest);
    },
  }),
  tool({
    name: 'revoke_approval_delegation',
    module: 'approvals',
    kind: 'write',
    sensitive: true,
    permission: 'approval.delegate',
    alsoAccepts: ['approval.manage_templates', 'approval.decide'],
    route: 'POST /approvals/delegations/:id/revoke',
    description: 'End an approval delegation now.',
    input: routeInput({ id: delegationId }),
    run: (actor, args) => svc(ApprovalDelegationsService).revoke(actor, args.id.toLowerCase()),
  }),
];
