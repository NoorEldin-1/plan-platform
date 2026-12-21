import {
  assertUuid,
  type SearchAdapter,
  type SearchHit,
  type SearchQueryArgs,
  type DepartmentReach,
} from './types.js';
import { normalizedSql, searchTerms } from './normalize.js';

/** Runs one parameterised statement inside the caller's tenant transaction (RLS context already set). */
export type SqlRunner = (sql: string, params: unknown[]) => Promise<unknown[]>;

/** Pure data: the SQL fragment a reach allows (`null` means nothing is reachable). */
function reachSql(reach: DepartmentReach, column: string, params: unknown[]): string | null {
  if (reach === 'all') return 'TRUE';
  const ids = reach.departmentIds.map((d) => assertUuid(d, 'departmentId'));
  if (ids.length === 0) return null;
  params.push(ids);
  return `${column} = ANY($${params.length}::uuid[])`;
}

/**
 * Default adapter: PostgreSQL full-text search over `knowledge_documents` (generated `search_vector`, 'simple'
 * config), OR'd with an Arabic-aware normalized substring match of the query stems (see normalize.ts). The table IS the index, so index / delete / reconcile are no-ops. The tenant and visibility filters are
 * part of the statement; the SqlRunner must run inside the tenant's RLS transaction (defence in depth).
 */
export class PostgresSearchAdapter implements SearchAdapter {
  readonly name = 'postgres' as const;
  constructor(private readonly run: SqlRunner) {}

  async isReady(): Promise<boolean> {
    return true;
  }
  async markReady(): Promise<void> {}
  async markNotReady(): Promise<void> {}
  async ensureIndex(): Promise<{ created: boolean }> {
    return { created: false };
  }
  async index(): Promise<void> {}
  async delete(): Promise<void> {}
  async reconcile(): Promise<void> {}

  async query(args: SearchQueryArgs): Promise<SearchHit[]> {
    const orgId = assertUuid(args.organizationId, 'organizationId');
    const membershipId = assertUuid(args.visibility.membershipId, 'membershipId');
    const params: unknown[] = [orgId, args.q];
    const read = reachSql(args.visibility.read, 'd."department_id"', params);
    if (read === null) return [];
    params.push(membershipId);
    const me = `$${params.length}::uuid`;
    const manage = reachSql(args.visibility.manage, 'd."department_id"', params) ?? 'FALSE';
    let kind = '';
    if (args.kind) {
      params.push(args.kind);
      kind = `AND d."kind" = $${params.length}`;
    }
    // Arabic-aware match (ASSIST-11): every query stem occurs in the normalized title + body. Either this or the
    // full-text match qualifies a row; a normalized title match ranks first.
    const terms = searchTerms(args.q);
    let fuzzy = 'FALSE';
    let titleBoost = '0';
    if (terms.length > 0) {
      params.push(terms);
      const t = `$${params.length}::text[]`;
      const all = (expr: string) =>
        `NOT EXISTS (SELECT 1 FROM unnest(${t}) v WHERE strpos(${normalizedSql(expr)}, v) = 0)`;
      fuzzy = all(`d."title" || ' ' || d."body_text"`);
      titleBoost = `CASE WHEN ${all('d."title"')} THEN 1 ELSE 0 END`;
    }
    params.push(args.limit);
    const sql = `
      SELECT d."id"::text AS id,
             (ts_rank_cd(d."search_vector", query) + ${titleBoost})::float8 AS rank,
             ts_headline('simple'::regconfig, d."body_text", query,
               'MaxFragments=1, MaxWords=24, MinWords=6, StartSel=<<, StopSel=>>') AS snippet
      FROM "knowledge_documents" d, websearch_to_tsquery('simple'::regconfig, $2) query
      WHERE d."organization_id" = $1::uuid
        AND (d."search_vector" @@ query OR ${fuzzy})
        AND (${read})
        AND (d."status" = 'published' OR d."author_membership_id" = ${me}
             OR d."reviewer_membership_id" = ${me} OR (${manage}))
        ${kind}
      ORDER BY rank DESC, d."id"
      LIMIT $${params.length}`;
    const rows = (await this.run(sql, params)) as { id: string; rank: number; snippet: string }[];
    return rows.map((r) => ({ id: r.id, rank: Number(r.rank), snippet: r.snippet }));
  }
}
