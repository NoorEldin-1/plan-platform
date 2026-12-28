import { parseDateCell, parseTimeCell, type DateOrder } from './dates.js';
import { planImportRowData, type PlanImportRowData } from './schemas.js';
import { findChannel, findStatus, findType, fold, type PlanChannel } from './vocab.js';

export const IMPORT_FIELDS = [
  'id',
  'date',
  'time',
  'channels',
  'type',
  'heading',
  'caption',
  'target',
  'hashtags',
  'imageBrief',
  'designUrl',
  'status',
  'notes',
  'owner',
  'rating',
  'views',
  'engagement',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
/** The field of each column, by position; null = ignored column. */
export type ColumnMapping = readonly (ImportField | null)[];
export const VALUE_FIELDS = ['channels', 'type', 'status', 'target', 'owner'] as const;
export type ValueField = (typeof VALUE_FIELDS)[number];
/**
 * What a cell text means, by `valueKey`: a platform, type or status key, a membership id, or for `target`
 * `company`, `product` (keep the text as the product) or `project:<id>`. null = ignore the value.
 */
export type ValueMapping = Partial<Record<ValueField, Record<string, string | null>>>;
export interface KnownNames {
  projects: readonly { id: string; names: readonly string[] }[];
  owners: readonly { id: string; name: string }[];
}

export type IssueLevel = 'error' | 'warning';
export type IssueCode =
  | 'date_missing'
  | 'date_invalid'
  | 'heading_missing'
  | 'too_long'
  | 'post_unknown'
  | 'target_unknown'
  | 'channel_required'
  | 'time_invalid'
  | 'link_invalid'
  | 'link_missing'
  | 'channel_unknown'
  | 'type_unknown'
  | 'status_unknown'
  | 'owner_unknown'
  | 'x_too_long'
  | 'counts_need_one_channel'
  | 'number_invalid';
export interface RowIssue {
  level: IssueLevel;
  code: IssueCode;
  field: ImportField | null;
}
export const X_LIMIT = 280;

const HEADERS: Record<ImportField, readonly string[]> = {
  id: ['Plane ID'],
  date: ['date', 'post date', 'publish date', 'التاريخ', 'تاريخ', 'تاريخ النشر'],
  time: ['time', 'post time', 'publish time', 'الوقت', 'الساعة', 'وقت النشر'],
  channels: ['platforms', 'platform', 'channels', 'channel', 'المنصات', 'المنصة'],
  type: ['type', 'post type', 'format', 'نوع البوست', 'نوع المنشور', 'النوع'],
  heading: ['heading', 'headline', 'title', 'الهيدينج', 'العنوان', 'عنوان'],
  caption: ['caption', 'text', 'copy', 'الكابشن', 'النص', 'نص المنشور'],
  target: [
    'project',
    'product',
    'course',
    'project or product',
    'اسم الكورس',
    'المشروع',
    'المنتج',
    'المشروع أو المنتج',
  ],
  hashtags: ['hashtags', 'hashtag', 'tags', 'هاشتاجات', 'الهاشتاجات', 'الوسوم'],
  imageBrief: ['image description', 'image brief', 'visual', 'وصف الصورة'],
  designUrl: ['design link', 'design url', 'design', 'رابط التصميم'],
  status: ['status', 'publish status', 'حالة النشر', 'الحالة'],
  notes: ['notes', 'note', 'ملاحظات', 'الملاحظات'],
  owner: ['owner', 'responsible', 'assignee', 'المسؤول', 'المسئول'],
  rating: ['rating', 'التقييم'],
  views: ['views', 'المشاهدات'],
  engagement: ['engagement', 'التفاعل'],
};
const byHeader = new Map(
  IMPORT_FIELDS.flatMap((f) => HEADERS[f].map((h) => [fold(h), f] as const)),
);

export function suggestMapping(headers: readonly unknown[]): (ImportField | null)[] {
  const used = new Set<ImportField>();
  return headers.map((h) => {
    const field = byHeader.get(fold(cellText(h)));
    if (!field || used.has(field)) return null;
    used.add(field);
    return field;
  });
}
export const headerSignature = (headers: readonly unknown[]): string =>
  headers
    .map((h) => fold(cellText(h)))
    .join('|')
    .slice(0, 4_000);

/** Text of a cell as a person sees it. */
export function cellText(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date)
    return Number.isNaN(cell.getTime()) ? '' : cell.toISOString().slice(0, 10);
  return (
    typeof cell === 'string'
      ? cell
      : typeof cell === 'object'
        ? JSON.stringify(cell)
        : String(cell as number)
  ).trim();
}
export const valueKey = (text: string): string => fold(text) || text.trim();
const parts = (text: string, by: RegExp): string[] =>
  text
    .split(by)
    .map((v) => v.trim())
    .filter(Boolean);
/** The platforms written in one cell: "Instagram + Facebook", "X، TikTok", "انستجرام وفيسبوك". */
export const splitValues = (cell: unknown): string[] =>
  parts(cellText(cell), /[,،;؛|\n]+/)
    .flatMap((v) => {
      // "X / Twitter" is one platform, "N/A" is none: a sign separates only when a platform stands beside it.
      const beside = findChannel(v) ? [v] : parts(v, /[+&/\\]+/);
      return beside.some((x) => findChannel(x)) ? beside : [v];
    })
    .flatMap((v) => {
      const joined = findChannel(v) ? [v] : parts(v, /\s+(?:and\s+|و\s*)/i);
      return joined.every((x) => findChannel(x)) ? joined : [v];
    });

export function safeLink(cell: unknown): string | null {
  const text = cellText(cell);
  const url = /^https?:\/\//i.test(text)
    ? text
    : /^[\w-]+(\.[\w-]+)+([/?#]\S*)?$/.test(text)
      ? `https://${text}`
      : null;
  if (!url || /\s/.test(url)) return null;
  return URL.canParse(url) ? url : null;
}

function suggestValue(field: ValueField, text: string, known: KnownNames): string | null {
  switch (field) {
    case 'channels':
      return findChannel(text);
    case 'type':
      return findType(text);
    case 'status':
      return findStatus(text);
    case 'owner': {
      const hits = known.owners.filter((o) => valueKey(o.name) === valueKey(text));
      return hits.length === 1 ? hits[0]!.id : null; // two people with one name: ask, never guess
    }
    case 'target': {
      const hits = known.projects.filter((p) =>
        p.names.some((n) => valueKey(n) === valueKey(text)),
      );
      return hits.length === 1 ? `project:${hits[0]!.id}` : 'product';
    }
  }
}

export interface CollectedValue {
  key: string;
  text: string;
  count: number;
  suggested: string | null;
}
const cellOf = (cells: readonly unknown[], mapping: ColumnMapping, field: ImportField): unknown => {
  const i = mapping.indexOf(field);
  return i < 0 ? undefined : cells[i];
};

/** Each distinct text of the fields that need a decision, with its row count and a suggestion. */
export function collectValues(
  rows: readonly (readonly unknown[])[],
  mapping: ColumnMapping,
  known: KnownNames = { projects: [], owners: [] },
): Record<ValueField, CollectedValue[]> {
  const out = {} as Record<ValueField, CollectedValue[]>;
  for (const field of VALUE_FIELDS) {
    const seen = new Map<string, CollectedValue>();
    for (const cells of rows) {
      const cell = cellOf(cells, mapping, field);
      const texts = field === 'channels' ? splitValues(cell) : [cellText(cell)].filter(Boolean);
      for (const key of new Set(texts.map(valueKey))) {
        const text = texts.find((t) => valueKey(t) === key)!;
        const had = seen.get(key);
        if (had) had.count++;
        else seen.set(key, { key, text, count: 1, suggested: suggestValue(field, text, known) });
      }
    }
    out[field] = [...seen.values()].sort((a, b) => b.count - a.count);
  }
  return out;
}

/** Rules the server repeats on the staged data. `isUpdate`: a missing cell keeps what the post has. */
export function rowIssues(data: Record<string, unknown>, isUpdate = false): RowIssue[] {
  const issues: RowIssue[] = [];
  const add = (level: IssueLevel, code: IssueCode, field: ImportField | null) =>
    issues.push({ level, code, field });
  if (data.plannedDate === undefined && !isUpdate) add('error', 'date_missing', 'date');
  if (!data.heading && !isUpdate && data.status !== 'idea')
    add('error', 'heading_missing', 'heading');
  const parsed = planImportRowData.safeParse(data);
  if (!parsed.success) {
    const names: Record<string, ImportField> = {
      plannedDate: 'date',
      plannedTime: 'time',
      projectId: 'target',
      product: 'target',
      ownerMembershipId: 'owner',
    };
    for (const key of new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')))) {
      const field = names[key] ?? (IMPORT_FIELDS as readonly string[]).find((f) => f === key);
      add(
        'error',
        key === 'plannedDate' ? 'date_invalid' : 'too_long',
        (field as ImportField | undefined) ?? null,
      );
    }
    return issues;
  }
  const d: PlanImportRowData = parsed.data;
  const x = d.channels?.find((c) => c.channel === 'x');
  if (x && !x.caption && (d.caption?.length ?? 0) > X_LIMIT)
    add('warning', 'x_too_long', 'caption');
  return issues;
}

const wholeNumber = (cell: unknown): number | null => {
  const text = cellText(cell)
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[,٬\s]/g, '');
  return /^\d+(\.0+)?$/.test(text) && Number(text) <= 2_000_000_000 ? Number(text) : null;
};

export interface BuiltRow {
  postId: string | null;
  data: Record<string, unknown>;
  issues: RowIssue[];
}

/** Turns the cells of one row into post data. An empty cell is left out, so an update never wipes a field. */
export function buildRow(
  cells: readonly unknown[],
  mapping: ColumnMapping,
  values: ValueMapping,
  options: { order?: DateOrder; known?: KnownNames } = {},
): BuiltRow {
  const known = options.known ?? { projects: [], owners: [] };
  const data: Record<string, unknown> = {};
  const issues: RowIssue[] = [];
  const warn = (code: IssueCode, field: ImportField) =>
    issues.push({ level: 'warning', code, field });
  const cell = (f: ImportField) => cellOf(cells, mapping, f);
  const text = (f: ImportField) => cellText(cell(f));
  /** undefined = nobody knows this value; null = the person chose to ignore it. */
  const meaning = (field: ValueField, value: string): string | null | undefined => {
    const chosen = values[field]?.[valueKey(value)];
    return chosen !== undefined ? chosen : (suggestValue(field, value, known) ?? undefined);
  };

  let postId: string | null = null;
  const rawId = text('id').toLowerCase();
  if (rawId) {
    if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(rawId)) postId = rawId;
    else issues.push({ level: 'error', code: 'post_unknown', field: 'id' });
  }
  const date = parseDateCell(cell('date'), options.order ?? 'dmy');
  if (date) data.plannedDate = date;
  else if (text('date')) issues.push({ level: 'error', code: 'date_invalid', field: 'date' });
  if (text('time') || cell('time') instanceof Date) {
    const time = parseTimeCell(cell('time'));
    if (time) data.plannedTime = time;
    else warn('time_invalid', 'time');
  }
  for (const f of ['heading', 'caption', 'hashtags', 'imageBrief', 'notes'] as const) {
    if (text(f)) data[f] = f === 'heading' ? text(f).replace(/\s+/g, ' ') : text(f);
  }
  if (text('designUrl')) {
    const url = safeLink(cell('designUrl'));
    if (url) data.designUrl = url;
    else warn('link_invalid', 'designUrl');
  }
  for (const f of ['type', 'status'] as const) {
    if (!text(f)) continue;
    const value = meaning(f, text(f));
    if (value) data[f] = value;
    else if (value === undefined) warn(f === 'type' ? 'type_unknown' : 'status_unknown', f);
  }
  if (text('target')) {
    const value = meaning('target', text('target'));
    if (value === 'product') data.product = text('target');
    else if (value?.startsWith('project:')) data.projectId = value.slice(8);
  }
  if (text('owner')) {
    const value = meaning('owner', text('owner'));
    if (value) data.ownerMembershipId = value;
    else if (value === undefined) warn('owner_unknown', 'owner');
  }
  const found = splitValues(cell('channels')).map((v) => meaning('channels', v));
  if (found.includes(undefined)) warn('channel_unknown', 'channels');
  const channels = [...new Set(found.filter((c): c is string => !!c))].map(
    (channel): Record<string, unknown> => ({ channel: channel as PlanChannel }),
  );
  if (text('rating')) {
    const n = wholeNumber(cell('rating'));
    if (n !== null && n >= 1 && n <= 5) data.rating = n;
    else warn('number_invalid', 'rating');
  }
  for (const f of ['views', 'engagement'] as const) {
    if (!text(f)) continue;
    const n = wholeNumber(cell(f));
    if (n === null) warn('number_invalid', f);
    else if (channels.length === 1) channels[0]![f] = n;
    else if (n > 0) warn('counts_need_one_channel', f);
  }
  if (channels.length > 0) data.channels = channels;
  else if (data.status === 'published' && !postId) {
    data.status = 'scheduled';
    warn('channel_unknown', 'channels');
  }
  const badDate = issues.some((i) => i.code === 'date_invalid');
  issues.push(
    ...rowIssues(data, postId !== null).filter((i) => !(badDate && i.code === 'date_missing')),
  );
  return { postId, data, issues };
}
