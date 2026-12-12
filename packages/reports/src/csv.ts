import type { ReportResult } from './types.js';

/**
 * CSV encoding (RFC 4180 plus spreadsheet formula-injection defence): a cell a spreadsheet would read as a formula
 * (first non-whitespace character `=`, `+`, `-` or `@`, or a leading TAB or CR) is prefixed with a single quote. Plain numbers (including negative money such as
 * `-150.50`) are data, not formulas, and stay untouched.
 */
const FORMULA_START = /^(?:\s*[=+\-@]|[\t\r])/;
const NUMBER = /^-?\d+(\.\d+)?$/;
const NEEDS_QUOTES = /[",\r\n]/;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : String(value);
  if (FORMULA_START.test(text) && !NUMBER.test(text)) text = `'${text}`;
  return NEEDS_QUOTES.test(text) || text.startsWith("'") ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvLine = (cells: readonly unknown[]): string => cells.map(csvCell).join(',') + '\r\n';

/** UTF-8 byte order mark: spreadsheets then read Arabic text correctly. */
const BOM = '\uFEFF';

/** The report as CSV: a header of column keys, the data rows, then one TOTAL row per total (per currency). */
export function reportToCsv(result: ReportResult): string {
  const keys = result.columns.map((c) => c.key);
  let out = BOM + csvLine(keys);
  for (const row of result.rows) out += csvLine(keys.map((k) => row[k] ?? null));
  for (const total of result.totals) {
    out += csvLine(
      keys.map((k, i) => {
        if (i === 0) return 'TOTAL';
        if (k === 'currency') return total.currency;
        return total.values[k] ?? null;
      }),
    );
  }
  return out;
}
