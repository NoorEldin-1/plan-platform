'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type {
  Allocation,
  AllocationInput,
  Holiday,
  LeaveEntry,
  LeaveInput,
  ScheduleAssignment,
  ScheduleInput,
  WorkSchedule,
} from '../../../../lib/api/capacity';
import { getCapacityApi } from '../../../../lib/api/capacity.server';

/** Server actions behind /organization/schedules: they run with the session's token and the API re-checks every permission. */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getCapacityApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getCapacityApi()));

export async function createScheduleAction(
  input: ScheduleInput,
): Promise<ActionResult<WorkSchedule>> {
  return run((api) => api.createSchedule(input));
}
export async function makeDefaultScheduleAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<WorkSchedule>> {
  return run((api) => api.makeDefault(id, expectedVersion));
}
export async function deleteScheduleAction(id: string): Promise<ActionResult<void>> {
  return run((api) => api.deleteSchedule(id));
}
export async function createHolidayAction(input: {
  date: string;
  name: string;
  scheduleId?: string | null;
}): Promise<ActionResult<Holiday>> {
  return run((api) => api.createHoliday(input));
}
export async function deleteHolidayAction(id: string): Promise<ActionResult<void>> {
  return run((api) => api.deleteHoliday(id));
}

export async function createAssignmentAction(input: {
  membershipId: string;
  scheduleId: string;
  effectiveFrom: string;
}): Promise<ActionResult<ScheduleAssignment>> {
  return run((api) => api.createAssignment(input));
}
export async function deleteAssignmentAction(id: string): Promise<ActionResult<void>> {
  return run((api) => api.deleteAssignment(id));
}
export async function requestLeaveAction(input: LeaveInput): Promise<ActionResult<LeaveEntry>> {
  return run((api) => api.requestLeave(input));
}
export async function recordLeaveAction(
  input: LeaveInput & { membershipId: string },
): Promise<ActionResult<LeaveEntry>> {
  return run((api) => api.recordLeave(input));
}
export async function decideLeaveAction(
  id: string,
  decision: 'approve' | 'reject',
  reason?: string,
): Promise<ActionResult<LeaveEntry>> {
  return run((api) => api.decideLeave(id, decision, reason));
}
export async function cancelLeaveAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<LeaveEntry>> {
  return run((api) => api.cancelLeave(id, expectedVersion));
}
export async function createAllocationAction(
  input: AllocationInput,
): Promise<ActionResult<Allocation>> {
  return run((api) => api.createAllocation(input));
}
export async function deleteAllocationAction(id: string): Promise<ActionResult<void>> {
  return run((api) => api.deleteAllocation(id));
}
