import { describe, expect, it } from 'vitest';
import {
  chartRows,
  addDays,
  filterQuery,
  formatCell,
  parseReportFilters,
  presetRange,
  refHref,
  rowTitle,
} from './reports-logic';

describe('parseReportFilters', () => {
  it('defaults to the projects overview and drops invalid values', () => {
    expect(parseReportFilters({})).toEqual({ type: 'projects_overview' });
    expect(
      parseReportFilters({
        type: 'nope',
        from: '2026-13-01',
        to: 'x',
        projectId: 'zzz',
        granularity: 'hour',
        currency: 'US',
      }),
    ).toEqual({ type: 'projects_overview' });
  });

  it('keeps valid values and normalizes case', () => {
    expect(
      parseReportFilters({
        type: 'budget_variance',
        from: '2026-03-01',
        to: '2026-03-31',
        granularity: 'week',
        projectId: '11111111-1111-4111-8111-111111111111',
        currency: 'usd',
      }),
    ).toEqual({
      type: 'budget_variance',
      from: '2026-03-01',
      to: '2026-03-31',
      granularity: 'week',
      projectId: '11111111-1111-4111-8111-111111111111',
      currency: 'USD',
    });
  });

  it('drops an inverted range whole', () => {
    expect(parseReportFilters({ from: '2026-03-31', to: '2026-03-01' })).toEqual({
      type: 'projects_overview',
    });
  });
});

describe('links and presets', () => {
  it('builds a query that keeps the filters', () => {
    expect(filterQuery({ type: 'time_by_period', from: '2026-03-01' }, { to: '2026-03-07' })).toBe(
      '?type=time_by_period&from=2026-03-01&to=2026-03-07',
    );
  });
  it('presets are inclusive ranges ending today', () => {
    expect(presetRange('2026-03-10', 7)).toEqual({ from: '2026-03-04', to: '2026-03-10' });
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('formatCell', () => {
  it('formats exact money without converting to a float', () => {
    expect(formatCell('1000.50', 'money', 'en-US', 'USD')).toBe('$1,000.50');
    expect(formatCell('-150.50', 'money', 'en-US', 'USD')).toBe('-$150.50');
    expect(formatCell('9007199254740993.10', 'money', 'en-US', 'USD')).toBe(
      '$9,007,199,254,740,993.10',
    );
    expect(formatCell('850.00', 'money', 'ar-EG', 'EGP')).toContain('٨٥٠٫٠٠');
  });
  it('shows a missing value as a dash, never zero', () => {
    expect(formatCell(null, 'ratio', 'en-US', null)).toBe('–');
    expect(formatCell(0, 'integer', 'en-US', null)).toBe('0');
  });
  it('formats ratios, hours and dates', () => {
    expect(formatCell('0.8496', 'ratio', 'en-US', null)).toBe('84.96%');
    expect(formatCell('3.33', 'decimal', 'en-US', null)).toBe('3.33');
    expect(formatCell('2026-03-08', 'date', 'en-US', null)).toBe('Mar 8, 2026');
  });
});

describe('rowTitle', () => {
  it('prefers the Arabic title on the Arabic page', () => {
    expect(rowTitle({ title: 'Site', titleAr: 'موقع' }, true)).toBe('موقع');
    expect(rowTitle({ title: 'Site', titleAr: null }, true)).toBe('Site');
    expect(rowTitle({ title: 'Site', titleAr: 'موقع' }, false)).toBe('Site');
  });
});

describe('brand filter and drill-down', () => {
  const brand = '22222222-2222-4222-8222-222222222222';
  it('keeps a valid brand id, drops a malformed one, and carries it in links', () => {
    expect(
      parseReportFilters({ type: 'campaigns_overview', brandId: brand.toUpperCase() }),
    ).toEqual({
      type: 'campaigns_overview',
      brandId: brand,
    });
    expect(parseReportFilters({ type: 'campaigns_overview', brandId: 'nope' })).toEqual({
      type: 'campaigns_overview',
    });
    expect(filterQuery({ type: 'campaigns_overview', brandId: brand })).toBe(
      `?type=campaigns_overview&brandId=${brand}`,
    );
  });

  it('links a project row to its page and a campaign row to its studio campaign', () => {
    expect(refHref({ kind: 'project', id: 'abc' })).toBe('/projects/abc');
    expect(refHref({ kind: 'campaign', id: 'abc' })).toBe('/studio/campaigns/abc');
  });
});

describe('chart rows', () => {
  it('keeps every period in order and adds rows of the same period up', () => {
    const rows = [
      { bucket: '2027-01-04', hours: '1.50' },
      { bucket: '2027-01-04', hours: '2.00' },
      { bucket: '2027-01-11', hours: '9.00' },
    ];
    expect(chartRows({ type: 'time_by_period', rows }, false)).toEqual([
      { label: '2027-01-04', values: [3.5] },
      { label: '2027-01-11', values: [9] },
    ]);
  });

  it('shows the biggest ten of the others, and nothing for zeros or reports without a chart', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      person: `P${i}`,
      completed: i,
      tasksOverdue: 0,
    }));
    const shown = chartRows({ type: 'team_performance', rows }, false);
    expect(shown).toHaveLength(10);
    expect(shown[0]).toEqual({ label: 'P11', values: [11, 0] });
    expect(chartRows({ type: 'team_performance', rows: rows.slice(0, 1) }, false)).toEqual([]);
    expect(chartRows({ type: 'risks_overview', rows }, false)).toEqual([]);
  });
});
