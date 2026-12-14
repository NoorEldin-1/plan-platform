import { suQuery, type World } from './world.js';

/**
 * Columns that may legitimately hold an id the caller SENT (it names what was attempted, it reveals nothing the
 * caller did not already have). Everything else must stay inside its tenant.
 */
export const SWEEP_ALLOWED: Readonly<Record<string, string>> = {
  'audit_logs.resource_id': 'a denied attempt is audited with the id the caller sent',
  'ai_index_queue.source_id':
    'the id an event of the org named; the API indexes it only through an organization-filtered read, so a foreign id embeds nothing and its queue row is dropped (ai.retrieval.service.ts)',
};

/**
 * Whole-database oracles, run as the superuser after an attack phase.
 *
 * crossTenantReferences: every UUID column of every tenant table is compared with the ids of every tenant table's
 * rows; a value that is the id of a row of ANOTHER organization is a cross-tenant reference (an IDOR that got
 * written). Users are global (no organization), so user ids never count.
 */
export async function crossTenantReferences(w: World): Promise<string[]> {
  const c = await w.su.connect();
  try {
    const tables = (
      await c.query<{ t: string }>(
        `SELECT c.table_name AS t FROM information_schema.columns c
          WHERE c.table_schema = 'public' AND c.column_name = 'organization_id'
            AND EXISTS (SELECT 1 FROM information_schema.columns i WHERE i.table_schema = 'public'
                         AND i.table_name = c.table_name AND i.column_name = 'id' AND i.data_type = 'uuid')`,
      )
    ).rows.map((r) => r.t);
    await c.query('BEGIN');
    await c.query('CREATE TEMP TABLE sec_ids (id uuid, org uuid, t text) ON COMMIT DROP');
    for (const t of tables)
      await c.query(`INSERT INTO sec_ids SELECT id, organization_id, $1 FROM "${t}"`, [t]);
    await c.query('CREATE INDEX ON sec_ids (id)');
    const cols = (
      await c.query<{ t: string; col: string; arr: boolean }>(
        `SELECT table_name AS t, column_name AS col, data_type = 'ARRAY' AS arr
           FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name NOT IN ('id', 'organization_id')
            AND (data_type = 'uuid' OR (data_type = 'ARRAY' AND udt_name = '_uuid'))
            AND table_name IN (SELECT table_name FROM information_schema.columns
                                WHERE table_schema = 'public' AND column_name = 'organization_id')`,
      )
    ).rows;
    const out: string[] = [];
    for (const { t, col, arr } of cols) {
      if (SWEEP_ALLOWED[`${t}.${col}`]) continue;
      const join = arr ? `s.id = ANY (x."${col}")` : `s.id = x."${col}"`;
      const r = await c.query<{ n: number; sample: string | null }>(
        `SELECT count(*)::int AS n, min(s.t || ':' || s.id::text) AS sample
           FROM "${t}" x JOIN sec_ids s ON ${join} WHERE s.org <> x.organization_id`,
      );
      if (r.rows[0]!.n > 0) out.push(`${t}.${col} -> ${r.rows[0]!.sample} (${r.rows[0]!.n})`);
    }
    await c.query('ROLLBACK');
    return out;
  } finally {
    c.release();
  }
}

/** A digest of every row of one organization, per tenant table: equal digests = nothing changed. */
export async function tenantDigest(w: World, orgId: string): Promise<Record<string, string>> {
  const tables = await suQuery<{ t: string }>(
    w,
    `SELECT table_name AS t FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'organization_id' ORDER BY 1`,
  );
  const out: Record<string, string> = {};
  for (const { t } of tables) {
    const [r] = await suQuery<{ d: string | null }>(
      w,
      `SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS d FROM "${t}" x WHERE organization_id = $1`,
      [orgId],
    );
    out[t] = r?.d ?? '';
  }
  return out;
}

export function changedTables(
  before: Record<string, string>,
  after: Record<string, string>,
): string[] {
  return Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
}
