// Migration safety rule (task 4.10, docs/deployment.md "Migration safety"): migrations are EXPAND/CONTRACT.
//
// A deploy runs the migrations while the previous release still serves, and an image rollback puts the previous
// release back on the NEW schema. So a normal (expand) migration must keep the previous release working: add tables,
// nullable columns, columns with defaults, indexes, constraints on new data. Removing or renaming what the previous
// release uses, changing a column type or making an existing column NOT NULL is a CONTRACT step: it ships in a later
// release (once no running release needs the old shape) and is marked in migration.sql with the line
//
//   -- plan:contract <why it is safe now>
//
// A contract migration is refused by check-migrations.mjs unless the operator opts in for that deploy
// (PLAN_ALLOW_CONTRACT_MIGRATION=true), which also disables the automatic image rollback.
//
// This lint flags likely contract statements. A flagged statement that is in fact compatible (e.g. it only touches a
// table created in the same migration, or an object no release uses) is acknowledged with
//
//   -- plan:expand-safe <reason>
//
// Statements on tables CREATED in the same migration are never flagged (nothing older can depend on them).

const BREAKING = [
  [
    /\bDROP\s+(TABLE|COLUMN|SCHEMA|VIEW|TYPE|MATERIALIZED\s+VIEW)\b/i,
    'drops a table, column, type or view',
  ],
  [/\bRENAME\b/i, 'renames an object'],
  [/\bALTER\s+COLUMN\s+"?[\w]+"?\s+(SET\s+DATA\s+)?TYPE\b/i, 'changes a column type'],
  [/\bALTER\s+COLUMN\s+"?[\w]+"?\s+SET\s+NOT\s+NULL\b/i, 'makes an existing column NOT NULL'],
];

const stripComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

/**
 * @param {string} sql the content of one migration.sql
 * @returns {{ contract: boolean, expandSafe: boolean, reasons: string[], breaking: boolean }}
 */
export function classifyMigration(sql) {
  const contract = /^\s*--\s*plan:contract\b/im.test(sql);
  const expandSafe = /^\s*--\s*plan:expand-safe\b\s*\S/im.test(sql);
  const body = stripComments(sql);
  const created = new Set(
    [
      ...body.matchAll(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?public"?\.)?"?(\w+)"?/gi),
    ].map((m) => m[1].toLowerCase()),
  );
  const reasons = [];
  for (const statement of body.split(';')) {
    const table =
      /\b(?:ALTER|DROP)\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?:"?public"?\.)?"?(\w+)"?/i.exec(
        statement,
      )?.[1];
    if (table && created.has(table.toLowerCase())) continue;
    for (const [re, why] of BREAKING)
      if (re.test(statement))
        reasons.push(`${why}: ${statement.trim().replace(/\s+/g, ' ').slice(0, 120)}`);
  }
  return {
    contract,
    expandSafe,
    reasons,
    breaking: contract || (reasons.length > 0 && !expandSafe),
  };
}
