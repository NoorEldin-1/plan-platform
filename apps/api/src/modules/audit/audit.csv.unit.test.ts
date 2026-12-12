import { describe, expect, it } from 'vitest';
import { AUDIT_CSV_COLUMNS, csvCell, csvLine } from './audit.csv.js';

describe('audit CSV encoding', () => {
  it.each(['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tcmd', '\rcmd'])(
    'neutralises the formula start %j',
    (v) => {
      expect(csvCell(v).replace(/^"/, '').startsWith("'")).toBe(true);
    },
  );

  it('leaves ordinary text alone and quotes separators, quotes and newlines', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('l1\nl2')).toBe('"l1\nl2"');
  });

  it('renders null as empty and objects as JSON (escaped too)', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(7)).toBe('7');
    expect(csvCell({ a: '=x' })).toBe('"{""a"":""=x""}"');
  });

  it('a formula hidden inside a JSON summary stays inert because the cell starts with a brace', () => {
    expect(csvLine(['x', { k: '=1' }])).toBe('x,"{""k"":""=1""}"\r\n');
  });

  it('declares ten columns', () => {
    expect(AUDIT_CSV_COLUMNS).toHaveLength(10);
  });
});
