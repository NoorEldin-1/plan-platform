import {
  assertSameTenant,
  assertUuid,
  SearchIndexMissingError,
  type DepartmentReach,
  type SearchAdapter,
  type SearchDocument,
  type SearchHit,
  type SearchQueryArgs,
} from './types.js';

export interface MeilisearchOptions {
  url: string;
  apiKey?: string | undefined;
  /** Injectable for tests (a local double). */
  fetch?: typeof fetch;
  /** Wait for each write task to finish (default true: callers get read-your-writes). */
  waitForTasks?: boolean;
  taskTimeoutMs?: number;
  pollMs?: number;
}

export class MeilisearchError extends Error {
  override readonly name = 'MeilisearchError';
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }
}

const MAX_BODY_CHARS = 200_000;
const PAGE = 1000;

/** One index per tenant: the uid itself carries the organization, and every document also carries it. */
export const indexUid = (organizationId: string): string =>
  `kb_${assertUuid(organizationId, 'organizationId').replaceAll('-', '')}`;

/** The marker index: it exists only while the tenant's main index is completely built. */
export const readyUid = (organizationId: string): string => `${indexUid(organizationId)}_ready`;

/** Meilisearch filter string literal; only UUIDs / fixed enums ever reach it. */
const lit = (v: string): string => `"${v}"`;

function reachFilter(reach: DepartmentReach): string | null {
  if (reach === 'all') return 'TRUE';
  const ids = reach.departmentIds.map((d) => assertUuid(d, 'departmentId').toLowerCase());
  return ids.length ? `department_id IN [${ids.map(lit).join(', ')}]` : null;
}

/** The mandatory tenant + visibility filter, as a Meilisearch filter expression (null = nothing visible). */
export function buildFilter(args: SearchQueryArgs): string | null {
  const org = assertUuid(args.organizationId, 'organizationId').toLowerCase();
  const me = assertUuid(args.visibility.membershipId, 'membershipId').toLowerCase();
  const read = reachFilter(args.visibility.read);
  if (read === null) return null;
  const manage = reachFilter(args.visibility.manage);
  const parts = [`organization_id = ${lit(org)}`];
  if (read !== 'TRUE') parts.push(`(${read})`);
  if (manage !== 'TRUE') {
    const any = [
      `status = "published"`,
      `author_membership_id = ${lit(me)}`,
      `reviewer_membership_id = ${lit(me)}`,
    ];
    if (manage) any.push(`(${manage})`);
    parts.push(`(${any.join(' OR ')})`);
  }
  if (args.kind) {
    if (args.kind !== 'document' && args.kind !== 'article') throw new TypeError('invalid kind');
    parts.push(`kind = ${lit(args.kind)}`);
  }
  return parts.join(' AND ');
}

const toRecord = (d: SearchDocument) => ({
  id: d.id.toLowerCase(),
  organization_id: d.organizationId.toLowerCase(),
  kind: d.kind,
  title: d.title,
  body_text: d.bodyText.slice(0, MAX_BODY_CHARS),
  department_id: d.departmentId,
  folder_id: d.folderId,
  status: d.status,
  author_membership_id: d.authorMembershipId,
  reviewer_membership_id: d.reviewerMembershipId,
  updated_at: d.updatedAt.toISOString(),
});

const SETTINGS = {
  searchableAttributes: ['title', 'body_text'],
  filterableAttributes: [
    'organization_id',
    'kind',
    'department_id',
    'status',
    'author_membership_id',
    'reviewer_membership_id',
  ],
};

/**
 * Optional adapter (flag `search.meilisearch`): one Meilisearch index per tenant, plus a filterable
 * `organization_id` on every document. Visibility is a query-time filter built from the live principal, so a
 * revoked grant stops matching immediately, before any reindex.
 */
export class MeilisearchAdapter implements SearchAdapter {
  readonly name = 'meilisearch' as const;
  private readonly base: string;
  private readonly doFetch: typeof fetch;
  private readonly wait: boolean;
  private readonly timeoutMs: number;
  private readonly pollMs: number;
  private readonly known = new Set<string>();

  constructor(private readonly options: MeilisearchOptions) {
    this.base = options.url.replace(/\/+$/, '');
    this.doFetch = options.fetch ?? fetch;
    this.wait = options.waitForTasks ?? true;
    this.timeoutMs = options.taskTimeoutMs ?? 30_000;
    this.pollMs = options.pollMs ?? 50;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.options.apiKey) headers.authorization = `Bearer ${this.options.apiKey}`;
    const res = await this.doFetch(`${this.base}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (!res.ok) {
      const e = (json ?? {}) as { message?: string; code?: string };
      if (e.code === 'index_not_found')
        throw new SearchIndexMissingError(e.message ?? 'index not found');
      throw new MeilisearchError(
        `Meilisearch ${method} ${path} failed: ${res.status} ${e.message ?? text.slice(0, 200)}`,
        res.status,
        e.code ?? null,
      );
    }
    return json as T;
  }

  private async finish(task: { taskUid: number }, force = false): Promise<void> {
    if (!this.wait && !force) return;
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      const t = await this.call<{ status: string; error?: { message: string; code: string } }>(
        'GET',
        `/tasks/${task.taskUid}`,
      );
      if (t.status === 'succeeded') return;
      if (t.status === 'failed' || t.status === 'canceled')
        throw new MeilisearchError(
          `Meilisearch task ${task.taskUid} ${t.status}: ${t.error?.message ?? ''}`,
          500,
          t.error?.code ?? null,
        );
      if (Date.now() > deadline)
        throw new MeilisearchError(`Meilisearch task ${task.taskUid} timed out`, 504, null);
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
  }

  async isReady(organizationId: string): Promise<boolean> {
    try {
      // A search (not an index read): works with a search-only API key.
      await this.call('POST', `/indexes/${readyUid(organizationId)}/search`, { q: '', limit: 0 });
      return true;
    } catch (e) {
      if (e instanceof SearchIndexMissingError) return false;
      throw e;
    }
  }

  async markReady(organizationId: string): Promise<void> {
    if (await this.isReady(organizationId)) return;
    await this.createIndex(readyUid(organizationId));
  }

  /**
   * Create-or-ignore. The existence check before a create is only a fast path: Meilisearch accepts every
   * `POST /indexes` and fails the loser's task asynchronously with `index_already_exists` when two builders
   * race, so that outcome means the goal (the index exists) is met. Returns whether this call created it.
   */
  private async createIndex(uid: string): Promise<boolean> {
    try {
      await this.finish(
        await this.call<{ taskUid: number }>('POST', '/indexes', { uid, primaryKey: 'id' }),
        true,
      );
      return true;
    } catch (e) {
      if (e instanceof MeilisearchError && e.code === 'index_already_exists') return false;
      throw e;
    }
  }

  async markNotReady(organizationId: string): Promise<void> {
    if (!(await this.isReady(organizationId))) return;
    try {
      await this.finish(
        await this.call<{ taskUid: number }>('DELETE', `/indexes/${readyUid(organizationId)}`),
        true,
      );
    } catch (e) {
      // A concurrent caller removed it first: the goal (not ready) is met.
      if (!(e instanceof MeilisearchError && e.code === 'index_not_found')) throw e;
    }
  }

  async ensureIndex(organizationId: string): Promise<{ created: boolean }> {
    const uid = indexUid(organizationId);
    if (this.known.has(uid)) return { created: false };
    let created = false;
    try {
      await this.call('GET', `/indexes/${uid}`);
    } catch (e) {
      if (!(e instanceof SearchIndexMissingError)) throw e;
      created = await this.createIndex(uid);
    }
    await this.finish(
      await this.call<{ taskUid: number }>('PATCH', `/indexes/${uid}/settings`, SETTINGS),
      true,
    );
    this.known.add(uid);
    return { created };
  }

  async index(organizationId: string, docs: readonly SearchDocument[]): Promise<void> {
    assertSameTenant(organizationId, docs);
    if (docs.length === 0) return;
    await this.ensureIndex(organizationId);
    const uid = indexUid(organizationId);
    for (let i = 0; i < docs.length; i += PAGE)
      await this.finish(
        await this.call<{ taskUid: number }>(
          'POST',
          `/indexes/${uid}/documents?primaryKey=id`,
          docs.slice(i, i + PAGE).map(toRecord),
        ),
      );
  }

  async delete(organizationId: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const clean = ids.map((i) => assertUuid(i, 'id').toLowerCase());
    try {
      await this.ensureIndex(organizationId);
    } catch (e) {
      if (e instanceof SearchIndexMissingError) return;
      throw e;
    }
    const uid = indexUid(organizationId);
    await this.finish(
      await this.call<{ taskUid: number }>('POST', `/indexes/${uid}/documents/delete-batch`, clean),
    );
  }

  async reconcile(organizationId: string, docs: readonly SearchDocument[]): Promise<void> {
    assertSameTenant(organizationId, docs);
    await this.ensureIndex(organizationId);
    await this.index(organizationId, docs);
    const keep = new Set(docs.map((d) => d.id.toLowerCase()));
    const uid = indexUid(organizationId);
    const stale: string[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await this.call<{ results: { id: string }[] }>(
        'POST',
        `/indexes/${uid}/documents/fetch`,
        { fields: ['id'], limit: PAGE, offset },
      );
      for (const r of page.results) if (!keep.has(r.id)) stale.push(r.id);
      if (page.results.length < PAGE) break;
    }
    for (let i = 0; i < stale.length; i += PAGE)
      await this.delete(organizationId, stale.slice(i, i + PAGE));
  }

  async query(args: SearchQueryArgs): Promise<SearchHit[]> {
    const filter = buildFilter(args);
    if (filter === null) return [];
    const uid = indexUid(args.organizationId);
    const res = await this.call<{
      hits: { id: string; _rankingScore?: number; _formatted?: { body_text?: string } }[];
    }>('POST', `/indexes/${uid}/search`, {
      q: args.q,
      filter,
      limit: args.limit,
      matchingStrategy: 'all',
      showRankingScore: true,
      attributesToRetrieve: ['id'],
      attributesToCrop: ['body_text'],
      attributesToHighlight: ['body_text'],
      cropLength: 24,
      highlightPreTag: '<<',
      highlightPostTag: '>>',
    });
    return res.hits.map((h) => ({
      id: h.id,
      rank: h._rankingScore ?? 0,
      snippet: (h._formatted?.body_text ?? '').replace(/\s+/g, ' ').trim(),
    }));
  }
}
