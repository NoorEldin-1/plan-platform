import {
  cancelLeaveBody,
  createAllocationBody,
  createAssignmentBody,
  createHolidayBody,
  createLeaveBody,
  createScheduleBody,
  decideLeaveBody,
  listAllocationsQuery,
  listAssignmentsQuery,
  listHolidaysQuery,
  listLeaveQuery,
  requestLeaveBody,
  updateAllocationBody,
  updateScheduleBody,
  workloadQuery,
} from '../../capacity/capacity.schemas.js';
import { CapacityService } from '../../capacity/capacity.service.js';
import { WorkloadService } from '../../capacity/workload.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/** Every capacity route shares the controller-level gate; the services check `workload.manage` for writes. */
const gate = {
  module: 'capacity',
  permission: 'workload.read',
  alsoAccepts: ['workload.manage', 'timesheet.log'],
} as const;

/**
 * Capacity and workload: work schedules, schedule assignments, holidays, leave and project allocations. The DELETE
 * routes of schedules, assignments, holidays and allocations are hard deletes (excluded).
 */
export const CAPACITY_TOOLS: readonly ToolDef[] = [
  tool({
    ...gate,
    name: 'get_workload',
    kind: 'read',
    sensitive: false,
    route: 'GET /capacity/workload',
    description:
      'Workload per person: available hours versus planned work for a period (from/to YYYY-MM-DD), optionally for one member, department or project uuid. Use it to spot overload.',
    input: routeInput({}, workloadQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], workloadQuery);
      return svc(WorkloadService).workload(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'list_work_schedules',
    kind: 'read',
    sensitive: false,
    route: 'GET /capacity/schedules',
    description:
      'List the work schedules (working days, shift hours, time zone) of the organization.',
    input: routeInput({}),
    run: (actor) => svc(CapacityService).listSchedules(actor),
  }),
  tool({
    ...gate,
    name: 'create_work_schedule',
    kind: 'write',
    sensitive: false,
    route: 'POST /capacity/schedules',
    description:
      'Create a work schedule: a name, an IANA time zone (e.g. Africa/Cairo) and one shift per weekday (start/end minute of the day, break minutes).',
    input: routeInput({}, createScheduleBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createScheduleBody);
      return svc(CapacityService).createSchedule(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'update_work_schedule',
    kind: 'write',
    sensitive: false,
    route: 'PATCH /capacity/schedules/:id',
    description:
      'Edit a work schedule (name, time zone, shifts, default). Pass expectedVersion from list_work_schedules.',
    input: routeInput(
      { id: idParam('Work schedule id (uuid; use list_work_schedules)') },
      updateScheduleBody,
    ),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateScheduleBody);
      return svc(CapacityService).updateSchedule(actor, params.id!, rest);
    },
  }),
  tool({
    ...gate,
    name: 'list_schedule_assignments',
    kind: 'read',
    sensitive: false,
    route: 'GET /capacity/assignments',
    description:
      'List which work schedule applies to which member from which date, optionally for one member (membershipId uuid).',
    input: routeInput({}, listAssignmentsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listAssignmentsQuery);
      return svc(CapacityService).listAssignments(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'assign_work_schedule',
    kind: 'write',
    sensitive: false,
    route: 'POST /capacity/assignments',
    description:
      'Put a member (membershipId uuid) on a work schedule (scheduleId uuid) from a date (effectiveFrom YYYY-MM-DD).',
    input: routeInput({}, createAssignmentBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createAssignmentBody);
      return svc(CapacityService).createAssignment(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'list_holidays',
    kind: 'read',
    sensitive: false,
    route: 'GET /capacity/holidays',
    description: 'List public holidays and days off, optionally between from and to (YYYY-MM-DD).',
    input: routeInput({}, listHolidaysQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listHolidaysQuery);
      return svc(CapacityService).listHolidays(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'create_holiday',
    kind: 'write',
    sensitive: false,
    route: 'POST /capacity/holidays',
    description:
      'Add a holiday (date YYYY-MM-DD and name) for everyone, or only for one work schedule (scheduleId uuid).',
    input: routeInput({}, createHolidayBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createHolidayBody);
      return svc(CapacityService).createHoliday(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'list_leave',
    kind: 'read',
    sensitive: false,
    route: 'GET /capacity/leave',
    description:
      'List leave (time off) between from and to (YYYY-MM-DD), by member uuid or status; mine "true" shows only your own.',
    input: routeInput({}, listLeaveQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listLeaveQuery);
      return svc(CapacityService).listLeave(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'record_leave',
    kind: 'write',
    sensitive: false,
    route: 'POST /capacity/leave',
    description:
      'Record approved leave for another member (managers; for your own leave use request_leave, somebody else approves it): membershipId uuid, startDate and endDate (YYYY-MM-DD), kind (annual, sick, unpaid, other).',
    input: routeInput({}, createLeaveBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createLeaveBody);
      return svc(CapacityService).createLeave(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'request_leave',
    kind: 'write',
    sensitive: false,
    route: 'POST /capacity/leave/request',
    description:
      'Ask for your own time off: startDate and endDate (YYYY-MM-DD), kind (annual, sick, unpaid, other) and an optional note. A manager then decides.',
    input: routeInput({}, requestLeaveBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], requestLeaveBody);
      return svc(CapacityService).requestLeave(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'decide_leave',
    kind: 'write',
    sensitive: false,
    route: 'POST /capacity/leave/:id/decision',
    description:
      'Approve or reject a pending leave request (a reason of 3+ characters is required to reject). Find ids with list_leave status pending.',
    input: routeInput({ id: idParam('Leave id (uuid; use list_leave)') }, decideLeaveBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], decideLeaveBody);
      return svc(CapacityService).decideLeave(actor, params.id!, rest);
    },
  }),
  tool({
    ...gate,
    name: 'cancel_leave',
    kind: 'write',
    sensitive: false,
    route: 'POST /capacity/leave/:id/cancel',
    description: 'Cancel a leave request or recorded leave. Pass expectedVersion from list_leave.',
    input: routeInput({ id: idParam('Leave id (uuid; use list_leave)') }, cancelLeaveBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], cancelLeaveBody);
      return svc(CapacityService).cancelLeave(actor, params.id!, rest);
    },
  }),
  tool({
    ...gate,
    name: 'list_allocations',
    kind: 'read',
    sensitive: false,
    route: 'GET /capacity/allocations',
    description:
      'List planned allocations of people to projects, by project or member uuid and period (from/to YYYY-MM-DD).',
    input: routeInput({}, listAllocationsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listAllocationsQuery);
      return svc(CapacityService).listAllocations(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'create_allocation',
    kind: 'write',
    sensitive: false,
    route: 'POST /capacity/allocations',
    description:
      'Plan a member onto a project for a period: membershipId and projectId (uuids), startDate/endDate (YYYY-MM-DD), unit (percent or minutes_per_week) and amount.',
    input: routeInput({}, createAllocationBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createAllocationBody);
      return svc(CapacityService).createAllocation(actor, rest);
    },
  }),
  tool({
    ...gate,
    name: 'update_allocation',
    kind: 'write',
    sensitive: false,
    route: 'PATCH /capacity/allocations/:id',
    description:
      'Change a project allocation (dates, unit, amount, note). Pass expectedVersion from list_allocations.',
    input: routeInput(
      { id: idParam('Allocation id (uuid; use list_allocations)') },
      updateAllocationBody,
    ),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateAllocationBody);
      return svc(CapacityService).updateAllocation(actor, params.id!, rest);
    },
  }),
];
