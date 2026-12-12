/**
 * API client for timesheets (task 3.9). Pure module: it talks to the REST API through the injected transport.
 * Server wiring is `timesheets.server.ts`.
 */
import { OrgApiError, type OrgTransport } from './org';

export type TimesheetStatus =
  'open' | 'submitted' | 'changes_requested' | 'rejected' | 'approved' | 'reopened';

export interface TimesheetMemberRef {
  membershipId: string;
  displayName: string | null;
}

export interface Timesheet {
  id: string | null;
  member: TimesheetMemberRef;
  periodStart: string;
  periodEnd: string;
  status: TimesheetStatus;
  revision: number;
  version: number;
  totalMinutes: number;
  entryCount: number;
  submittedAt: string | null;
  decidedAt: string | null;
  decidedBy: TimesheetMemberRef | null;
  approvalRequestId: string | null;
  locked: boolean;
}

export interface TimesheetEntry {
  id: string;
  projectId: string;
  projectCode: string | null;
  projectTitle: string | null;
  taskId: string | null;
  taskCode: string | null;
  workDate: string;
  durationMinutes: number;
  note: string | null;
}

export interface TimesheetEvent {
  id: string;
  revision: number;
  kind: string;
  actor: TimesheetMemberRef | null;
  reason: string | null;
  approvalRequestId: string | null;
  totalMinutes: number | null;
  entryCount: number | null;
  createdAt: string;
}

export interface TimesheetView {
  timesheet: Timesheet;
  entries: TimesheetEntry[];
  partial: boolean;
  actions: { submit: boolean; withdraw: boolean; reopen: boolean };
  events: TimesheetEvent[];
}

export interface TimesheetsApi {
  period(periodStart: string): Promise<TimesheetView>;
  submit(periodStart: string, templateKey?: string): Promise<TimesheetView>;
  withdraw(id: string, reason?: string): Promise<TimesheetView>;
  review(query?: { status?: TimesheetStatus }): Promise<{ items: Timesheet[] }>;
  get(id: string): Promise<TimesheetView>;
  reopen(id: string, reason: string, expectedVersion?: number): Promise<TimesheetView>;
}

/** Monday (ISO week start) of the week containing a calendar date `YYYY-MM-DD`. */
export function weekStartOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

export function shiftWeek(periodStart: string, weeks: number): string {
  return new Date(new Date(`${periodStart}T00:00:00Z`).getTime() + weeks * 7 * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

export function createHttpTimesheetsApi(transport: OrgTransport): TimesheetsApi {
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
  const enc = (v: string) => encodeURIComponent(v);
  return {
    period: (start) => call('GET', `/timesheets/period/${enc(start)}`),
    submit: (start, templateKey) =>
      call('POST', `/timesheets/period/${enc(start)}/submit`, templateKey ? { templateKey } : {}),
    withdraw: (id, reason) =>
      call('POST', `/timesheets/${enc(id)}/withdraw`, reason ? { reason } : {}),
    review: (q = {}) => call('GET', `/timesheets${q.status ? `?status=${enc(q.status)}` : ''}`),
    get: (id) => call('GET', `/timesheets/${enc(id)}`),
    reopen: (id, reason, expectedVersion) =>
      call('POST', `/timesheets/${enc(id)}/reopen`, {
        reason,
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      }),
  };
}
