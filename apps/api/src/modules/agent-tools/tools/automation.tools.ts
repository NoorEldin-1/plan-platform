import {
  createDestinationBody,
  createHookBody,
  createWorkflowBody,
  listQuery,
  listRunsQuery,
  updateWorkflowBody,
  versionedBody,
} from '@plan/validation';
import { AutomationService } from '../../automation/automation.service.js';
import { describeWorkflowBody } from '../../automation/describe-workflow.js';
import { DescribeWorkflowService } from '../../automation/describe-workflow.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const workflowId = idParam('Automation workflow id (uuid; use list_automation_workflows)');
const runId = idParam('Automation run id (uuid; use list_automation_runs)');
const hookId = idParam('Inbound hook id (uuid; use list_automation_hooks)');
const destinationId = idParam('Outbound destination id (uuid; use list_automation_destinations)');
const read = { permission: 'automation.read', alsoAccepts: ['automation.manage'] } as const;

/** Workflow automation: workflows and their lifecycle, runs and replay, inbound hooks, outbound destinations. */
export const AUTOMATION_TOOLS: readonly ToolDef[] = [
  tool({
    ...read,
    name: 'list_automation_actions',
    module: 'automation',
    kind: 'read',
    sensitive: false,
    route: 'GET /automation/actions',
    description:
      'The triggers, conditions and actions an automation workflow can use, with their settings. Read it before writing a workflow definition.',
    input: routeInput({}),
    run: async (actor) => svc(AutomationService).actions(actor),
  }),
  tool({
    name: 'create_automation_workflow',
    module: 'automation',
    kind: 'write',
    sensitive: false,
    permission: 'automation.manage',
    route: 'POST /automation/workflows',
    description:
      'Create a draft automation workflow: a name, optional description and a definition (trigger, conditions, actions; see list_automation_actions). It runs only after publish and enable.',
    input: routeInput({}, createWorkflowBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createWorkflowBody);
      return svc(AutomationService).create(actor, rest);
    },
  }),
  tool({
    name: 'describe_automation_workflow',
    module: 'automation',
    kind: 'write',
    sensitive: false,
    usesAi: true,
    permission: 'automation.manage',
    route: 'POST /automation/workflows/describe',
    description:
      'Build an automation from plain words: give a description of when it starts and what it should do. Saves a draft and returns its steps in plain sentences, open questions and any problems. Show them to the user; it runs only after publish_automation_workflow and enable_automation_workflow. Needs the AI feature.',
    input: routeInput({}, describeWorkflowBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], describeWorkflowBody);
      return svc(DescribeWorkflowService).build(actor, rest);
    },
  }),
  tool({
    ...read,
    name: 'list_automation_workflows',
    module: 'automation',
    kind: 'read',
    sensitive: false,
    route: 'GET /automation/workflows',
    description:
      'List the automation workflows of the organization with their status (cursor paging).',
    input: routeInput({}, listQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listQuery);
      return svc(AutomationService).list(actor, rest);
    },
  }),
  tool({
    ...read,
    name: 'get_automation_workflow',
    module: 'automation',
    kind: 'read',
    sensitive: false,
    route: 'GET /automation/workflows/:id',
    description:
      'Read one automation workflow: its definition, published version, enabled state and version.',
    input: routeInput({ id: workflowId }),
    run: (actor, args) => svc(AutomationService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_automation_workflow',
    module: 'automation',
    kind: 'write',
    sensitive: false,
    permission: 'automation.manage',
    route: 'PATCH /automation/workflows/:id',
    description:
      'Edit the draft of an automation workflow (name, description, definition). Pass expectedVersion; publish again for the change to take effect.',
    input: routeInput({ id: workflowId }, updateWorkflowBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateWorkflowBody);
      return svc(AutomationService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'archive_automation_workflow',
    module: 'automation',
    kind: 'write',
    sensitive: true,
    permission: 'automation.manage',
    route: 'DELETE /automation/workflows/:id',
    description:
      'Archive an automation workflow: it stops running and leaves the list (its run history is kept). Pass expectedVersion.',
    input: routeInput({ id: workflowId }, versionedBody),
    run: async (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], versionedBody);
      await svc(AutomationService).archive(actor, params.id!, rest.expectedVersion);
      return { archived: true };
    },
  }),
  tool({
    name: 'validate_automation_workflow',
    module: 'automation',
    kind: 'write',
    sensitive: false,
    permission: 'automation.manage',
    route: 'POST /automation/workflows/:id/validate',
    description: 'Check the draft of an automation workflow for errors without publishing it.',
    input: routeInput({ id: workflowId }),
    run: (actor, args) => svc(AutomationService).validate(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'publish_automation_workflow',
    module: 'automation',
    kind: 'write',
    sensitive: true,
    permission: 'automation.manage',
    route: 'POST /automation/workflows/:id/publish',
    description:
      'Publish the current draft of an automation workflow as its live version. Pass expectedVersion.',
    input: routeInput({ id: workflowId }, versionedBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], versionedBody);
      return svc(AutomationService).publish(actor, params.id!, rest.expectedVersion);
    },
  }),
  tool({
    name: 'enable_automation_workflow',
    module: 'automation',
    kind: 'write',
    sensitive: true,
    permission: 'automation.manage',
    route: 'POST /automation/workflows/:id/enable',
    description:
      'Turn on a published automation workflow so its trigger starts runs. Pass expectedVersion.',
    input: routeInput({ id: workflowId }, versionedBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], versionedBody);
      return svc(AutomationService).setEnabled(actor, params.id!, rest.expectedVersion, true);
    },
  }),
  tool({
    name: 'disable_automation_workflow',
    module: 'automation',
    kind: 'write',
    sensitive: false,
    permission: 'automation.manage',
    route: 'POST /automation/workflows/:id/disable',
    description: 'Turn off an automation workflow so it stops starting runs. Pass expectedVersion.',
    input: routeInput({ id: workflowId }, versionedBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], versionedBody);
      return svc(AutomationService).setEnabled(actor, params.id!, rest.expectedVersion, false);
    },
  }),
  tool({
    ...read,
    name: 'list_automation_runs',
    module: 'automation',
    kind: 'read',
    sensitive: false,
    route: 'GET /automation/runs',
    description:
      'List automation runs, newest first, optionally for one workflow (uuid) or status (cursor paging).',
    input: routeInput({}, listRunsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listRunsQuery);
      return svc(AutomationService).runs(actor, rest);
    },
  }),
  tool({
    ...read,
    name: 'list_failed_automation_runs',
    module: 'automation',
    kind: 'read',
    sensitive: false,
    route: 'GET /automation/runs/failed',
    description:
      'The failed-run queue: automation runs that failed after their retries or were blocked. Use it to find runs to replay.',
    input: routeInput({}, listRunsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listRunsQuery);
      return svc(AutomationService).runs(actor, rest, ['failed', 'blocked']);
    },
  }),
  tool({
    ...read,
    name: 'get_automation_run',
    module: 'automation',
    kind: 'read',
    sensitive: false,
    route: 'GET /automation/runs/:id',
    description:
      'Read one automation run: its trigger event, each step, the outcome and any error.',
    input: routeInput({ id: runId }),
    run: (actor, args) => svc(AutomationService).run(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'replay_automation_run',
    module: 'automation',
    kind: 'write',
    sensitive: true,
    permission: 'automation.replay',
    route: 'POST /automation/runs/:id/replay',
    description:
      'Run a failed or blocked automation run again with its original event (its actions happen again).',
    input: routeInput({ id: runId }),
    run: (actor, args) => svc(AutomationService).replay(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'create_automation_hook',
    module: 'automation',
    kind: 'write',
    sensitive: true,
    permission: 'automation.manage',
    route: 'POST /automation/hooks',
    description:
      'Create an inbound webhook that other systems can call to trigger workflows. Returns its URL and secret once: keep them safe.',
    input: routeInput({}, createHookBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createHookBody);
      return svc(AutomationService).createHook(actor, rest);
    },
  }),
  tool({
    ...read,
    name: 'list_automation_hooks',
    module: 'automation',
    kind: 'read',
    sensitive: false,
    route: 'GET /automation/hooks',
    description: 'List the inbound webhooks of the organization (never their secrets).',
    input: routeInput({}),
    run: (actor) => svc(AutomationService).hooks(actor),
  }),
  tool({
    name: 'rotate_automation_hook',
    module: 'automation',
    kind: 'write',
    sensitive: true,
    permission: 'automation.manage',
    route: 'POST /automation/hooks/:id/rotate',
    description:
      'Replace the secret of an inbound webhook (the old one stops working). Returns the new secret once.',
    input: routeInput({ id: hookId }),
    run: (actor, args) => svc(AutomationService).rotateHook(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'disable_automation_hook',
    module: 'automation',
    kind: 'write',
    sensitive: true,
    permission: 'automation.manage',
    route: 'POST /automation/hooks/:id/disable',
    description: 'Turn off an inbound webhook so calls to it are refused.',
    input: routeInput({ id: hookId }),
    run: (actor, args) => svc(AutomationService).disableHook(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'create_automation_destination',
    module: 'automation',
    kind: 'write',
    sensitive: true,
    permission: 'integration.manage',
    route: 'POST /automation/destinations',
    description:
      'Approve an outbound webhook destination (a name and an https URL) that workflows may send data to.',
    input: routeInput({}, createDestinationBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createDestinationBody);
      return svc(AutomationService).createDestination(actor, rest);
    },
  }),
  tool({
    ...read,
    name: 'list_automation_destinations',
    module: 'automation',
    kind: 'read',
    sensitive: false,
    route: 'GET /automation/destinations',
    description: 'List the approved outbound webhook destinations workflows may send data to.',
    input: routeInput({}),
    run: (actor) => svc(AutomationService).destinations(actor),
  }),
  tool({
    name: 'disable_automation_destination',
    module: 'automation',
    kind: 'write',
    sensitive: true,
    permission: 'integration.manage',
    route: 'POST /automation/destinations/:id/disable',
    description: 'Turn off an outbound webhook destination so workflows can no longer send to it.',
    input: routeInput({ id: destinationId }),
    run: (actor, args) => svc(AutomationService).disableDestination(actor, args.id.toLowerCase()),
  }),
];
