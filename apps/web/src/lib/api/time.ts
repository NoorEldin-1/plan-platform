/**
 * API client for time tracking (task 3.8). Pure module (no `server-only`, no Next imports): it talks to the REST API
 * through the injected transport. Server wiring is `time.server.ts`.
 */
import { OrgApiError, type OrgTransport } from './org';

export interface TimeEntry {
  id: string;
  projectId: string;
  taskId: string | null;
  source: 'timer' | 'manual';
  status: 'running' | 'recorded' | 'voided';
  startedAt: string | null;
  endedAt: string | null;
  durationMinutes: number | null;
  workDate: string;
  timeZone: string;
  note: string | null;
  /** The timer ran past a day: real duration kept, the member should review it. */
  needsReview: boolean;
  original: { startedAt: string | null; endedAt: string | null; durationMinutes: number | null };
  corrected: boolean;
  locked: boolean;
  revision: number;
  version: number;
}

export interface TimeRevision {
  revision: number;
  kind: 'captured' | 'correction' | 'void';
  reason: string | null;
  before: { durationMinutes?: number | null; note?: string | null; status?: string } | null;
  after: { durationMinutes?: number | null; note?: string | null; status?: string };
  createdAt: string;
}

export interface TimeTarget {
  taskId?: string;
  projectId?: string;
}

export interface ManualEntryInput extends TimeTarget {
  /** A dated duration (`workDate` + `durationMinutes`) or an interval (`startedAt` + `endedAt`, ISO UTC). */
  workDate?: string;
  durationMinutes?: number;
  startedAt?: string;
  endedAt?: string;
  note?: string;
  timeZone?: string;
}

export interface TimeApi {
  current(): Promise<{ entry: TimeEntry | null }>;
  list(query?: { from?: string; to?: string }): Promise<{ items: TimeEntry[] }>;
  get(id: string): Promise<{ entry: TimeEntry; revisions: TimeRevision[] }>;
  start(input: TimeTarget & { note?: string; timeZone?: string }): Promise<TimeEntry>;
  stop(entryId?: string): Promise<{ entry: TimeEntry; alreadyStopped: boolean }>;
  createManual(input: ManualEntryInput): Promise<TimeEntry>;
  correct(
    id: string,
    expectedVersion: number,
    reason: string,
    change: { durationMinutes?: number; note?: string },
  ): Promise<TimeEntry>;
  voidEntry(id: string, expectedVersion: number, reason: string): Promise<TimeEntry>;
}

export function createHttpTimeApi(transport: OrgTransport): TimeApi {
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
  return {
    current: () => call('GET', '/time/current'),
    list: (q = {}) => {
      const p = new URLSearchParams();
      if (q.from) p.set('from', q.from);
      if (q.to) p.set('to', q.to);
      const s = p.toString();
      return call('GET', `/time/entries${s ? `?${s}` : ''}`);
    },
    get: (eid) => call('GET', `/time/entries/${id(eid)}`),
    start: (input) => call('POST', '/time/start', input),
    stop: (entryId) => call('POST', '/time/stop', entryId ? { entryId } : {}),
    createManual: (input) => call('POST', '/time/entries', input),
    correct: (eid, expectedVersion, reason, change) =>
      call('PATCH', `/time/entries/${id(eid)}`, { expectedVersion, reason, ...change }),
    voidEntry: (eid, expectedVersion, reason) =>
      call('POST', `/time/entries/${id(eid)}/void`, { expectedVersion, reason }),
  };
}
