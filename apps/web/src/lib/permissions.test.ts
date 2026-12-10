import { describe, expect, it } from 'vitest';
import { hasPermission } from './permissions';

describe('hasPermission', () => {
  it('allows when nothing is required', () => {
    expect(hasPermission([], undefined)).toBe(true);
    expect(hasPermission([], [])).toBe(true);
  });

  it('denies by default', () => {
    expect(hasPermission([], 'project.read')).toBe(false);
    expect(hasPermission(['task.update'], 'project.read')).toBe(false);
  });

  it('matches exact permissions', () => {
    expect(hasPermission(['project.read'], 'project.read')).toBe(true);
  });

  it('matches any of several requirements', () => {
    expect(hasPermission(['time.log'], ['approval.decide', 'time.log'])).toBe(true);
    expect(hasPermission(['task.update'], ['approval.decide', 'time.log'])).toBe(false);
  });

  it('supports the owner wildcard and namespace wildcards', () => {
    expect(hasPermission(['*'], 'anything.at.all')).toBe(true);
    expect(hasPermission(['project.*'], 'project.manage')).toBe(true);
    expect(hasPermission(['project.*'], 'projectx.manage')).toBe(false);
    expect(hasPermission(['project.*'], 'task.read')).toBe(false);
  });
});
