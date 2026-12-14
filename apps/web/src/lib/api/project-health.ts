/**
 * API client for project health and its manual override. Pure module over the injected transport (unit-testable);
 * server wiring is `project-health.server.ts`.
 */
import type { ProjectHealthValue } from '@plan/validation';
import { OrgApiError, type OrgTransport } from './org';

export type { ProjectHealthValue };
export type HealthReason = 'overdue_milestones' | 'blocking_risks' | 'budget_threshold';

export interface ProjectHealth {
  projectId: string;
  status: string;
  calculated: { value: 'on_track' | 'at_risk' | null; reasons: HealthReason[] };
  override: {
    value: ProjectHealthValue;
    reason: string;
    by: { membershipId: string; displayName: string };
    at: string;
  } | null;
  effective: ProjectHealthValue | null;
  canOverride: boolean;
  version: number;
}

export interface ProjectHealthApi {
  getHealth(projectId: string): Promise<ProjectHealth>;
  setOverride(
    projectId: string,
    body: { value: ProjectHealthValue; reason: string; expectedVersion: number },
  ): Promise<ProjectHealth>;
  resetOverride(projectId: string, expectedVersion: number): Promise<ProjectHealth>;
}

export function createHttpProjectHealthApi(transport: OrgTransport): ProjectHealthApi {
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
    getHealth: (pid) => call('GET', `/projects/${id(pid)}/health`),
    setOverride: (pid, body) => call('PUT', `/projects/${id(pid)}/health/override`, body),
    resetOverride: (pid, v) =>
      call('DELETE', `/projects/${id(pid)}/health/override?expectedVersion=${v}`),
  };
}
