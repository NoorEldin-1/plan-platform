import { describe, expect, it } from 'vitest';
import {
  createSavedViewBody,
  deleteSavedViewQuery,
  savedViewFilters,
  updateSavedViewBody,
} from './saved-views.schemas.js';

const M = '11111111-1111-4111-8111-111111111111';

describe('savedViewFilters', () => {
  it('accepts every filter the views offer', () => {
    const f = {
      assignee: M.toUpperCase(),
      status: 'in_review',
      priority: 'urgent',
      label: 'ux',
      from: '2026-12-01',
      to: '2026-12-31',
      q: 'home',
      overdue: '1',
    };
    expect(savedViewFilters.parse(f)).toEqual({ ...f, assignee: M });
    expect(savedViewFilters.parse({ assignee: 'me' })).toEqual({ assignee: 'me' });
    expect(savedViewFilters.parse({ assignee: 'none' })).toEqual({ assignee: 'none' });
    expect(savedViewFilters.parse({})).toEqual({});
  });

  it.each([
    [{ secret: 'x' }],
    [{ status: 'done' }],
    [{ priority: 'critical' }],
    [{ assignee: 'bob' }],
    [{ from: '2026-02-31' }],
    [{ to: '12/31/2026' }],
    [{ overdue: '0' }],
    [{ label: '' }],
    [{ q: 'x'.repeat(121) }],
  ])('refuses %j', (bad) => {
    expect(savedViewFilters.safeParse(bad).success).toBe(false);
  });
});

describe('create / update / delete bodies', () => {
  it('defaults the kind to list and the view to personal, and trims the name', () => {
    expect(createSavedViewBody.parse({ name: '  Mine ', filters: { q: 'a' } })).toEqual({
      name: 'Mine',
      kind: 'list',
      filters: { q: 'a' },
      shared: false,
    });
  });
  it('refuses blank names, unknown kinds and extra keys', () => {
    expect(createSavedViewBody.safeParse({ name: ' ', filters: {} }).success).toBe(false);
    expect(createSavedViewBody.safeParse({ name: 'a', kind: 'gantt', filters: {} }).success).toBe(
      false,
    );
    expect(createSavedViewBody.safeParse({ name: 'a', filters: {}, owner: 'x' }).success).toBe(
      false,
    );
    expect(createSavedViewBody.safeParse({ name: 'x'.repeat(81), filters: {} }).success).toBe(
      false,
    );
  });
  it('an update needs a version and at least one change', () => {
    expect(updateSavedViewBody.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(updateSavedViewBody.safeParse({ name: 'x' }).success).toBe(false);
    expect(updateSavedViewBody.parse({ expectedVersion: 2, shared: true })).toEqual({
      expectedVersion: 2,
      shared: true,
    });
  });
  it('a delete query coerces the version', () => {
    expect(deleteSavedViewQuery.parse({ expectedVersion: '3' })).toEqual({ expectedVersion: 3 });
    expect(deleteSavedViewQuery.safeParse({ expectedVersion: '0' }).success).toBe(false);
  });
});
