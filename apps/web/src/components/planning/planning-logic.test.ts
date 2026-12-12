import { describe, expect, it } from 'vitest';
import type { Risk } from '../../lib/api/planning';
import {
  formatMoneyExact,
  heatCells,
  isAmount,
  planMove,
  utilizationPercent,
} from './planning-logic';

const items = ['a', 'b', 'c', 'd'].map((id) => ({ id }));

describe('planMove', () => {
  it('names the neighbour the task now follows', () => {
    expect(planMove(items, 'd', 1)).toMatchObject({ afterTaskId: 'a' });
    expect(planMove(items, 'a', 3)?.items.map((i) => i.id)).toEqual(['b', 'c', 'd', 'a']);
    expect(planMove(items, 'a', 3)?.afterTaskId).toBe('d');
  });
  it('moving to the top means "first" (null)', () => {
    expect(planMove(items, 'c', 0)).toMatchObject({ afterTaskId: null });
  });
  it('clamps and ignores no-ops and unknown ids', () => {
    expect(planMove(items, 'b', 1)).toBeNull();
    expect(planMove(items, 'b', -5)?.afterTaskId).toBeNull();
    expect(planMove(items, 'b', 99)?.afterTaskId).toBe('d');
    expect(planMove(items, 'zzz', 0)).toBeNull();
  });
  it('does not mutate its input', () => {
    planMove(items, 'a', 3);
    expect(items.map((i) => i.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('formatMoneyExact', () => {
  it('keeps cents exact where floats would not (0.1 + 0.2 was summed on the server)', () => {
    expect(formatMoneyExact('0.30', 'USD', 'en-US')).toBe('$0.30');
    expect(formatMoneyExact('-250.75', 'USD', 'en-US')).toBe('-$250.75');
  });
  it('does not round values a double cannot hold', () => {
    expect(formatMoneyExact('9007199254740993.01', null, 'en-US')).toBe('9,007,199,254,740,993.01');
  });
  it('uses Arabic-Indic digits for Arabic', () => {
    expect(formatMoneyExact('12.50', null, 'ar-EG')).toMatch(/١٢[.٫]٥٠/);
  });
});

describe('utilizationPercent', () => {
  it('floors to a whole percent from the exact fraction', () => {
    expect(utilizationPercent('0.8125')).toBe(81);
    expect(utilizationPercent('1.2500')).toBe(125);
    expect(utilizationPercent('0.0000')).toBe(0);
    expect(utilizationPercent(null)).toBeNull();
  });
});

describe('heatCells', () => {
  const risk = (p: number, i: number, status: Risk['status'] = 'open') =>
    ({ probability: p, impact: i, status }) as Risk;
  it('builds 25 cells, probability 5 first, zones at 8 and 15', () => {
    const cells = heatCells([]);
    expect(cells).toHaveLength(25);
    expect(cells[0]).toMatchObject({ probability: 5, impact: 1, zone: 'low' });
    expect(cells.find((c) => c.score === 25)?.zone).toBe('high');
    expect(cells.find((c) => c.score === 6)?.zone).toBe('low');
  });
  it('counts only open risks in their cell', () => {
    const cells = heatCells([risk(5, 5), risk(5, 5), risk(5, 5, 'closed'), risk(1, 1)]);
    expect(cells.find((c) => c.probability === 5 && c.impact === 5)?.count).toBe(2);
    expect(cells.find((c) => c.probability === 1 && c.impact === 1)?.count).toBe(1);
  });
});

describe('isAmount', () => {
  it('accepts plain decimals with at most 2 places', () => {
    for (const v of ['0', '1250.5', '-3.25', ' 10.00 ']) expect(isAmount(v)).toBe(true);
    for (const v of ['', '1.005', '1e3', '1,000', '$5', '.5', '--1'])
      expect(isAmount(v)).toBe(false);
  });
});
