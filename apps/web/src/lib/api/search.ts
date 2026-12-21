/**
 * API client for the global search (`GET /search`). Pure module (no Next imports): it talks to the REST API through
 * the injected transport, so it is unit-testable. Server wiring is `search.server.ts`.
 */
import { OrgApiError, type OrgTransport } from './org';

export const SEARCH_TYPES = ['projects', 'tasks', 'people', 'articles'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface ProjectHit {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: string;
}

export interface TaskHit {
  id: string;
  code: string;
  title: string;
  status: string;
  project: { id: string; code: string; title: string; titleAr: string | null };
}

export interface PersonHit {
  membershipId: string;
  displayName: string;
  email: string;
}

export interface ArticleHit {
  id: string;
  title: string;
  kind: string;
  status: string;
  snippet: string;
}

export interface SearchResult {
  q: string;
  groups: { projects: ProjectHit[]; tasks: TaskHit[]; people: PersonHit[]; articles: ArticleHit[] };
}

/** Shorter queries are never sent for the meaning-based (paid) half: the API ignores it below this length anyway. */
export const SEMANTIC_MIN_CHARS = 3;

export interface SearchApi {
  /**
   * `semantic` asks for the hybrid search (one embedding call on the API): pass it only for a deliberate search
   * (the form was submitted), never for an as-you-type request.
   */
  search(q: string, type?: SearchType, opts?: { semantic?: boolean }): Promise<SearchResult>;
}

export function createHttpSearchApi(transport: OrgTransport): SearchApi {
  return {
    async search(q, type, opts) {
      const qs = new URLSearchParams({ q });
      if (type) qs.set('type', type);
      if (opts?.semantic && q.trim().length >= SEMANTIC_MIN_CHARS) qs.set('semantic', '1');
      const res = await transport.request('GET', `/search?${qs.toString()}`);
      if (res.status >= 200 && res.status < 300) return res.body as SearchResult;
      const e = (
        res.body as
          | {
              error?: {
                code?: string;
                message?: string;
                details?: unknown;
                correlationId?: string;
              };
            }
          | undefined
      )?.error;
      throw new OrgApiError(
        res.status,
        e?.code ?? `HTTP_${res.status}`,
        e?.message ?? 'Request failed',
        e?.details,
        e?.correlationId,
      );
    },
  };
}
