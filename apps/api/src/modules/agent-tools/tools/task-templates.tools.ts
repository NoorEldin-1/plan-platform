import {
  createTaskTemplate,
  deleteTaskTemplateQuery,
  instantiateTaskTemplate,
  updateTaskTemplate,
} from '@plan/validation';
import { TaskTemplatesService } from '../../task-templates/task-templates.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const projectId = idParam('Project id (use search or list_my_projects to find it)');
const templateId = idParam('Task template id (use list_task_templates to find it)');

/** Task templates and recurring tasks of a project. */
export const TASK_TEMPLATES_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_task_templates',
    module: 'task-templates',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /projects/:projectId/task-templates',
    description: 'List the task templates (and recurring tasks) of a project.',
    input: routeInput({ projectId }),
    run: (actor, args) => svc(TaskTemplatesService).list(actor, args.projectId.toLowerCase()),
  }),
  tool({
    name: 'create_task_template',
    module: 'task-templates',
    kind: 'write',
    sensitive: false,
    permission: 'task.create',
    route: 'POST /projects/:projectId/task-templates',
    description:
      'Create a task template in a project: a name and a blueprint (title, priority, assignees, checklist, dueOffsetDays...), plus an optional recurrence to create the task repeatedly.',
    input: routeInput({ projectId }, createTaskTemplate),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], createTaskTemplate);
      return svc(TaskTemplatesService).create(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'get_task_template',
    module: 'task-templates',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /task-templates/:id',
    description: 'Read one task template with its blueprint, recurrence and version.',
    input: routeInput({ id: templateId }),
    run: (actor, args) => svc(TaskTemplatesService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_task_template',
    module: 'task-templates',
    kind: 'write',
    sensitive: false,
    permission: 'task.create',
    route: 'PATCH /task-templates/:id',
    description:
      'Edit a task template (name, blueprint, recurrence; recurrence null stops the repetition). Pass expectedVersion from get_task_template.',
    input: routeInput({ id: templateId }, updateTaskTemplate),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateTaskTemplate);
      return svc(TaskTemplatesService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'delete_task_template',
    module: 'task-templates',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'task.create',
    route: 'DELETE /task-templates/:id',
    description:
      'Archive a task template and stop its recurrence (tasks already created stay). Pass expectedVersion from get_task_template.',
    input: routeInput({ id: templateId }, deleteTaskTemplateQuery),
    run: async (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], deleteTaskTemplateQuery);
      await svc(TaskTemplatesService).remove(actor, params.id!, rest.expectedVersion);
      return { deleted: true, id: params.id };
    },
  }),
  tool({
    name: 'list_task_template_occurrences',
    module: 'task-templates',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /task-templates/:id/occurrences',
    description: 'The upcoming and past occurrences of a recurring task template.',
    input: routeInput({ id: templateId }),
    run: (actor, args) => svc(TaskTemplatesService).occurrences(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'create_task_from_template',
    module: 'task-templates',
    kind: 'write',
    sensitive: false,
    permission: 'task.create',
    route: 'POST /task-templates/:id/tasks',
    description:
      'Create a task from a template now, optionally overriding title, dueDate (YYYY-MM-DD) and assigneeMembershipIds.',
    input: routeInput({ id: templateId }, instantiateTaskTemplate),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], instantiateTaskTemplate);
      return svc(TaskTemplatesService).instantiate(actor, params.id!, rest);
    },
  }),
];
