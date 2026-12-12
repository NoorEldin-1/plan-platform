import { describe, expect, it } from 'vitest';
import {
  budgetStatus,
  figures,
  formatMoney,
  isMoneyString,
  parseFraction,
  parseMoney,
  sum,
  totalsByCurrency,
  utilization,
  variance,
} from './budgets.math.js';

const m = parseMoney;

describe('exact money arithmetic', () => {
  it('adds 0.1 + 0.2 to exactly 0.30 (JS floats give 0.30000000000000004)', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(formatMoney(m('0.10').plus(m('0.20')))).toBe('0.30');
    expect(formatMoney(sum([m('0.1'), m('0.2')]))).toBe('0.30');
  });

  it('subtracts nasty decimals exactly', () => {
    expect(formatMoney(variance(m('1.10'), m('1.00')))).toBe('0.10');
    expect(formatMoney(variance(m('0.30'), m('0.10')))).toBe('0.20');
    expect(formatMoney(variance(m('1000000.01'), m('999999.99')))).toBe('0.02');
  });

  it('sums many small amounts without drift', () => {
    const ten = Array.from({ length: 1000 }, () => m('0.10'));
    expect(formatMoney(sum(ten))).toBe('100.00');
  });

  it('handles the largest amount the database column holds', () => {
    expect(formatMoney(m('9999999999999999.99').plus(m('0.01')))).toBe('10000000000000000.00');
  });

  it('negative variance means over budget and keeps exact cents', () => {
    expect(formatMoney(variance(m('100.00'), m('100.01')))).toBe('-0.01');
    expect(formatMoney(variance(m('0'), m('0.01')))).toBe('-0.01');
  });
});

describe('amount validation', () => {
  it('accepts up to two decimals and a sign', () => {
    for (const v of ['0', '12', '12.5', '12.50', '-0.01', '9999999999999999.99']) {
      expect(isMoneyString(v), v).toBe(true);
    }
  });
  it('rejects floats with more decimals, exponents, separators and blanks', () => {
    for (const v of [
      '0.001',
      '1e3',
      '1,000.00',
      '',
      ' 1',
      '1.',
      '.5',
      'abc',
      '--1',
      '12345678901234567',
    ]) {
      expect(isMoneyString(v), v).toBe(false);
    }
    expect(() => parseMoney('0.001')).toThrow();
  });
  it('parses thresholds between 0 (exclusive) and 1', () => {
    expect(parseFraction('0.8')?.toFixed(4)).toBe('0.8000');
    expect(parseFraction('1')?.toFixed(4)).toBe('1.0000');
    expect(parseFraction('0')).toBeNull();
    expect(parseFraction('1.5')).toBeNull();
    expect(parseFraction('-0.1')).toBeNull();
    expect(parseFraction('0.80001')).toBeNull();
  });
});

describe('utilization and status', () => {
  const th =
    m('0.8').constructor === m('1').constructor ? parseFraction('0.8')! : parseFraction('0.8')!;

  it('rounds the ratio half up to 4 decimals', () => {
    expect(utilization(m('3'), m('1'))?.toFixed(4)).toBe('0.3333');
    expect(utilization(m('3'), m('2'))?.toFixed(4)).toBe('0.6667');
    expect(utilization(m('0'), m('5'))).toBeNull();
  });

  it('flags near and over exactly at the boundaries', () => {
    expect(budgetStatus(m('100'), m('79.99'), th)).toBe('ok');
    expect(budgetStatus(m('100'), m('80.00'), th)).toBe('near');
    expect(budgetStatus(m('100'), m('100.00'), th)).toBe('near');
    expect(budgetStatus(m('100'), m('100.01'), th)).toBe('over');
  });

  it('uses the exact comparison, not the rounded ratio', () => {
    // 79.996 / 100 would round to 0.8000, but cents are exact: 79.99 is still ok.
    expect(budgetStatus(m('10000'), m('7999.99'), th)).toBe('ok');
    expect(budgetStatus(m('10000'), m('8000.00'), th)).toBe('near');
  });

  it('treats spend with nothing planned as over, and nothing at all as ok', () => {
    expect(budgetStatus(m('0'), m('0.01'), th)).toBe('over');
    expect(budgetStatus(m('0'), m('0'), th)).toBe('ok');
  });

  it('builds the figures object with strings only', () => {
    expect(figures(m('250.50'), m('100.25'), th)).toEqual({
      planned: '250.50',
      actual: '100.25',
      variance: '150.25',
      utilization: '0.4002',
      status: 'ok',
    });
  });
});

describe('aggregates never mix currencies', () => {
  it('totals per currency in a stable order', () => {
    const totals = totalsByCurrency([
      { currency: 'USD', planned: '0.10', actual: '0.00' },
      { currency: 'EGP', planned: '1000.00', actual: '400.50' },
      { currency: 'USD', planned: '0.20', actual: '0.05' },
    ]);
    expect(totals).toEqual([
      { currency: 'EGP', planned: '1000.00', actual: '400.50', variance: '599.50', projects: 1 },
      { currency: 'USD', planned: '0.30', actual: '0.05', variance: '0.25', projects: 2 },
    ]);
  });
});
