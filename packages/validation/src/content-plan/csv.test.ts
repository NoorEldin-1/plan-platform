import { describe, expect, it } from 'vitest';
import { parseCsv, toCsv } from './csv.js';

describe('csv', () => {
  it('reads quotes, doubled quotes, line breaks in quotes and both line endings', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n"one\ntwo",z')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['one\ntwo', 'z'],
    ]);
  });
  it('drops a byte order mark and detects the separator', () => {
    expect(parseCsv('\uFEFFالتاريخ;الوقت\n1;2')).toEqual([
      ['التاريخ', 'الوقت'],
      ['1', '2'],
    ]);
  });
  it('never writes a formula', () => {
    expect(toCsv([['=1+1', '@x', '+x', '-5', '-x']])).toBe("\uFEFF'=1+1,'@x,'+x,-5,'-x\r\n");
  });
  it('round-trips ordinary text', () => {
    const rows = [
      ['عنوان', 'a "b", c'],
      ['two\nlines', ''],
    ];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
});
