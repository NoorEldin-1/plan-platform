export type DateOrder = 'dmy' | 'mdy';
const digits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).trim();
const iso = (y: number, m: number, d: number): string | null => {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (
    y < 2000 ||
    y > 2100 ||
    t.getUTCFullYear() !== y ||
    t.getUTCMonth() !== m - 1 ||
    t.getUTCDate() !== d
  )
    return null;
  return t.toISOString().slice(0, 10);
};
const parts = (cell: unknown): [number, number, number] | null => {
  const m = digits(String(cell ?? '')).match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  return m
    ? [Number(m[1]), Number(m[2]), Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3])]
    : null;
};
export function parseDateCell(cell: unknown, order: DateOrder): string | null {
  if (cell instanceof Date) {
    return Number.isNaN(cell.getTime())
      ? null
      : iso(cell.getUTCFullYear(), cell.getUTCMonth() + 1, cell.getUTCDate());
  }
  const y = digits(String(cell ?? '')).match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?:[T ].*)?$/);
  if (y) return iso(Number(y[1]), Number(y[2]), Number(y[3]));
  const p = parts(cell);
  if (!p) return null;
  return order === 'dmy' ? iso(p[2], p[1], p[0]) : iso(p[2], p[0], p[1]);
}
export function detectDateOrder(cells: readonly unknown[]): DateOrder | 'ambiguous' {
  let seen = false,
    dmy = false,
    mdy = false;
  for (const c of cells) {
    const p = parts(c);
    if (!p) continue;
    seen = true;
    if (p[0] > 12) dmy = true;
    if (p[1] > 12) mdy = true;
  }
  if (!seen) return 'dmy';
  return dmy === mdy ? 'ambiguous' : dmy ? 'dmy' : 'mdy';
}
export function parseTimeCell(cell: unknown): string | null {
  const two = (n: number) => String(n).padStart(2, '0');
  if (cell instanceof Date) return `${two(cell.getUTCHours())}:${two(cell.getUTCMinutes())}`;
  if (typeof cell === 'number' && cell >= 0 && cell < 1) {
    const min = Math.round(cell * 1440) % 1440;
    return `${two(Math.floor(min / 60))}:${two(min % 60)}`;
  }
  const m = digits(String(cell ?? '')).match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm|ص|م)?$/i);
  if (!m || (!m[2] && !m[3])) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0),
    half = m[3]?.toLowerCase();
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half === 'pm' || half === 'م' ? 12 : 0);
  }
  return h > 23 || min > 59 ? null : `${two(h)}:${two(min)}`;
}
