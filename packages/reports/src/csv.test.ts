import { describe, expect, it } from 'vitest';
import { csvCell, reportToCsv } from './csv.js';
import { formatMoney, minutesToHours, money, ratio, sumMoney } from './money.js';
import type { ReportResult } from './types.js';

describe('csv', () => {
  it('quotes, doubles quotes and keeps Arabic', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('مشروع')).toBe('مشروع');
    expect(csvCell(null)).toBe('');
  });

  it('neutralises spreadsheet formulas but leaves signed numbers alone', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
    expect(csvCell('+1 555')).toBe(`"'+1 555"`);
    expect(csvCell('-150.50')).toBe('-150.50');
    expect(csvCell('-cmd')).toBe(`"'-cmd"`);
  });

  it('neutralises formulas hidden behind leading whitespace or a newline', () => {
    expect(csvCell(' =1+1')).toBe(`"' =1+1"`);
    expect(csvCell('\n=cmd')).toBe(`"'\n=cmd"`);
    expect(csvCell('  @SUM(A1)')).toBe(`"'  @SUM(A1)"`);
    expect(csvCell('\t-x')).toBe(`"'\t-x"`);
    expect(csvCell(' note = fine')).toBe(' note = fine');
  });

  it('writes a BOM, a header, the rows and one TOTAL row per currency', () => {
    const result = {
      columns: [
        { key: 'code', kind: 'text' },
        { key: 'currency', kind: 'text' },
        { key: 'planned', kind: 'money' },
      ],
      rows: [
        { code: 'A', currency: 'USD', planned: '10.00' },
        { code: 'B', currency: 'EGP', planned: '5.00' },
      ],
      totals: [
        { currency: 'EGP', values: { planned: '5.00' } },
        { currency: 'USD', values: { planned: '10.00' } },
      ],
    } as unknown as ReportResult;
    expect(reportToCsv(result)).toBe(
      '\uFEFFcode,currency,planned\r\nA,USD,10.00\r\nB,EGP,5.00\r\nTOTAL,EGP,5.00\r\nTOTAL,USD,10.00\r\n',
    );
  });
});

describe('exact arithmetic', () => {
  it('sums decimals without float error', () => {
    expect(formatMoney(sumMoney([money('0.1'), money('0.2')]))).toBe('0.30');
    expect(formatMoney(sumMoney([money('600.00'), money('400.50')]))).toBe('1000.50');
    expect(formatMoney(money('1000.50').minus(money('850.00')))).toBe('150.50');
  });

  it('ratios are 4 decimals half-up and null for a zero denominator', () => {
    expect(ratio(money('850.00'), money('1000.50'))).toBe('0.8496');
    expect(ratio(money('2'), money('3'))).toBe('0.6667');
    expect(ratio(money('1'), money('0'))).toBeNull();
  });

  it('hours are minutes / 60 rounded half up to two decimals', () => {
    expect(minutesToHours(1)).toBe('0.02');
    expect(minutesToHours(90)).toBe('1.50');
    expect(minutesToHours(100)).toBe('1.67');
    expect(minutesToHours(0)).toBe('0.00');
  });
});
