import {
  buildRow,
  cellText,
  collectValues,
  detectDateOrder,
  IMPORT_CHUNK_BYTES,
  IMPORT_CHUNK_ROWS,
  IMPORT_FIELDS,
  parseDateCell,
  parseTimeCell,
  suggestMapping,
  valueKey,
  VALUE_FIELDS,
  type BuiltRow,
  type CollectedValue,
  type DateOrder,
  type ImportField,
  type KnownNames,
  type RowIssue,
  type StagePlanRowsBody,
  type ValueField,
  type ValueMapping,
} from '@plan/validation';
import type { ImportPreview, ImportPreviewRow } from '../../../lib/api/content-plan';
import { tableOf, type RawSheet, type Table, type TableRow } from './read-file';

export type Step = 'file' | 'columns' | 'values' | 'review' | 'confirm';
export const STEPS: readonly Step[] = ['file', 'columns', 'values', 'review', 'confirm'];
export type RowAction = 'insert' | 'update' | 'skip';
/** What was typed over a cell. `target` holds `company`, `project:<id>` or `product:<text>`, `owner` a membership id. */
export type Fixes = Partial<Record<ImportField, string>>;

export interface WizardState {
  step: Step;
  fileName: string;
  sheets: RawSheet[];
  sheet: number;
  table: Table | null;
  mapping: (ImportField | null)[];
  /** The choices came from an earlier import of a sheet with the same headers. */
  remembered: boolean;
  order: DateOrder | null;
  values: ValueMapping;
  /** First and last month to import, when the sheet holds more rows than one import takes. */
  range: { from: string; to: string } | null;
  fixes: Record<number, Fixes>;
  ignored: Record<number, true>;
  actions: Record<number, RowAction>;
}
export const initialState: WizardState = {
  step: 'file',
  fileName: '',
  sheets: [],
  sheet: 0,
  table: null,
  mapping: [],
  remembered: false,
  order: null,
  values: {},
  range: null,
  fixes: {},
  ignored: {},
  actions: {},
};

export interface Remembered {
  columns: (ImportField | null)[];
  values: ValueMapping;
  order: DateOrder | null;
}
export type WizardEvent =
  | { type: 'loaded'; fileName: string; sheets: RawSheet[] }
  | { type: 'sheet'; index: number }
  | { type: 'recall'; choices: Remembered }
  | { type: 'column'; index: number; field: ImportField | null }
  | { type: 'order'; order: DateOrder }
  | { type: 'range'; range: { from: string; to: string } }
  | { type: 'value'; field: ValueField; key: string; value: string | null | undefined }
  | { type: 'fix'; rowNo: number; field: ImportField; value: string }
  | { type: 'ignore'; rowNos: readonly number[]; on: boolean }
  | { type: 'action'; rowNos: readonly number[]; action: RowAction }
  | { type: 'step'; step: Step }
  | { type: 'reset' };

const openSheet = (s: WizardState, index: number): WizardState => {
  const table = tableOf(s.sheets[index]?.data ?? []);
  return {
    ...initialState,
    fileName: s.fileName,
    sheets: s.sheets,
    sheet: index,
    table,
    mapping: table ? suggestMapping(table.headers) : [],
  };
};

/** Every choice of the wizard. Going back keeps them; a new column choice keeps what was fixed or ignored by hand. */
export function wizard(s: WizardState, e: WizardEvent): WizardState {
  switch (e.type) {
    case 'loaded': {
      const next = { ...s, fileName: e.fileName, sheets: e.sheets };
      const first = e.sheets.findIndex((x) => tableOf(x.data));
      return openSheet(next, Math.max(first, 0));
    }
    case 'sheet':
      return e.index === s.sheet ? s : openSheet(s, e.index);
    case 'recall':
      // The answer may come late: what the person chose meanwhile wins.
      if (
        !s.table ||
        Object.keys(s.values).length > 0 ||
        JSON.stringify(s.mapping) !== JSON.stringify(suggestMapping(s.table.headers))
      )
        return s;
      return {
        ...s,
        mapping: e.choices.columns,
        values: e.choices.values,
        order: e.choices.order,
        remembered: true,
      };
    case 'column':
      return {
        ...s,
        remembered: false,
        mapping: s.mapping.map((f, i) =>
          i === e.index ? e.field : e.field !== null && f === e.field ? null : f,
        ),
      };
    case 'order':
      return { ...s, order: e.order };
    case 'range':
      return { ...s, range: e.range };
    case 'value': {
      const field = { ...s.values[e.field] };
      if (e.value === undefined) delete field[e.key];
      else field[e.key] = e.value;
      return { ...s, values: { ...s.values, [e.field]: field } };
    }
    case 'fix':
      return {
        ...s,
        fixes: { ...s.fixes, [e.rowNo]: { ...s.fixes[e.rowNo], [e.field]: e.value } },
      };
    case 'ignore': {
      const ignored = { ...s.ignored };
      for (const n of e.rowNos) {
        if (e.on) ignored[n] = true;
        else delete ignored[n];
      }
      return { ...s, ignored };
    }
    case 'action': {
      const actions = { ...s.actions };
      for (const n of e.rowNos) actions[n] = e.action;
      return { ...s, actions };
    }
    case 'step':
      return { ...s, step: e.step };
    case 'reset':
      return initialState;
  }
}

/** Choices stored with an earlier import, read back defensively: they come from the database as loose JSON. */
export function readRemembered(raw: unknown, width: number): Remembered | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { columns, values, order } = raw as Record<string, unknown>;
  const known = IMPORT_FIELDS as readonly unknown[];
  if (!Array.isArray(columns) || columns.length !== width) return null;
  if (!columns.every((c) => c === null || known.includes(c))) return null;
  const used = columns.filter((c) => c !== null);
  if (new Set(used).size !== used.length) return null;
  const clean: ValueMapping = {};
  for (const field of VALUE_FIELDS) {
    const v = (values as Record<string, unknown> | undefined)?.[field];
    if (typeof v !== 'object' || v === null) continue;
    clean[field] = Object.fromEntries(
      Object.entries(v).filter(([, x]) => x === null || typeof x === 'string'),
    ) as Record<string, string | null>;
  }
  return {
    columns: columns as (ImportField | null)[],
    values: clean,
    order: order === 'dmy' || order === 'mdy' ? order : null,
  };
}

// ---- derived ----

const dateCells = (s: WizardState): unknown[] => {
  const i = s.mapping.indexOf('date');
  return i < 0 ? [] : (s.table?.rows ?? []).map((r) => r.cells[i]);
};
/** Day or month first. null = the file does not tell (03/04 only): the person has to. */
export function dateOrder(s: WizardState): DateOrder | null {
  const found = detectDateOrder(dateCells(s));
  return found === 'ambiguous' ? s.order : found;
}
export const isAmbiguous = (s: WizardState): boolean =>
  detectDateOrder(dateCells(s)) === 'ambiguous';
/** A date of the file that reads two ways, to ask about. */
export const ambiguousSample = (s: WizardState): string =>
  cellText(
    dateCells(s).find((c) => {
      const d = parseDateCell(c, 'dmy');
      return typeof c === 'string' && d !== null && d !== parseDateCell(c, 'mdy');
    }),
  );

const monthOf = (r: TableRow, s: WizardState, order: DateOrder): string | null => {
  const fixed = s.fixes[r.rowNo]?.date;
  const i = s.mapping.indexOf('date');
  return parseDateCell(fixed ?? r.cells[i], order)?.slice(0, 7) ?? null;
};
export function monthsOf(s: WizardState): { month: string; count: number }[] {
  const order = dateOrder(s) ?? 'dmy';
  const seen = new Map<string, number>();
  for (const r of s.table?.rows ?? []) {
    const m = monthOf(r, s, order);
    if (m) seen.set(m, (seen.get(m) ?? 0) + 1);
  }
  return [...seen].sort().map(([month, count]) => ({ month, count }));
}
/** The rows this import is about. With a month range, rows without a readable date stay out. */
export function chosenRows(s: WizardState): TableRow[] {
  const rows = s.table?.rows ?? [];
  const { range } = s;
  if (!range) return rows;
  const order = dateOrder(s) ?? 'dmy';
  return rows.filter((r) => {
    const m = monthOf(r, s, order);
    return m !== null && m >= range.from && m <= range.to;
  });
}

export interface ValueQuestion extends CollectedValue {
  field: ValueField;
  chosen: string | null | undefined;
}
/** The words of the sheet that stand for one of our choices, the ones nobody understood first. */
export function valueQuestions(s: WizardState, known: KnownNames): ValueQuestion[] {
  const all = collectValues(
    chosenRows(s).map((r) => r.cells),
    s.mapping,
    known,
  );
  return VALUE_FIELDS.flatMap((field) =>
    all[field].map((v) => {
      const own = s.values[field]?.[v.key];
      return { ...v, field, chosen: own !== undefined ? own : (v.suggested ?? undefined) };
    }),
  ).sort((a, b) => Number(a.chosen !== undefined) - Number(b.chosen !== undefined));
}

/** The text of a cell as the review shows it and as it is typed over. */
export function shownCell(row: TableRow, field: ImportField, s: WizardState): string {
  const fixed = s.fixes[row.rowNo]?.[field];
  if (fixed !== undefined) return fixed;
  const cell = row.cells[s.mapping.indexOf(field)];
  if (field === 'date') return parseDateCell(cell, dateOrder(s) ?? 'dmy') ?? cellText(cell);
  if (field === 'time') return parseTimeCell(cell) ?? cellText(cell);
  return cellText(cell);
}

export function buildOne(row: TableRow, s: WizardState, known: KnownNames): BuiltRow {
  const { target, owner, ...plain } = s.fixes[row.rowNo] ?? {};
  const mapping = [...s.mapping];
  const cells = mapping.map((_, i) => row.cells[i]);
  const values: ValueMapping = { ...s.values };
  const put = (field: ImportField, text: string) => {
    let i = mapping.indexOf(field);
    if (i < 0) i = mapping.push(field) - 1;
    cells[i] = text;
  };
  for (const [field, text] of Object.entries(plain) as [ImportField, string][]) {
    put(field, text);
    // Typed on purpose for this row: a choice made for the whole file ("ignore this word") does not apply.
    if ((VALUE_FIELDS as readonly string[]).includes(field)) delete values[field as ValueField];
  }
  if (target !== undefined) put('target', '');
  if (owner !== undefined) put('owner', '');
  const built = buildRow(cells, mapping, values, { order: dateOrder(s) ?? 'dmy', known });
  if (target?.startsWith('project:')) built.data.projectId = target.slice(8);
  else if (target?.startsWith('product:')) {
    built.data.projectId = null;
    built.data.product = target.slice(8);
  } else if (target === 'company') {
    built.data.projectId = null;
    built.data.product = null;
  }
  if (owner) built.data.ownerMembershipId = owner;
  return built;
}

export type RowKind = 'fine' | 'warning' | 'error' | 'duplicate';
export interface ReviewRow {
  row: TableRow;
  built: BuiltRow;
  issues: RowIssue[];
  duplicate: ImportPreviewRow['duplicate'];
  kind: RowKind;
  ignored: boolean;
  action: RowAction;
}
/** What will happen to each row: the reading done here together with what the server found. */
export function reviewRows(
  s: WizardState,
  known: KnownNames,
  preview: ImportPreview | null,
): ReviewRow[] {
  const checked = new Map(preview?.rows.map((r) => [r.rowNo, r]));
  return chosenRows(s).map((row) => {
    const built = buildOne(row, s, known);
    const server = checked.get(row.rowNo);
    const issues = [...built.issues];
    for (const i of server?.issues ?? [])
      if (!issues.some((x) => x.code === i.code && x.field === i.field)) issues.push(i);
    const bad = issues.some((i) => i.level === 'error');
    const duplicate = server?.duplicate ?? null;
    const ignored = s.ignored[row.rowNo] === true;
    const wanted =
      s.actions[row.rowNo] ?? server?.suggested ?? (built.postId ? 'update' : 'insert');
    const possible = wanted === 'update' && !duplicate?.postId ? 'skip' : wanted;
    return {
      row,
      built,
      issues,
      duplicate,
      kind: bad ? 'error' : duplicate ? 'duplicate' : issues.length ? 'warning' : 'fine',
      ignored,
      action: bad || ignored ? 'skip' : possible,
    };
  });
}

export interface Counts {
  insert: number;
  update: number;
  skip: number;
  errors: ReviewRow[];
  products: string[];
}
export function countRows(rows: readonly ReviewRow[]): Counts {
  const of = (a: RowAction) => rows.filter((r) => r.action === a).length;
  const products = new Map<string, string>();
  for (const r of rows) {
    const p = r.built.data.product;
    if (r.action === 'insert' && typeof p === 'string' && p) products.set(valueKey(p), p);
  }
  return {
    insert: of('insert'),
    update: of('update'),
    skip: of('skip'),
    errors: rows.filter((r) => r.kind === 'error' && !r.ignored),
    products: [...products.values()],
  };
}

/** One character over a limit is enough for the server to refuse the row; the rest only makes the request too big. */
const LIMITS: Record<string, number> = {
  heading: 300,
  caption: 10_000,
  hashtags: 2_000,
  imageBrief: 4_000,
  notes: 4_000,
  product: 120,
  designUrl: 2_000,
};
export type StagedRow = StagePlanRowsBody['rows'][number];
export const stagedRow = (row: TableRow, built: BuiltRow): StagedRow => ({
  rowNo: row.rowNo,
  postId: built.postId,
  data: Object.fromEntries(
    Object.entries(built.data).map(([k, v]) => [
      k,
      typeof v === 'string' && LIMITS[k] ? v.slice(0, LIMITS[k] + 1) : v,
    ]),
  ),
});
/** Packs rows into requests the server accepts, by number and by size (Arabic takes two bytes a letter). */
export function chunkRows(rows: readonly StagedRow[]): StagedRow[][] {
  const out: StagedRow[][] = [];
  const size = new TextEncoder();
  let bytes = 0;
  for (const r of rows) {
    const b = size.encode(JSON.stringify(r)).length + 1;
    const last = out.at(-1);
    if (!last || last.length >= IMPORT_CHUNK_ROWS || bytes + b > IMPORT_CHUNK_BYTES) {
      out.push([r]);
      bytes = b;
    } else {
      last.push(r);
      bytes += b;
    }
  }
  return out;
}
