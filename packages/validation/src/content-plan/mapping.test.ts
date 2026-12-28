import { describe, expect, it } from 'vitest';
import {
  buildRow,
  collectValues,
  headerSignature,
  safeLink,
  splitValues,
  suggestMapping,
  type ColumnMapping,
} from './mapping.js';
import { createPlanPostBody } from './schemas.js';

const HEADERS = [
  'Date',
  'Time',
  'المنصات',
  'نوع البوست',
  'تصنيف المحتوى',
  'الهيدينج',
  'الكابشن',
  '"اسم الكورس',
  'هاشتاجات',
  'رابط التصميم',
  'حالة التصميم',
  'حالة النشر',
  'ملاحظات',
];
const M = suggestMapping(HEADERS);
const P = '11111111-1111-4111-8111-111111111111';
const known = {
  projects: [{ id: P, names: ['Alpha', 'ألفا'] }],
  owners: [
    { id: P, name: 'Sam' },
    { id: 'b', name: 'Lee' },
    { id: 'c', name: 'lee' },
  ],
};
const row = (over: Record<number, unknown> = {}) => {
  const cells: unknown[] = [
    '29/3/2026',
    '9 PM',
    'Facebook, Instagram',
    'Reel',
    'x',
    'Title',
    'Text',
    'Alpha',
    '#a',
    'drive.example.com/x',
    '',
    'تم النشر',
    '',
  ];
  for (const [i, v] of Object.entries(over)) cells[Number(i)] = v;
  return buildRow(cells, M, {}, { known });
};
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);

describe('columns', () => {
  it('maps the usual header row and ignores what the plan does not keep', () => {
    expect(M).toEqual([
      'date',
      'time',
      'channels',
      'type',
      null,
      'heading',
      'caption',
      'target',
      'hashtags',
      'designUrl',
      null,
      'status',
      'notes',
    ]);
  });
  it('never suggests a field twice, and survives odd headers', () => {
    expect(suggestMapping(['Date', 'التاريخ', null, 7, ''])).toEqual([
      'date',
      null,
      null,
      null,
      null,
    ]);
  });
  it('gives the same signature to the same headers', () => {
    expect(headerSignature([' DATE ', 'الهيدينج'])).toBe(headerSignature(['date', 'الهيدينج']));
  });
});

describe('values', () => {
  it('keeps one platform with two names whole', () => {
    expect(splitValues('Facebook, Instagram، YouTube\nX / Twitter')).toEqual([
      'Facebook',
      'Instagram',
      'YouTube',
      'X / Twitter',
    ]);
  });
  it.each([
    ['انستجرام + فيسبوك', ['انستجرام', 'فيسبوك']],
    ['انستجرام وفيسبوك و تيك توك', ['انستجرام', 'فيسبوك', 'تيك توك']],
    ['Instagram/Facebook & X', ['Instagram', 'Facebook', 'X']],
    ['Instagram and LinkedIn', ['Instagram', 'LinkedIn']],
    ['انستجرام + Blog', ['انستجرام', 'Blog']],
    ['واتساب', ['واتساب']],
    ['N/A', ['N/A']],
    ['Blog and news', ['Blog and news']],
    ['', []],
  ])('splits the platforms of %j', (text, expected) => {
    expect(splitValues(text)).toEqual(expected);
  });
  it('collects each value once with its count and a suggestion', () => {
    const c = collectValues(
      [
        ['a', '', 'FB, fb, Blog'],
        ['a', '', 'facebook'],
      ],
      ['heading', null, 'channels'],
    );
    expect(c.channels).toEqual([
      { key: 'fb', text: 'FB', count: 1, suggested: 'facebook' },
      { key: 'blog', text: 'Blog', count: 1, suggested: null },
      { key: 'facebook', text: 'facebook', count: 1, suggested: 'facebook' },
    ]);
  });
  it('does not guess between two people with the same name', () => {
    const c = collectValues([['Sam'], ['Lee']], ['owner'], known);
    expect(c.owner.map((o) => o.suggested)).toEqual([P, null]);
  });
  it('accepts web links only', () => {
    expect(safeLink('drive.google.com/x')).toBe('https://drive.google.com/x');
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,x',
      'قريبا',
      'https://a b.com',
      'https://',
    ])
      expect(safeLink(bad), bad).toBeNull();
  });
});

describe('rows', () => {
  it('builds a post the API accepts', () => {
    const r = row();
    expect(r.issues).toEqual([]);
    expect(r.data).toEqual({
      plannedDate: '2026-03-29',
      plannedTime: '21:00',
      channels: [{ channel: 'instagram' }, { channel: 'facebook' }].reverse(),
      type: 'reel',
      heading: 'Title',
      caption: 'Text',
      projectId: P,
      hashtags: '#a',
      designUrl: 'https://drive.example.com/x',
      status: 'published',
    });
    expect(createPlanPostBody.safeParse(r.data).success).toBe(true);
  });
  it('names each problem once', () => {
    expect(codes(row({ 0: '31/02/2026' }))).toEqual(['date_invalid']);
    expect(codes(row({ 0: '' }))).toEqual(['date_missing']);
    expect(codes(row({ 5: '   ' }))).toEqual(['heading_missing']);
    expect(codes(row({ 1: 'evening' }))).toEqual(['time_invalid']);
    expect(codes(row({ 2: 'Facebook, Blog' }))).toEqual(['channel_unknown']);
    expect(codes(row({ 5: 'x'.repeat(301) }))).toEqual(['too_long']);
    expect(codes(row({ 2: 'X', 6: 'x'.repeat(281) }))).toEqual(['x_too_long']);
  });
  it('a published row without a platform becomes scheduled', () => {
    const r = row({ 2: '' });
    expect(r.data.status).toBe('scheduled');
    expect(codes(r)).toEqual(['channel_unknown']);
  });
  it('an ignored value is empty and silent; a chosen one wins', () => {
    const cells = ['2026-03-29', 'Title', 'Blog', 'Someone'];
    const map: ColumnMapping = ['date', 'heading', 'channels', 'target'];
    expect(buildRow(cells, map, { channels: { blog: null } }).issues).toEqual([]);
    expect(
      buildRow(cells, map, { channels: { blog: 'linkedin' }, target: { someone: 'company' } }).data,
    ).toEqual({ plannedDate: '2026-03-29', heading: 'Title', channels: [{ channel: 'linkedin' }] });
  });
  it('totals are kept only when they belong to one platform', () => {
    const map: ColumnMapping = ['date', 'heading', 'channels', 'views', 'rating'];
    expect(buildRow(['2026-03-29', 'T', 'X', '1,200', '٥'], map, {}).data).toMatchObject({
      channels: [{ channel: 'x', views: 1200 }],
      rating: 5,
    });
    expect(codes(buildRow(['2026-03-29', 'T', 'X, FB', '-3', '9'], map, {}))).toEqual([
      'number_invalid',
      'number_invalid',
    ]);
    expect(codes(buildRow(['2026-03-29', 'T', 'X, FB', 12, 1], map, {}))).toEqual([
      'counts_need_one_channel',
    ]);
  });
  it('survives cells of any kind', () => {
    for (const odd of [
      null,
      undefined,
      true,
      0,
      -1,
      NaN,
      {},
      [],
      new Date(NaN),
      '😀'.repeat(400),
      '\0',
      '=1+1',
      '<script>',
    ]) {
      for (let i = 0; i < HEADERS.length; i++) expect(() => row({ [i]: odd })).not.toThrow();
    }
  });
  it('drops characters the database cannot store', () => {
    expect(
      createPlanPostBody.parse({ plannedDate: '2026-03-29', heading: 'a\0b\ud83d', caption: '😀' }),
    ).toMatchObject({ heading: 'ab', caption: '😀' });
  });
});
