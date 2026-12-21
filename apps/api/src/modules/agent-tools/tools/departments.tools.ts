import { createDepartment, listQuery, updateDepartment } from '@plan/validation';
import { DepartmentsService } from '../../departments/departments.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam('Department id (uuid; use list_departments)');

/** Departments. Deleting a department is a hard delete (excluded). */
export const DEPARTMENTS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_departments',
    module: 'departments',
    kind: 'read',
    sensitive: false,
    permission: 'department.manage',
    alsoAccepts: ['member.read'],
    route: 'GET /departments',
    description:
      'List the departments of the organization, searchable with q (cursor paging). Gives department ids for filters elsewhere.',
    input: routeInput({}, listQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listQuery);
      return svc(DepartmentsService).list(actor, rest);
    },
  }),
  tool({
    name: 'get_department',
    module: 'departments',
    kind: 'read',
    sensitive: false,
    permission: 'department.manage',
    alsoAccepts: ['member.read'],
    route: 'GET /departments/:id',
    description: 'Read one department: name, parent department, manager and updatedAt.',
    input: routeInput({ id }),
    run: (actor, args) => svc(DepartmentsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'create_department',
    module: 'departments',
    kind: 'write',
    sensitive: true,
    permission: 'department.manage',
    route: 'POST /departments',
    description:
      'Create a department with a name, optionally under a parent department and with a manager (membership uuid).',
    input: routeInput({}, createDepartment),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createDepartment);
      return svc(DepartmentsService).create(actor, rest);
    },
  }),
  tool({
    name: 'update_department',
    module: 'departments',
    kind: 'write',
    sensitive: true,
    permission: 'department.manage',
    route: 'PATCH /departments/:id',
    description:
      "Rename a department, move it under another parent or change its manager. Pass expectedUpdatedAt (the department's updatedAt).",
    input: routeInput({ id }, updateDepartment),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateDepartment);
      return svc(DepartmentsService).update(actor, params.id!, rest);
    },
  }),
];
