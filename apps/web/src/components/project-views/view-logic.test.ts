import { describe, expect, it } from 'vitest';
import type { TaskSummary } from '../../lib/api/tasks';
import {
  activeCount,
  applyFilters,
  groupTasks,
  monthGrid,
  parseFilters,
  parseMonth,
  sameFilters,
  scheduleTasks,
  shiftMonth,
  toQuery,
} from './view-logic';

const M1 = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';
const task = (over: Partial<TaskSummary>): TaskSummary =>
  ({
    id: 't',
    code: 'P-1',
    title: 'Task',
    status: 'todo',
    priority: 'normal',
    assignees: [],
    tags: [],
    dueDate: null,
    ...over,
  }) as TaskSummary;
const ctx = { me: M1, today: '2026-12-12' };
const p = (s: string) => new URLSearchParams(s);

describe('parseFilters', () => {
  it('reads every key and drops unknown or malformed values', () => {
    expect(
      parseFilters(
        p(
          `assignee=me&status=in_review&priority=high&label=ux&from=2026-12-01&to=2026-12-31&q=%20home%20&overdue=1`,
        ),
      ),
    ).toEqual({
      assignee: 'me',
      status: 'in_review',
      priority: 'high',
      label: 'ux',
      from: '2026-12-01',
      to: '2026-12-31',
      q: 'home',
      overdue: '1',
    });
    expect(
      parseFilters(p('assignee=bob&status=nope&priority=x&from=2026-02-31&to=soon&overdue=yes')),
    ).toEqual({});
    expect(parseFilters(p(`assignee=${M1.toUpperCase()}`))).toEqual({ assignee: M1 });
  });
  it('round-trips through toQuery', () => {
    const f = parseFilters(p('status=todo&label=a+b&q=x'));
    expect(parseFilters(p(toQuery(f)))).toEqual(f);
    expect(toQuery({}, { group: 'none', month: '' })).toBe('group=none');
    expect(activeCount(f)).toBe(3);
    expect(sameFilters(f, { status: 'todo', label: 'a b', q: 'x' })).toBe(true);
    expect(sameFilters(f, {})).toBe(false);
  });
});

describe('applyFilters', () => {
  const tasks = [
    task({
      id: '1',
      code: 'P-1',
      title: 'Design home',
      assignees: [{ membershipId: M1 } as never],
      tags: ['ux'],
      dueDate: '2026-12-10',
      priority: 'high',
    }),
    task({
      id: '2',
      code: 'P-2',
      title: 'Build',
      assignees: [{ membershipId: M2 } as never],
      dueDate: '2026-12-20',
    }),
    task({ id: '3', code: 'P-3', title: 'Ship', status: 'completed', dueDate: '2026-12-01' }),
  ];
  const ids = (f: Parameters<typeof applyFilters>[1]) =>
    applyFilters(tasks, f, ctx).map((t) => t.id);
  it('filters by assignee (me, none, id), status, priority, label', () => {
    expect(ids({ assignee: 'me' })).toEqual(['1']);
    expect(ids({ assignee: 'none' })).toEqual(['3']);
    expect(ids({ assignee: M2 })).toEqual(['2']);
    expect(applyFilters(tasks, { assignee: 'me' }, { me: null, today: ctx.today })).toEqual([]);
    expect(ids({ status: 'completed' })).toEqual(['3']);
    expect(ids({ priority: 'high' })).toEqual(['1']);
    expect(ids({ label: 'ux' })).toEqual(['1']);
  });
  it('filters by due range, search and overdue (completed work is never overdue)', () => {
    expect(ids({ from: '2026-12-05', to: '2026-12-15' })).toEqual(['1']);
    expect(ids({ from: '2026-12-05' })).toEqual(['1', '2']);
    expect(ids({ q: 'p-2' })).toEqual(['2']);
    expect(ids({ q: 'HOME' })).toEqual(['1']);
    expect(ids({ overdue: '1' })).toEqual(['1']);
  });
});

describe('groupTasks', () => {
  it('orders status groups like the workflow and keeps unassigned last', () => {
    const t = [
      task({ id: 'a', status: 'completed' }),
      task({ id: 'b', status: 'backlog' }),
      task({ id: 'c', status: 'todo' }),
    ];
    expect(groupTasks(t, 'status').map((g) => g.key)).toEqual(['backlog', 'todo', 'completed']);
    const a = [
      task({ id: 'a' }),
      task({
        id: 'b',
        assignees: [
          { membershipId: M1, displayName: 'Zed' } as never,
          { membershipId: M2, displayName: 'Amy' } as never,
        ],
      }),
    ];
    expect(groupTasks(a, 'assignee').map((g) => g.value)).toEqual(['Amy', 'Zed', '']);
    expect(groupTasks([], 'none')).toEqual([]);
    expect(groupTasks(t, 'none')).toHaveLength(1);
  });
});

describe('calendar math', () => {
  it('builds whole weeks from the chosen week start (December 2026 starts on a Tuesday)', () => {
    const sun = monthGrid({ year: 2026, month: 12 }, 0);
    expect(sun).toHaveLength(5);
    expect(sun[0]![0]).toEqual({ date: '2026-11-29', inMonth: false });
    expect(sun[0]![2]).toEqual({ date: '2026-12-01', inMonth: true });
    expect(sun[4]![6]!.date).toBe('2027-01-02');
    const sat = monthGrid({ year: 2026, month: 12 }, 6);
    expect(sat[0]![0]!.date).toBe('2026-11-28');
    expect(sat.every((w) => w.length === 7)).toBe(true);
  });
  it('handles February of a leap year and year boundaries', () => {
    const feb = monthGrid({ year: 2028, month: 2 }, 1);
    expect(feb.flat().filter((d) => d.inMonth)).toHaveLength(29);
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(parseMonth('2026-13', { year: 1, month: 1 })).toEqual({ year: 1, month: 1 });
    expect(parseMonth('2026-07', { year: 1, month: 1 })).toEqual({ year: 2026, month: 7 });
  });
  it('places tasks on their due day and lists the rest as unscheduled', () => {
    const { byDay, unscheduled } = scheduleTasks([
      task({ id: 'a', dueDate: '2026-12-03' }),
      task({ id: 'b', dueDate: '2026-12-03' }),
      task({ id: 'c' }),
    ]);
    expect(byDay.get('2026-12-03')).toHaveLength(2);
    expect(unscheduled.map((t) => t.id)).toEqual(['c']);
  });
});
