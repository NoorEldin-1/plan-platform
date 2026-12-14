/**
 * API client for daily reports. Pure module (no Next imports): it talks to the REST API through the injected
 * transport, so it is unit-testable. Server wiring is `daily-reports.server.ts`.
 */
import { OrgApiError, type OrgTransport } from './org';

export interface DailyReport {
  id: string;
  date: string;
  accomplished: string;
  planNext: string | null;
  minutesLogged: number | null;
  hasBlocker: boolean;
  status: 'draft' | 'submitted';
  submittedAt: string | null;
  version: number;
  updatedAt: string;
}

export interface MyDailyReport {
  today: string;
  date: string;
  report: DailyReport | null;
  editable: boolean;
  recent: { date: string; status: 'draft' | 'submitted' | 'missing' }[];
}

export interface TeamReportRow {
  membershipId: string;
  displayName: string;
  status: 'submitted' | 'draft' | 'missing';
  report: DailyReport | null;
}

export interface TeamReports {
  today: string;
  date: string;
  items: TeamReportRow[];
  submitted: number;
  total: number;
  truncated: boolean;
}

export interface SaveDailyReportInput {
  date?: string;
  accomplished: string;
  planNext?: string | null;
  minutesLogged?: number | null;
  hasBlocker?: boolean;
  submit: boolean;
  expectedVersion?: number;
}

export interface DailyReportsApi {
  mine(date?: string): Promise<MyDailyReport>;
  save(input: SaveDailyReportInput): Promise<MyDailyReport>;
  team(date?: string): Promise<TeamReports>;
}

export function createHttpDailyReportsApi(transport: OrgTransport): DailyReportsApi {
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
  const day = (date?: string) => (date ? `?date=${encodeURIComponent(date)}` : '');
  return {
    mine: (date) => call('GET', `/daily-reports/mine${day(date)}`),
    save: (input) => call('PUT', '/daily-reports/mine', input),
    team: (date) => call('GET', `/daily-reports/team${day(date)}`),
  };
}
