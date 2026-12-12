/**
 * CSV encoding for the audit export (RFC 4180 plus spreadsheet formula-injection defence).
 *
 * A cell that a spreadsheet would read as a formula (it starts with `=`, `+`, `-`, `@`, TAB or CR) is
 * prefixed with a single quote so it is shown as text and never executed (OWASP "CSV injection").
 */
const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return NEEDS_QUOTES.test(text) || text.startsWith("'") ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvLine(cells: readonly unknown[]): string {
  return cells.map(csvCell).join(',') + '\r\n';
}

export const AUDIT_CSV_COLUMNS = [
  'id',
  'created_at',
  'operation',
  'outcome',
  'actor_user_id',
  'resource_type',
  'resource_id',
  'resource_revision',
  'correlation_id',
  'summary',
] as const;
