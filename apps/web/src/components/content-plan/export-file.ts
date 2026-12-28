import { toCsv } from '@plan/validation';
import type { PlanPost } from '../../lib/api/content-plan';
import { CHANNEL_INFO, type Column } from './plan-logic';

export interface ExportText {
  /** Column names in the person's language: the import recognises the same names. */
  column: (c: Column) => string;
  type: (t: PlanPost['type']) => string;
  status: (s: PlanPost['status']) => string;
  project: (p: PlanPost) => string | null;
  product: string;
  platform: string;
  ownCaption: string;
  link: string;
  planSheet: string;
  platformSheet: string;
}
export const ID_HEADER = 'Plane ID';
type Cell = string | number | Date;
export interface ExportTable {
  header: string[];
  rows: Cell[][];
}

/** The posts with the chosen columns, and always their id: with it an edited file updates the same posts. */
export function exportTable(
  posts: readonly PlanPost[],
  columns: readonly Column[],
  text: ExportText,
): ExportTable {
  const both = columns.includes('target') && posts.some((p) => p.projectId && p.product);
  const cell: Record<Column, (p: PlanPost) => Cell> = {
    date: (p) => new Date(`${p.plannedDate}T00:00:00Z`),
    time: (p) => p.plannedTime ?? '',
    channels: (p) => p.channels.map((c) => CHANNEL_INFO[c.channel].name).join(', '),
    type: (p) => text.type(p.type),
    heading: (p) => p.heading,
    caption: (p) => p.caption,
    target: (p) => (p.projectId ? (text.project(p) ?? '') : (p.product ?? '')),
    hashtags: (p) => p.hashtags,
    imageBrief: (p) => p.imageBrief,
    designUrl: (p) => p.designUrl ?? '',
    status: (p) => text.status(p.status),
    notes: (p) => p.notes,
    owner: (p) => p.owner?.displayName ?? '',
    rating: (p) => p.rating ?? '',
    views: (p) => (p.channels.some((c) => c.views !== null) ? p.views : ''),
    engagement: (p) => (p.channels.some((c) => c.engagement !== null) ? p.engagement : ''),
  };
  return {
    header: [...columns.map(text.column), ...(both ? [text.product] : []), ID_HEADER],
    rows: posts.map((p) => [
      ...columns.map((c) => cell[c](p)),
      ...(both ? [p.projectId ? (p.product ?? '') : ''] : []),
      p.id,
    ]),
  };
}

export function platformTable(posts: readonly PlanPost[], text: ExportText): ExportTable {
  return {
    header: [
      text.column('date'),
      text.column('heading'),
      text.platform,
      text.column('status'),
      text.ownCaption,
      text.link,
      text.column('views'),
      text.column('engagement'),
      ID_HEADER,
    ],
    rows: posts.flatMap((p) =>
      p.channels.map((c) => [
        new Date(`${p.plannedDate}T00:00:00Z`),
        p.heading,
        CHANNEL_INFO[c.channel].name,
        text.status(
          c.state === 'published' ? 'published' : c.state === 'failed' ? 'failed' : 'scheduled',
        ),
        c.caption ?? '',
        c.url ?? '',
        c.views ?? '',
        c.engagement ?? '',
        p.id,
      ]),
    ),
  };
}

const asText = (c: Cell): string => (c instanceof Date ? c.toISOString().slice(0, 10) : String(c));
export const csvOf = (t: ExportTable): string =>
  toCsv([t.header, ...t.rows.map((r) => r.map(asText))]);

const WIDE = 40;
export async function xlsxOf(
  tables: readonly { name: string; table: ExportTable }[],
  rightToLeft: boolean,
): Promise<Blob> {
  // Same reason as the reader: the default build starts workers, which the page's CSP refuses.
  const { default: write } = await import('write-excel-file/universal-single-thread');
  const cell = (value: Cell) =>
    value === ''
      ? null
      : value instanceof Date
        ? { value, type: Date, format: 'yyyy-mm-dd' }
        : typeof value === 'number'
          ? { value, type: Number }
          : { value, type: String, wrap: true, alignVertical: 'top' as const };
  return write(
    tables.map(({ name, table }) => ({
      sheet: name,
      rightToLeft,
      stickyRowsCount: 1,
      columns: table.header.map((h, i) => ({
        width: Math.min(
          WIDE,
          Math.max(12, h.length + 2, ...table.rows.slice(0, 50).map((r) => asText(r[i]!).length)),
        ),
      })),
      data: [
        table.header.map((value) => ({ value, type: String, fontWeight: 'bold' as const })),
        ...table.rows.map((r) => r.map(cell)),
      ],
    })),
  ).toBlob();
}

/** Hands a file to the browser's own download. */
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
