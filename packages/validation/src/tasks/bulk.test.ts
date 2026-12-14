import { describe, expect, it } from 'vitest';
import { bulkUpdateTasks } from './bulk.js';

const id = '3f6c1b0e-7d52-4a39-9d0b-1a2b3c4d5e6f';
const id2 = '4f6c1b0e-7d52-4a39-9d0b-1a2b3c4d5e6f';
const ok = (changes: unknown, items: unknown = [{ id, expectedVersion: 1 }]) =>
  bulkUpdateTasks.safeParse({ items, changes });

describe('bulkUpdateTasks', () => {
  it('accepts each kind of change', () => {
    expect(ok({ status: 'todo' }).success).toBe(true);
    expect(ok({ priority: 'high' }).success).toBe(true);
    expect(ok({ assignees: { mode: 'add', membershipIds: [id2] } }).success).toBe(true);
    expect(ok({ assignees: { mode: 'set', membershipIds: [] } }).success).toBe(true);
    expect(ok({ dueDate: '2026-12-20', startDate: null }).success).toBe(true);
    expect(ok({ addTags: ['Urgent', 'urgent', 'ops'] }).success).toBe(true);
  });

  it('normalises labels', () => {
    const r = ok({ addTags: [' Urgent ', 'urgent', 'ops'] });
    expect(r.success && r.data.changes.addTags).toEqual(['Urgent', 'ops']);
  });

  it('needs at least one change and at least one task', () => {
    expect(ok({}).success).toBe(false);
    expect(ok({ priority: 'low' }, []).success).toBe(false);
  });

  it('rejects unknown fields, duplicates, a reason without a status and reversed dates', () => {
    expect(ok({ title: 'x' }).success).toBe(false);
    expect(
      ok({ priority: 'low' }, [
        { id, expectedVersion: 1 },
        { id, expectedVersion: 2 },
      ]).success,
    ).toBe(false);
    expect(ok({ priority: 'low', reason: 'because' }).success).toBe(false);
    expect(ok({ status: 'blocked', reason: 'waiting' }).success).toBe(true);
    expect(ok({ startDate: '2026-12-20', dueDate: '2026-12-19' }).success).toBe(false);
    expect(ok({ assignees: { mode: 'remove', membershipIds: [] } }).success).toBe(false);
  });

  it('caps the batch at 100 tasks', () => {
    const many = Array.from({ length: 101 }, (_, i) => ({
      id: `3f6c1b0e-7d52-4a39-9d0b-${String(i).padStart(12, '0')}`,
      expectedVersion: 1,
    }));
    expect(ok({ priority: 'low' }, many).success).toBe(false);
    expect(ok({ priority: 'low' }, many.slice(0, 100)).success).toBe(true);
  });
});
