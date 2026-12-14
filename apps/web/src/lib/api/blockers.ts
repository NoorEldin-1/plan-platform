/**
 * API client for "Flag a blocker" and the open-blockers lists. Pure module (no Next imports): it talks to the REST
 * API through the injected transport, so it is unit-testable. Server wiring is `blockers.server.ts`.
 */
import { OrgApiError, type OrgTransport } from './org';

export type BlockerImpact = 'low' | 'medium' | 'high';
export const BLOCKER_IMPACTS: readonly BlockerImpact[] = ['low', 'medium', 'high'];

export interface BlockerPerson {
  membershipId: string;
  displayName: string;
}

export interface Blocker {
  taskId: string;
  taskCode: string;
  taskTitle: string;
  taskVersion: number;
  project: { id: string; code: string; title: string; titleAr: string | null };
  reason: string | null;
  impact: BlockerImpact | null;
  flaggedAt: string | null;
  flaggedBy: BlockerPerson | null;
  unblocker: BlockerPerson | null;
  assignees: BlockerPerson[];
}

export interface BlockersPage {
  items: Blocker[];
  truncated: boolean;
}

export interface FlagBlockerInput {
  expectedVersion: number;
  reason: string;
  impact: BlockerImpact;
  unblockerMembershipId?: string;
}

export interface BlockersApi {
  flag(taskId: string, input: FlagBlockerInput): Promise<Blocker>;
  list(scope: 'mine' | 'team', limit?: number): Promise<BlockersPage>;
}

export function createHttpBlockersApi(transport: OrgTransport): BlockersApi {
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
  return {
    flag: (taskId, input) => call('POST', `/tasks/${encodeURIComponent(taskId)}/blockers`, input),
    list: (scope, limit) =>
      call('GET', `/blockers?scope=${scope}${limit ? `&limit=${limit}` : ''}`),
  };
}
