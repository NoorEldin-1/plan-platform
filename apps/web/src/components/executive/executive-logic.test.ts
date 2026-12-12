import { describe, expect, it } from 'vitest';
import {
  addDays,
  filterQuery,
  formatRatio,
  isOver,
  parseFilters,
  presetRange,
  ratioValue,
  splitMinutes,
} from './executive-logic';

const id = '0b7f6d52-0a4c-4f0e-9a61-3d2d3b1f7c11';

describe('parseFilters', () => {
  it('keeps valid filters', () => {
    expect(
      parseFilters({ from: '2026-12-01', to: '2026-12-12', departmentId: id, projectId: id }),
    ).toEqual({ from: '2026-12-01', to: '2026-12-12', departmentId: id, projectId: id });
  });
  it('drops invalid or inconsistent values', () => {
    expect(
      parseFilters({ from: '2026-13-01', to: 'x', departmentId: 'nope', projectId: ['z'] }),
    ).toEqual({});
    expect(parseFilters({ from: '2026-12-12', to: '2026-12-01' })).toEqual({});
    expect(parseFilters({ from: '2026-12-01' })).toEqual({ from: '2026-12-01' });
    expect(parseFilters({ to: '2026-12-01' })).toEqual({ to: '2026-12-01' });
  });
  it('takes the first of repeated parameters', () => {
    expect(parseFilters({ projectId: [id, 'x'] })).toEqual({ projectId: id });
  });
});

describe('filterQuery', () => {
  it('serializes only what is set and lets extras override', () => {
    expect(filterQuery({})).toBe('');
    expect(filterQuery({ from: '2026-12-01', to: '2026-12-12' })).toBe(
      '?from=2026-12-01&to=2026-12-12',
    );
    expect(filterQuery({ from: '2026-12-01' }, { from: '2026-11-01' })).toBe('?from=2026-11-01');
  });
});

describe('periods', () => {
  it('adds days across month ends and builds inclusive presets', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(presetRange('2026-12-12', 30)).toEqual({ from: '2026-11-13', to: '2026-12-12' });
    expect(presetRange('2026-12-12', 1)).toEqual({ from: '2026-12-12', to: '2026-12-12' });
  });
});

describe('exact display helpers', () => {
  it('formats a ratio string as a percent and never invents a zero', () => {
    expect(formatRatio('0.6667', 'en-US')).toBe('66.67%');
    expect(formatRatio('1.0000', 'en-US')).toBe('100%');
    expect(formatRatio('0.0000', 'en-US')).toBe('0%');
    expect(formatRatio(null, 'en-US')).toBeNull();
    expect(formatRatio('0.4', 'ar-EG')).toMatch(/٤٠/);
    expect(ratioValue(null)).toBe(0);
    expect(ratioValue('0.5000')).toBe(0.5);
  });
  it('splits minutes and flags negative variance', () => {
    expect(splitMinutes(150)).toEqual({ h: 2, m: 30 });
    expect(isOver('-10.00')).toBe(true);
    expect(isOver('0.00')).toBe(false);
  });
});
