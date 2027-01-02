import {
  bulkUpdateTasks,
  createChecklistItem,
  createCustomField,
  createDependency,
  createTask,
  deleteTaskQuery,
  submitTask,
  taskListQuery,
  transitionTask,
  updateChecklistItem,
  updateCustomField,
  updateTask,
} from '@plan/validation';
import { z } from 'zod';
import { TaskBulkService } from '../../tasks/bulk/task-bulk.service.js';
import { CustomFieldsService } from '../../tasks/custom-fields.service.js';
import { DependenciesService } from '../../tasks/dependencies/dependencies.service.js';
import { TaskChecklistService } from '../../tasks/task-checklist.service.js';
import { TasksService } from '../../tasks/tasks.service.js';
import { TaskTransitionsService } from '../../tasks/transitions/task-transitions.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const projectId = idParam('Project id');
const taskId = idParam('Task id');

/** Tasks: list, read, create, edit, move through the workflow, checklist, custom fields, dependencies. */
export const TASKS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_tasks',
    module: 'tasks',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /projects/:projectId/tasks',
    description:
      'List the tasks of one project (projectId uuid), with optional filters (status, priority, assignee, parent) and cursor paging. For your own tasks across projects use list_my_tasks.',
    input: routeInput({ projectId }, taskListQuery),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], taskListQuery);
      return svc(TasksService).list(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'create_task',
    module: 'tasks',
    kind: 'write',
    sensitive: false,
    permission: 'task.create',
    route: 'POST /projects/:projectId/tasks',
    description:
      'Create a task in a project (projectId uuid). Title is required; status, priority, assignee membership ids, dates (YYYY-MM-DD) and parent task id are optional.',
    input: routeInput({ projectId }, createTask),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], createTask);
      return svc(TasksService).create(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'get_task',
    module: 'tasks',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /tasks/:id',
    description:
      'Read one task (of any project) by id: fields, assignees, dates, status and version (needed as expectedVersion by update_task and delete_task).',
    input: routeInput({ id: taskId }),
    run: (actor, args) => svc(TasksService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_task',
    module: 'tasks',
    kind: 'write',
    sensitive: false,
    permission: 'task.update',
    alsoAccepts: ['task.assign'],
    gate: 'task',
    route: 'PATCH /tasks/:id',
    description:
      'Edit any detail of a task: title, description, priority, dates, estimate, assignees, reviewer, approver, acceptance criteria, tags, phase, stage, parent task and custom fields. Pass expectedVersion from get_task.',
    input: routeInput({ id: taskId }, updateTask),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateTask);
      return svc(TasksService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'delete_task',
    module: 'tasks',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'task.delete',
    alsoAccepts: ['project.update'],
    route: 'DELETE /tasks/:id',
    description:
      'For the project owner, its managers and organization owners. Move a task (and its subtasks) to the bin. Reversible by an administrator. Pass expectedVersion from get_task.',
    input: routeInput({ id: taskId }, deleteTaskQuery),
    run: async (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], deleteTaskQuery);
      await svc(TasksService).remove(actor, params.id!, rest.expectedVersion);
      return { deleted: true, id: params.id };
    },
  }),
  tool({
    name: 'list_task_checklist',
    module: 'tasks',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /tasks/:id/checklist',
    description: 'List the checklist items of a task.',
    input: routeInput({ id: taskId }),
    run: (actor, args) => svc(TaskChecklistService).list(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'add_checklist_item',
    module: 'tasks',
    kind: 'write',
    sensitive: false,
    permission: 'task.update',
    gate: 'task',
    route: 'POST /tasks/:id/checklist',
    description: 'Add a checklist item to a task.',
    input: routeInput({ id: taskId }, createChecklistItem),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], createChecklistItem);
      return svc(TaskChecklistService).add(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'update_checklist_item',
    module: 'tasks',
    kind: 'write',
    sensitive: false,
    permission: 'task.update',
    gate: 'task',
    route: 'PATCH /tasks/:id/checklist/:itemId',
    description: 'Edit a checklist item of a task: its text, or tick / untick it.',
    input: routeInput({ id: taskId, itemId: idParam('Checklist item id') }, updateChecklistItem),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id', 'itemId'], updateChecklistItem);
      return svc(TaskChecklistService).update(actor, params.id!, params.itemId!, rest);
    },
  }),
  tool({
    name: 'list_custom_fields',
    module: 'tasks',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /projects/:projectId/custom-fields',
    description: 'List the custom task fields defined for a project.',
    input: routeInput({
      projectId,
      includeArchived: z.boolean().optional().describe('Include archived fields'),
    }),
    run: (actor, args) =>
      svc(CustomFieldsService).list(
        actor,
        args.projectId.toLowerCase(),
        args.includeArchived === true,
      ),
  }),
  tool({
    name: 'create_custom_field',
    module: 'tasks',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'POST /projects/:projectId/custom-fields',
    description: 'Define a new custom task field for a project (text, number, date, select...).',
    input: routeInput({ projectId }, createCustomField),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], createCustomField);
      return svc(CustomFieldsService).create(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'update_custom_field',
    module: 'tasks',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'PATCH /projects/:projectId/custom-fields/:fieldId',
    description: 'Edit or archive a custom task field of a project.',
    input: routeInput({ projectId, fieldId: idParam('Custom field id') }, updateCustomField),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId', 'fieldId'], updateCustomField);
      return svc(CustomFieldsService).update(actor, params.projectId!, params.fieldId!, rest);
    },
  }),
  tool({
    name: 'bulk_update_tasks',
    module: 'tasks',
    kind: 'write',
    sensitive: false,
    permission: 'task.update',
    alsoAccepts: ['task.assign', 'task.transition', 'task.review'],
    gate: 'task',
    route: 'POST /projects/:projectId/tasks/bulk',
    description:
      'Change several tasks of one project at once (status, priority, assignee, dates); each task is checked on its own. Status submitted hands the tasks in for review and needs reason: the note about what was done.',
    input: routeInput({ projectId }, bulkUpdateTasks),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], bulkUpdateTasks);
      return svc(TaskBulkService).bulk(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'get_project_timeline',
    module: 'tasks',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /projects/:projectId/timeline',
    description: 'Read the timeline (Gantt) of a project: tasks with dates and their dependencies.',
    input: routeInput({ projectId }),
    run: (actor, args) => svc(DependenciesService).timeline(actor, args.projectId.toLowerCase()),
  }),
  tool({
    name: 'list_task_dependencies',
    module: 'tasks',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /tasks/:id/dependencies',
    description: 'List the tasks this task depends on and the tasks that depend on it.',
    input: routeInput({ id: taskId }),
    run: (actor, args) => svc(DependenciesService).listForTask(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'add_task_dependency',
    module: 'tasks',
    kind: 'write',
    sensitive: false,
    permission: 'task.assign',
    gate: 'task',
    route: 'POST /tasks/:id/dependencies',
    description:
      'Make a task depend on another task of the same project (predecessorId must finish first).',
    input: routeInput({ id: taskId }, createDependency),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], createDependency);
      return svc(DependenciesService).add(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'submit_task',
    module: 'tasks',
    kind: 'write',
    sensitive: false,
    permission: 'task.submit',
    gate: 'task',
    route: 'POST /tasks/:id/submit',
    description:
      'Submit a finished task for review: the assignee hands it to its reviewer, who approves or returns it with transition_task. Pass a note that says what was done, or fileIds / deliverableVersionIds; a note alone is enough.',
    input: routeInput({ id: taskId }, submitTask),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], submitTask);
      return svc(TaskTransitionsService).submit(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'transition_task',
    module: 'tasks',
    kind: 'write',
    sensitive: false,
    permission: 'task.transition',
    alsoAccepts: ['task.review', 'task.read'],
    gate: 'task',
    route: 'POST /tasks/:id/transitions',
    description:
      'Move a task to another status (for example in_progress, done, or approve/return a reviewed task). Use get_task_workflow first to see the allowed moves.',
    input: routeInput({ id: taskId }, transitionTask),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], transitionTask);
      return svc(TaskTransitionsService).transition(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'get_task_workflow',
    module: 'tasks',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /tasks/:id/workflow',
    description:
      'The statuses a task can move to now for the signed-in user. Call it before transition_task.',
    input: routeInput({ id: taskId }),
    run: (actor, args) => svc(TaskTransitionsService).workflow(actor, args.id.toLowerCase()),
  }),
];
