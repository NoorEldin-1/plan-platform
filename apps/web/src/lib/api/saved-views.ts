/**
 * API client for saved task views (task 2.5), until a generated client replaces it.
 *
 * Pure module (no `server-only`, no Next imports): `createHttpSavedViewsApi` talks to the REST API through the same
 * injected transport the organization client uses, so it is unit-testable. Server wiring is `saved-views.server.ts`.
 */
import type { TaskPriority, TaskStatus } from '@plan/validation';
import { OrgApiError, type OrgTransport } from './org';

export type ViewKind = 'list' | 'board' | 'calendar';

/** The filters every project view shares; the same keys live in the URL. */
export interface ViewFilters {
  /** A membership id, `me` or `none`. */
  assignee?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  label?: string;
  /** Due date range (inclusive, `YYYY-MM-DD`). */
  from?: string;
  to?: string;
  q?: string;
  overdue?: '1';
  /** Delivery stage picked on the Work page (`none`: no stage). Lives in the URL only, never in a saved view. */
  stage?: string | undefined;
}

export interface SavedView {
  id: string;
  projectId: string;
  name: string;
  kind: ViewKind;
  filters: ViewFilters;
  shared: boolean;
  owner: { membershipId: string; displayName: string };
  mine: boolean;
  canEdit: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface SavedViewInput {
  name: string;
  kind: ViewKind;
  filters: ViewFilters;
  shared: boolean;
}

export interface SavedViewsApi {
  list(projectId: string): Promise<{ items: SavedView[] }>;
  create(projectId: string, input: SavedViewInput): Promise<SavedView>;
  update(id: string, expectedVersion: number, input: Partial<SavedViewInput>): Promise<SavedView>;
  remove(id: string, expectedVersion: number): Promise<void>;
}

export function createHttpSavedViewsApi(transport: OrgTransport): SavedViewsApi {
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
    list: (pid) => call('GET', `/projects/${id(pid)}/saved-views`),
    create: (pid, input) => call('POST', `/projects/${id(pid)}/saved-views`, input),
    update: (vid, expectedVersion, input) =>
      call('PATCH', `/saved-views/${id(vid)}`, { expectedVersion, ...input }),
    remove: async (vid, expectedVersion) => {
      await call('DELETE', `/saved-views/${id(vid)}?expectedVersion=${expectedVersion}`);
    },
  };
}
