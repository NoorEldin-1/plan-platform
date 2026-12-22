/**
 * API client for capacity and workload (task 3.10). Pure module (no `server-only`, no Next imports): it talks to the
 * REST API through the injected transport. Server wiring is `capacity.server.ts`.
 */
import { OrgApiError, type OrgTransport } from './org';

export type LoadState = 'unavailable' | 'within' | 'over';
export type UnavailableReason = 'no_schedule' | 'no_working_time' | 'holiday_or_leave';

export interface Totals {
  scheduledMinutes: number;
  holidayMinutes: number;
  leaveMinutes: number;
  availableMinutes: number;
  assignedMinutes: number;
  unavailableEffortMinutes: number;
  unestimatedTasks: number;
  allocatedMinutes: number;
  actualMinutes: number;
  /** Basis points (10000 = 100 %); null when nothing is available. */
  utilizationBp: number | null;
  allocationBp: number | null;
  state: LoadState;
  unavailableReason: UnavailableReason | null;
  conflictWeeks: number;
  scheduledWorkOnUnavailable: boolean;
}

export interface Contributor {
  taskId: string | null;
  projectId: string | null;
  minutes: number;
}

export interface Week {
  from: string;
  to: string;
  scheduledMinutes: number;
  holidayMinutes: number;
  leaveMinutes: number;
  availableMinutes: number;
  assignedMinutes: number;
  unavailableEffortMinutes: number;
  unestimatedTasks: number;
  allocatedMinutes: number;
  actualMinutes: number;
  utilizationBp: number | null;
  state: LoadState;
  unavailableReason: UnavailableReason | null;
  conflict: boolean;
  scheduledWorkOnUnavailable: boolean;
  overAllocated: boolean;
  holidays: { day: string; name: string }[];
  contributors: Contributor[];
}

export interface MemberWorkload {
  membershipId: string;
  displayName: string;
  departmentId: string | null;
  totals: Totals;
  weeks: Week[];
  unscheduled: { tasks: number; unestimatedTasks: number; minutes: number };
  openTasks: number;
  overdueTasks: number;
  items: { taskId: string; minutes: number | null; overdue: boolean; scheduled: boolean }[];
}

export interface WorkloadTask {
  code: string;
  title: string;
  projectId: string;
  status: string;
  startDate: string | null;
  dueDate: string | null;
  estimateMinutes: number | null;
  version: number;
  assigneeIds: string[];
}

export interface Workload {
  period: { from: string; to: string; timeZone: string };
  generatedAt: string;
  truncated: boolean;
  projects: Record<string, { code: string; title: string }>;
  tasks: Record<string, WorkloadTask>;
  members: MemberWorkload[];
  totals: Totals;
}

export interface WorkloadQuery {
  from?: string;
  to?: string;
  departmentId?: string;
  projectId?: string;
  membershipId?: string;
}

export interface ShiftDay {
  weekday: number;
  startMinute: number;
  endMinute: number;
  breakMinutes: number;
}

export interface WorkSchedule {
  id: string;
  name: string;
  timeZone: string;
  days: ShiftDay[];
  isDefault: boolean;
  version: number;
}

export interface Holiday {
  id: string;
  date: string;
  name: string;
  scheduleId: string | null;
}

export type LeaveKind = 'annual' | 'sick' | 'unpaid' | 'other';
export type LeaveStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface LeaveEntry {
  id: string;
  membershipId: string;
  startDate: string;
  endDate: string;
  kind: LeaveKind;
  minutesPerDay: number | null;
  note: string | null;
  status: LeaveStatus;
  source: 'requested' | 'recorded';
  approvalRequestId: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  version: number;
}

export interface LeaveInput {
  startDate: string;
  endDate: string;
  kind: LeaveKind;
  minutesPerDay?: number | null;
  note?: string | null;
}

export interface ScheduleAssignment {
  id: string;
  membershipId: string;
  scheduleId: string;
  effectiveFrom: string;
}

export interface Allocation {
  id: string;
  membershipId: string;
  projectId: string;
  startDate: string;
  endDate: string;
  unit: 'minutes_per_week' | 'percent';
  amount: number;
  note: string | null;
  version: number;
}

export interface AllocationInput {
  membershipId: string;
  projectId: string;
  startDate: string;
  endDate: string;
  unit: 'minutes_per_week' | 'percent';
  amount: number;
}

export interface ScheduleInput {
  name: string;
  timeZone: string;
  days: ShiftDay[];
  isDefault?: boolean;
}

export interface CapacityApi {
  workload(query?: WorkloadQuery): Promise<Workload>;
  listSchedules(): Promise<{ items: WorkSchedule[] }>;
  createSchedule(input: ScheduleInput): Promise<WorkSchedule>;
  makeDefault(id: string, expectedVersion: number): Promise<WorkSchedule>;
  deleteSchedule(id: string): Promise<void>;
  listHolidays(query?: { from?: string; to?: string }): Promise<{ items: Holiday[] }>;
  createHoliday(input: {
    date: string;
    name: string;
    scheduleId?: string | null;
  }): Promise<Holiday>;
  deleteHoliday(id: string): Promise<void>;
  listAssignments(): Promise<{ items: ScheduleAssignment[] }>;
  createAssignment(input: {
    membershipId: string;
    scheduleId: string;
    effectiveFrom: string;
  }): Promise<ScheduleAssignment>;
  deleteAssignment(id: string): Promise<void>;
  listLeave(query?: {
    status?: LeaveStatus;
    membershipId?: string;
    mine?: 'true';
  }): Promise<{ items: LeaveEntry[] }>;
  requestLeave(input: LeaveInput): Promise<LeaveEntry>;
  recordLeave(input: LeaveInput & { membershipId: string }): Promise<LeaveEntry>;
  decideLeave(id: string, decision: 'approve' | 'reject', reason?: string): Promise<LeaveEntry>;
  cancelLeave(id: string, expectedVersion: number): Promise<LeaveEntry>;
  listAllocations(): Promise<{ items: Allocation[] }>;
  createAllocation(input: AllocationInput): Promise<Allocation>;
  deleteAllocation(id: string): Promise<void>;
}

export function createHttpCapacityApi(transport: OrgTransport): CapacityApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    const e = (
      res.body as
        | { error?: { code?: string; message?: string; details?: unknown; correlationId?: string } }
        | undefined
    )?.error;
    throw new OrgApiError(
      res.status,
      e?.code ?? `HTTP_${res.status}`,
      e?.message ?? 'Request failed',
      e?.details,
      e?.correlationId,
    );
  }
  const id = (v: string) => encodeURIComponent(v);
  const qs = (q: Record<string, string | undefined>): string => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `?${s}` : '';
  };
  return {
    workload: (q = {}) => call('GET', `/capacity/workload${qs({ ...q })}`),
    listSchedules: () => call('GET', '/capacity/schedules'),
    createSchedule: (input) => call('POST', '/capacity/schedules', input),
    makeDefault: (sid, expectedVersion) =>
      call('PATCH', `/capacity/schedules/${id(sid)}`, { expectedVersion, isDefault: true }),
    deleteSchedule: (sid) => call('DELETE', `/capacity/schedules/${id(sid)}`),
    listHolidays: (q = {}) => call('GET', `/capacity/holidays${qs({ ...q })}`),
    createHoliday: (input) => call('POST', '/capacity/holidays', input),
    deleteHoliday: (hid) => call('DELETE', `/capacity/holidays/${id(hid)}`),
    listAssignments: () => call('GET', '/capacity/assignments'),
    createAssignment: (input) => call('POST', '/capacity/assignments', input),
    deleteAssignment: (aid) => call('DELETE', `/capacity/assignments/${id(aid)}`),
    listLeave: (q = {}) => call('GET', `/capacity/leave${qs({ ...q })}`),
    requestLeave: (input) => call('POST', '/capacity/leave/request', input),
    recordLeave: (input) => call('POST', '/capacity/leave', input),
    decideLeave: (lid, decision, reason) =>
      call('POST', `/capacity/leave/${id(lid)}/decision`, {
        decision,
        ...(reason ? { reason } : {}),
      }),
    cancelLeave: (lid, expectedVersion) =>
      call('POST', `/capacity/leave/${id(lid)}/cancel`, { expectedVersion }),
    listAllocations: () => call('GET', '/capacity/allocations'),
    createAllocation: (input) => call('POST', '/capacity/allocations', input),
    deleteAllocation: (aid) => call('DELETE', `/capacity/allocations/${id(aid)}`),
  };
}
