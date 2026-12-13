import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The table inventory: every model of `packages/database/prisma/schema.prisma` (the migrations are checked against it
 * by the database package's schema-consistency test). A model with an `organizationId` field is a tenant table.
 */
export const SCHEMA_PATH = fileURLToPath(
  new URL('../../../packages/database/prisma/schema.prisma', import.meta.url),
);

export interface TableInfo {
  model: string;
  /** SQL table name (`@@map`). */
  table: string;
  /** Has an `organization_id` column. */
  tenant: boolean;
  /** Has a single-column `id` primary key. */
  hasId: boolean;
}

export function tables(source = readFileSync(SCHEMA_PATH, 'utf8')): TableInfo[] {
  const out: TableInfo[] = [];
  for (const m of source.replace(/\r\n/g, '\n').matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const body = m[2]!;
    out.push({
      model: m[1]!,
      table: /@@map\("([^"]+)"\)/.exec(body)?.[1] ?? m[1]!,
      tenant: /^\s+organizationId\s/m.test(body),
      hasId: /^\s+id\s+String\s+@id\b/m.test(body),
    });
  }
  return out.sort((a, b) => a.table.localeCompare(b.table));
}
