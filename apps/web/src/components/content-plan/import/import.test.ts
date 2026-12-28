import { describe, expect, it } from 'vitest';
import type { KnownNames } from '@plan/validation';
import ar from '../../../../messages/ar.json';
import en from '../../../../messages/en.json';
import { csvOf, exportTable, platformTable, xlsxOf, type ExportText } from '../export-file';
import { COLUMNS } from '../plan-logic';
import { samplePost } from '../sample-post';
import { columnLetter, FileError, readFile, tableOf, type RawSheet } from './read-file';
import {
  ambiguousSample,
  buildOne,
  chosenRows,
  chunkRows,
  countRows,
  dateOrder,
  initialState,
  monthsOf,
  readRemembered,
  reviewRows,
  stagedRow,
  valueQuestions,
  wizard,
  type WizardEvent,
  type WizardState,
} from './wizard-state';

const PROJECT = '22222222-2222-4222-8222-222222222222';
const OWNER = '33333333-3333-4333-8333-333333333333';
const known: KnownNames = {
  projects: [{ id: PROJECT, names: ['Atlas', 'أطلس', 'ATL'] }],
  owners: [{ id: OWNER, name: 'Sara Adel' }],
};
const HEADERS = [
  'التاريخ',
  'الوقت',
  'المنصات',
  'نوع البوست',
  'الهيدينج',
  'الكابشن',
  'اسم الكورس',
  'هاشتاجات',
  'وصف الصورة',
  'رابط التصميم',
  'حالة النشر',
  'ملاحظات',
  'المسؤول',
];
const sheet = (rows: unknown[][], name = 'Plan'): RawSheet => ({ name, data: rows });
const run = (events: WizardEvent[], from: WizardState = initialState) =>
  events.reduce(wizard, from);
const loaded = (rows: unknown[][]) =>
  run([{ type: 'loaded', fileName: 'plan.xlsx', sheets: [sheet(rows)] }]);
const file = (content: BlobPart, name: string) => new File([content], name);
const problem = async (f: File) =>
  readFile(f).then(
    () => 'read',
    (e: unknown) => (e instanceof FileError ? e.problem : e),
  );

describe('reading a file', () => {
  it('says what is wrong with a file it cannot take', async () => {
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2]);
    expect(await problem(file('', 'a.csv'))).toBe('empty');
    expect(await problem(file(ole, 'a.xls'))).toBe('old_excel');
    expect(await problem(file(ole, 'a.xlsx'))).toBe('protected');
    expect(await problem(file('hello', 'a.xlsx'))).toBe('broken');
    expect(await problem(file(new Uint8Array([0x50, 0x4b, 3, 4, 9, 9]), 'a.xlsx'))).toBe('broken');
    expect(await problem(file('hello', 'photo.png'))).toBe('not_a_sheet');
    expect(await problem(file(new Uint8Array(10 * 1024 * 1024 + 1), 'a.csv'))).toBe('too_big');
  });
  it('reads CSV as people save it: UTF-8, UTF-16 and the old Arabic encoding', async () => {
    const [utf8] = await readFile(file('\uFEFFالتاريخ;العنوان\r\n2026-12-01;"a;b"', 'a.csv'));
    expect(utf8!.data).toEqual([
      ['التاريخ', 'العنوان'],
      ['2026-12-01', 'a;b'],
    ]);
    const text = 'date\theading\n2026-12-01\tمرحبا';
    const utf16 = new Uint8Array(2 + text.length * 2);
    utf16.set([0xff, 0xfe]);
    [...text].forEach((c, i) =>
      utf16.set([c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8], 2 + i * 2),
    );
    expect((await readFile(file(utf16, 'a.txt')))[0]!.data[1]).toEqual(['2026-12-01', 'مرحبا']);
    // "date,<arabic word>" in windows-1256
    const old = new Uint8Array(
      [...'date,'].map((c) => c.charCodeAt(0)).concat([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]),
    );
    expect((await readFile(file(old, 'a.csv')))[0]!.data[0]).toEqual(['date', 'مرحبا']);
  });
  it('finds the table under titles, keeps row numbers and drops empty rows', () => {
    const t = tableOf([
      ['December plan'],
      [],
      HEADERS,
      ['2026-12-01', '', '', '', 'one'],
      ['', null, ''],
      ['2026-12-02', '', '', '', 'two'],
    ])!;
    expect(t.headers).toEqual(HEADERS);
    expect(t.rows.map((r) => r.rowNo)).toEqual([4, 6]);
    expect(tableOf([['only a title']])).toBeNull();
    expect(tableOf([HEADERS])).toBeNull();
    expect(tableOf([])).toBeNull();
  });
  it('names columns like a spreadsheet', () => {
    expect([0, 25, 26, 701, 702].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
  });
});

describe('the wizard', () => {
  const base = loaded([
    HEADERS,
    [
      '03/12/2026',
      '6 م',
      'انستا، فيسبوك',
      'ريل',
      'one',
      'text',
      'Atlas',
      '#a',
      '',
      '',
      'جاهز',
      '',
      'Sara Adel',
    ],
    [
      '31/02/2026',
      '',
      'X / Twitter',
      'ريل',
      'two',
      '',
      'New course',
      '',
      '',
      'not a link',
      '',
      '',
      'Nobody',
    ],
    ['05/12/2026', '', 'Mastodon', '', '', '', '', '', '', '', 'جاهز', '', ''],
  ]);

  it('gives a field to one column only', () => {
    const s = run([{ type: 'column', index: 1, field: 'date' }], base);
    expect(s.mapping[0]).toBeNull();
    expect(s.mapping[1]).toBe('date');
  });

  it('keeps fixes and ignored rows when a column changes, and drops them with another file', () => {
    const s = run(
      [
        { type: 'fix', rowNo: 3, field: 'date', value: '2026-12-28' },
        { type: 'ignore', rowNos: [4], on: true },
        { type: 'column', index: 7, field: null },
        { type: 'step', step: 'file' },
      ],
      base,
    );
    expect(s.fixes[3]).toEqual({ date: '2026-12-28' });
    expect(s.ignored).toEqual({ 4: true });
    const other = run([{ type: 'loaded', fileName: 'b.csv', sheets: base.sheets }], s);
    expect(other.fixes).toEqual({});
    expect(other.ignored).toEqual({});
  });

  it('reads, warns, and corrects a row in place', () => {
    const [one, two, three] = reviewRows(base, known, null);
    expect(one).toMatchObject({ kind: 'fine', action: 'insert' });
    expect(one!.built.data).toMatchObject({
      plannedDate: '2026-12-03',
      plannedTime: '18:00',
      projectId: PROJECT,
      ownerMembershipId: OWNER,
      status: 'ready',
    });
    expect(two!.issues.map((i) => i.code).sort()).toEqual([
      'date_invalid',
      'link_invalid',
      'owner_unknown',
    ]);
    expect(two).toMatchObject({ kind: 'error', action: 'skip' });
    expect(three!.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['channel_unknown', 'heading_missing']),
    );
    const fixed = run(
      [
        { type: 'fix', rowNo: 3, field: 'date', value: '2026-12-28' },
        { type: 'fix', rowNo: 3, field: 'owner', value: OWNER },
        { type: 'fix', rowNo: 3, field: 'designUrl', value: '' },
        { type: 'fix', rowNo: 3, field: 'target', value: 'company' },
        { type: 'fix', rowNo: 4, field: 'heading', value: 'three' },
        { type: 'fix', rowNo: 4, field: 'channels', value: 'x,linkedin' },
      ],
      base,
    );
    const rows = reviewRows(fixed, known, null);
    expect(rows.map((r) => r.kind)).toEqual(['fine', 'fine', 'fine']);
    expect(rows[1]!.built.data).toMatchObject({
      projectId: null,
      product: null,
      ownerMembershipId: OWNER,
    });
    expect(rows[2]!.built.data.channels).toEqual([{ channel: 'x' }, { channel: 'linkedin' }]);
    expect(countRows(rows)).toMatchObject({ insert: 3, update: 0, skip: 0, errors: [] });
  });

  it('a value ignored for the file can still be chosen for one row', () => {
    const s = run(
      [
        { type: 'value', field: 'channels', key: 'x', value: null },
        { type: 'fix', rowNo: 4, field: 'channels', value: 'x' },
      ],
      base,
    );
    expect(buildOne(base.table!.rows[2]!, s, known).data.channels).toEqual([{ channel: 'x' }]);
  });

  it('asks about unknown words first and applies the answer to every row', () => {
    const q = valueQuestions(base, known);
    expect(q[0]!.chosen).toBeUndefined();
    expect(
      q
        .filter((x) => x.chosen === undefined)
        .map((x) => x.text)
        .sort(),
    ).toEqual(['Mastodon', 'Nobody']);
    const s = run([{ type: 'value', field: 'channels', key: 'mastodon', value: 'telegram' }], base);
    expect(buildOne(base.table!.rows[2]!, s, known).data.channels).toEqual([
      { channel: 'telegram' },
    ]);
  });

  it('follows the server about duplicates, never updates without a post, and an ignored row stays out', () => {
    const preview = {
      posts: [],
      rows: [
        {
          rowNo: 2,
          issues: [],
          duplicate: { kind: 'content' as const, postId: PROJECT, rowNo: null },
          suggested: 'skip' as const,
        },
        { rowNo: 3, issues: [], duplicate: null, suggested: 'skip' as const },
        {
          rowNo: 4,
          issues: [],
          duplicate: { kind: 'in_file' as const, postId: null, rowNo: 2 },
          suggested: 'skip' as const,
        },
      ],
    };
    const act = (e: WizardEvent[]) => reviewRows(run(e, base), known, preview).map((r) => r.action);
    expect(act([])).toEqual(['skip', 'skip', 'skip']);
    expect(act([{ type: 'action', rowNos: [2, 3], action: 'update' }])).toEqual([
      'update',
      'skip',
      'skip',
    ]);
    expect(
      act([
        { type: 'action', rowNos: [2], action: 'update' },
        { type: 'ignore', rowNos: [2], on: true },
      ]),
    ).toEqual(['skip', 'skip', 'skip']);
  });

  it('asks for the order of day and month when the file does not tell', () => {
    const s = loaded([
      ['date', 'heading', 'caption'],
      ['03/04/2026', 'a', ''],
      ['05/06/2026', 'b', ''],
    ]);
    expect(dateOrder(s)).toBeNull();
    expect(ambiguousSample(s)).toBe('03/04/2026');
    const mdy = run([{ type: 'order', order: 'mdy' }], s);
    expect(buildOne(s.table!.rows[0]!, mdy, known).data.plannedDate).toBe('2026-03-04');
  });

  it('takes some months of a long sheet', () => {
    const s = loaded([
      ['date', 'heading', 'caption'],
      ...Array.from({ length: 1200 }, (_, i) => [`2026-${i < 900 ? '11' : '12'}-15`, `p${i}`, '']),
      ['no date', 'x', ''],
    ]);
    expect(monthsOf(s)).toEqual([
      { month: '2026-11', count: 900 },
      { month: '2026-12', count: 300 },
    ]);
    const some = run([{ type: 'range', range: { from: '2026-12', to: '2026-12' } }], s);
    expect(chosenRows(some)).toHaveLength(300);
  });

  it('remembers choices, but never over what the person already chose, and refuses damaged ones', () => {
    const columns = [...base.mapping].reverse();
    const choices = readRemembered(
      { columns, values: { type: { a: 'reel', b: 5 } }, order: 'dmy' },
      13,
    )!;
    expect(choices.values).toEqual({ type: { a: 'reel' } });
    expect(run([{ type: 'recall', choices }], base)).toMatchObject({
      mapping: columns,
      remembered: true,
    });
    const touched = run([{ type: 'column', index: 7, field: null }], base);
    expect(run([{ type: 'recall', choices }], touched)).toBe(touched);
    for (const bad of [
      null,
      5,
      {},
      { columns: ['date'] },
      { columns: Array(13).fill('date') },
      { columns: Array(13).fill('nope') },
    ])
      expect(readRemembered(bad, 13)).toBeNull();
  });

  it('packs rows by number and by size and never sends a monster cell', () => {
    const row = (rowNo: number, caption: string) =>
      stagedRow({ rowNo, cells: [] }, { postId: null, issues: [], data: { caption } });
    expect(
      chunkRows(Array.from({ length: 250 }, (_, i) => row(i + 1, 'a'))).map((c) => c.length),
    ).toEqual([100, 100, 50]);
    const big = chunkRows(Array.from({ length: 12 }, (_, i) => row(i + 1, 'م'.repeat(9_000))));
    expect(big.length).toBeGreaterThan(2);
    for (const c of big)
      expect(new TextEncoder().encode(JSON.stringify(c)).length).toBeLessThan(80_100);
    expect((row(1, 'x'.repeat(500_000)).data.caption as string).length).toBe(10_001);
  });
});

describe.each([
  ['en', en, false],
  ['ar', ar, true],
] as const)('export and import again (%s)', (_l, m, rtl) => {
  const p = m.contentPlan;
  const text: ExportText = {
    column: (c) => p.columns[c],
    type: (v) => p.type[v],
    status: (v) => p.status[v],
    project: (x) => (rtl && x.projectNameAr) || x.projectName,
    product: p.panel.product,
    platform: p.exporting.platform,
    ownCaption: p.exporting.ownCaption,
    link: p.panel.postLink,
    planSheet: p.tabs.plan,
    platformSheet: p.columns.channels,
  };
  const atlas = { projectId: PROJECT, projectName: 'Atlas', projectNameAr: 'أطلس' };
  const statuses = ['idea', 'ready', 'sent', 'scheduled', 'published', 'failed'] as const;
  const types = ['image', 'carousel', 'reel', 'story'] as const;
  const posts = statuses.map((status, i) =>
    samplePost({
      ...(i % 2 ? atlas : {}),
      id: `44444444-4444-4444-8444-44444444444${i}`,
      plannedDate: `2026-12-0${i + 1}`,
      plannedTime: i ? `0${i}:05` : null,
      type: types[i % 4],
      status,
      heading: ['=1+1', '+plus', '-5% خصم', '@you 😀', 'a, "b"; c', "it's"][i],
      caption: 'line one\nسطر ثان\tend',
      notes: i ? '-dash' : '',
      designUrl: 'https://example.com/d?a=1&b=2',
      owner: { membershipId: OWNER, displayName: 'Sara Adel' },
      rating: i || null,
      product: i % 3 ? 'Course A' : null,
      channels: [
        { channel: 'x', views: i, engagement: 2 },
        ...(i % 2 ? [{ channel: 'linkedin' as const }] : []),
      ],
      views: i,
      engagement: 2,
    }),
  );
  const check = (sheets: RawSheet[]) => {
    const s = run([{ type: 'loaded', fileName: 'x', sheets }]);
    const table = exportTable(posts, COLUMNS, text);
    expect(s.table!.headers).toEqual(table.header);
    const rows = reviewRows(s, known, null);
    expect(rows).toHaveLength(posts.length);
    rows.forEach((r, i) => {
      const post = posts[i]!;
      expect(r.built.postId).toBe(post.id);
      expect(r.issues.filter((x) => x.level === 'error')).toEqual([]);
      expect(r.built.data).toMatchObject({
        plannedDate: post.plannedDate,
        ...(post.plannedTime ? { plannedTime: post.plannedTime } : {}),
        type: post.type,
        status: post.status,
        heading: post.heading,
        caption: post.caption,
        ...(post.notes ? { notes: post.notes } : {}),
        designUrl: post.designUrl,
        ownerMembershipId: OWNER,
        ...(post.projectId
          ? { projectId: PROJECT }
          : post.product
            ? { product: post.product }
            : {}),
        ...(post.rating ? { rating: post.rating } : {}),
      });
      const names = (r.built.data.channels as { channel: string }[]).map((c) => c.channel);
      expect(names.sort()).toEqual(post.channels.map((c) => c.channel).sort());
    });
  };
  it('CSV', async () =>
    check(await readFile(file(csvOf(exportTable(posts, COLUMNS, text)), 'x.csv'))));
  it('Excel, with the platforms on a second sheet', async () => {
    const blob = await xlsxOf(
      [
        { name: text.planSheet, table: exportTable(posts, COLUMNS, text) },
        { name: text.platformSheet, table: platformTable(posts, text) },
      ],
      rtl,
    );
    const sheets = await readFile(file(await blob.arrayBuffer(), 'x.xlsx'));
    expect(sheets.map((s) => s.name)).toEqual([text.planSheet, text.platformSheet]);
    expect(sheets[1]!.data).toHaveLength(1 + 9);
    check(sheets);
  });
  it('the empty template has every column the import knows', () => {
    const s = loaded([COLUMNS.map(text.column), ['2026-12-01', '', '', '', 'x']]);
    expect(s.mapping).toEqual(COLUMNS);
  });
});
