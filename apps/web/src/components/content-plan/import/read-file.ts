import { cellText, parseCsv, suggestMapping } from '@plan/validation';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export type FileProblem =
  'too_big' | 'empty' | 'old_excel' | 'protected' | 'not_a_sheet' | 'broken';
export class FileError extends Error {
  constructor(readonly problem: FileProblem) {
    super(problem);
  }
}
export interface RawSheet {
  name: string;
  data: unknown[][];
}

const startsWith = (bytes: Uint8Array, ...magic: number[]) => magic.every((b, i) => bytes[i] === b);

/** Reads a spreadsheet in the browser. The kind is told by the content: a wrong file name does not matter. */
export async function readFile(file: File): Promise<RawSheet[]> {
  if (file.size > MAX_FILE_BYTES) throw new FileError('too_big');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) throw new FileError('empty');
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  // The old binary format, which is also the envelope Excel puts around a file with a password.
  if (startsWith(bytes, 0xd0, 0xcf, 0x11, 0xe0))
    throw new FileError(ext === 'xlsx' || ext === 'xlsm' ? 'protected' : 'old_excel');
  if (startsWith(bytes, 0x50, 0x4b)) {
    try {
      // The single-thread build: the default one starts a worker from a blob, which the page's CSP refuses.
      const { default: readXlsx } = await import('read-excel-file/universal-single-thread');
      return (await readXlsx(bytes.buffer)).map((s) => ({ name: s.sheet, data: s.data }));
    } catch {
      throw new FileError('broken');
    }
  }
  if (ext === 'xlsx' || ext === 'xlsm') throw new FileError('broken');
  if (ext === 'xls') throw new FileError('old_excel');
  if (!['csv', 'tsv', 'txt'].includes(ext)) throw new FileError('not_a_sheet');
  return [{ name: file.name, data: readCsv(bytes) }];
}

export function readCsv(bytes: Uint8Array): string[][] {
  const utf16 = startsWith(bytes, 0xff, 0xfe)
    ? 'utf-16le'
    : startsWith(bytes, 0xfe, 0xff)
      ? 'utf-16be'
      : null;
  let text = new TextDecoder(utf16 ?? 'utf-8').decode(bytes);
  // Excel on an Arabic Windows saves CSV in its own old encoding.
  if (!utf16 && text.includes('\uFFFD')) text = new TextDecoder('windows-1256').decode(bytes);
  // The quote our own export puts before text a spreadsheet would run as a formula.
  return parseCsv(text).map((r) => r.map((c) => (/^'[=+\-@\t\r]/.test(c) ? c.slice(1) : c)));
}

export interface TableRow {
  /** The number the person sees in the file. */
  rowNo: number;
  cells: unknown[];
}
export interface Table {
  headers: string[];
  rows: TableRow[];
}

/** The table of a sheet: titles above the header row and empty rows are left out. null = nothing to import. */
export function tableOf(data: readonly unknown[][]): Table | null {
  const top = data.slice(0, 20).map((r) => ({
    filled: r.filter((c) => cellText(c)).length,
    known: suggestMapping(r).filter(Boolean).length,
  }));
  const best = Math.max(0, ...top.map((r) => r.known));
  let at = best >= 2 ? top.findIndex((r) => r.known === best) : top.findIndex((r) => r.filled >= 3);
  if (at < 0) at = top.findIndex((r) => r.filled >= 2);
  if (at < 0) return null;
  const rows = data
    .map((cells, i) => ({ rowNo: i + 1, cells: [...cells] }))
    .slice(at + 1)
    .filter((r) => r.cells.some((c) => cellText(c)));
  const width = Math.max(data[at]!.length, ...rows.map((r) => r.cells.length));
  const headers = Array.from({ length: width }, (_, i) => cellText(data[at]![i]));
  return rows.length > 0 ? { headers, rows } : null;
}

/** `A`, `B`, ... `AA`: what a spreadsheet calls a column without a header. */
export const columnLetter = (index: number): string =>
  (index >= 26 ? columnLetter(Math.floor(index / 26) - 1) : '') +
  String.fromCharCode(65 + (index % 26));
