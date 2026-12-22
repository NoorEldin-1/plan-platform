import { describe, expect, it } from 'vitest';
import { columnName, daySerial, sheetNames, workbook } from './xlsx';

describe('xlsx writer', () => {
  it('names columns, days and sheets the way Excel expects', () => {
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
    expect(daySerial('2027-01-01')).toBe(46388);
    expect(sheetNames(['Tasks', 'tasks', 'a/b:c', 'x'.repeat(40)])).toEqual([
      'Tasks',
      'tasks (2)',
      'a b c',
      'x'.repeat(31),
    ]);
  });

  it('writes a readable archive with escaped text, numbers and days', () => {
    const file = workbook(
      [
        {
          name: 'Tasks',
          header: ['T'],
          rows: [['<b> & "c"'], [2.5], [{ day: '2027-01-01' }], [null]],
        },
      ],
      true,
    );
    // End-of-directory record: its offsets must point at the central directory, whose first entry is the types part.
    const end = file.length - 22;
    expect(file.readUInt32LE(end)).toBe(0x06054b50);
    const start = file.readUInt32LE(end + 16);
    expect(start + file.readUInt32LE(end + 12)).toBe(end);
    expect(file.readUInt32LE(start)).toBe(0x02014b50);
    expect(file.toString('utf8', start + 46, start + 46 + 19)).toBe('[Content_Types].xml');
    expect(file.readUInt32LE(file.readUInt32LE(start + 42))).toBe(0x04034b50);
    const text = file.toString('utf8');
    expect(text).toContain('&lt;b&gt; &amp; &quot;c&quot;');
    expect(text).toContain('<c r="A3"><v>2.5</v></c>');
    expect(text).toContain('<c r="A4" s="2"><v>46388</v></c>');
    expect(text).toContain('rightToLeft="1"');
  });
});
