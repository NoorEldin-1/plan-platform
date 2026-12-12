import { describe, expect, it } from 'vitest';
import { auditApiQuery, parseAuditFilters } from './audit-filters';

describe('audit URL filters', () => {
  it('trims, caps and drops invalid dates', () => {
    const f = parseAuditFilters({
      operation: '  role.grant ',
      resourceType: 'x'.repeat(300),
      from: '2026-02-30x',
      to: '2026-03-01',
    });
    expect(f.operation).toBe('role.grant');
    expect(f.resourceType).toHaveLength(100);
    expect(f.from).toBe('');
    expect(f.to).toBe('2026-03-01');
  });

  it('turns days into inclusive UTC bounds and omits empty filters', () => {
    expect(auditApiQuery(parseAuditFilters({ from: '2026-01-01', to: '2026-01-02' }))).toEqual({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-02T23:59:59.999Z',
    });
    expect(auditApiQuery(parseAuditFilters({}))).toEqual({});
  });

  it('takes the first value of a repeated parameter', () => {
    expect(parseAuditFilters({ operation: ['a', 'b'] }).operation).toBe('a');
  });
});
