import { describe, expect, it } from 'vitest';
import {
  assigneeShare,
  buildWeeks,
  carryOverdue,
  dayCapacity,
  divRound,
  loadState,
  placeEffort,
  scheduleModel,
  scheduledMinutes,
  splitEven,
  taskWindow,
  utilizationBp,
  weekBuckets,
  type MemberCalendar,
  type ShiftDay,
} from './capacity.math.js';
import { isoWeekday, localInstant, weekStart } from './capacity.time.js';

// Task 3.10: the capacity arithmetic with exact expected numbers (no float, no division by zero).

const NY = 'America/New_York';
/** Monday to Friday 09:00-17:00 with a 60 minute break: 420 minutes a day, 2100 a week. */
const office: ShiftDay[] = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  startMinute: 540,
  endMinute: 1020,
  breakMinutes: 60,
}));

function calendar(
  over: Partial<MemberCalendar> = {},
  days: ShiftDay[] = office,
  zone = NY,
): MemberCalendar {
  const s = scheduleModel('S', zone, days);
  return {
    schedules: new Map([['S', s]]),
    assignments: [],
    defaultScheduleId: 'S',
    orgHolidays: new Map(),
    scheduleHolidays: new Map(),
    leave: [],
    ...over,
  };
}

// 2026-03-02 is a Monday; the week is 03-02 .. 03-08.
const WEEK = { from: '2026-03-02', to: '2026-03-08' };
const weekOf = (cal: MemberCalendar, extra: Partial<Parameters<typeof buildWeeks>[0]> = {}) =>
  buildWeeks({ cal, ...WEEK, tasks: [], allocations: [], actualByDay: new Map(), ...extra });

describe('rounding and splitting', () => {
  it('rounds half up and never divides by zero', () => {
    expect(divRound(5, 10)).toBe(1);
    expect(divRound(4, 10)).toBe(0);
    expect(divRound(1, 2)).toBe(1);
    expect(utilizationBp(1, 16)).toBe(625);
    expect(utilizationBp(2, 3)).toBe(6667);
    expect(utilizationBp(1, 3)).toBe(3333);
    expect(utilizationBp(0, 100)).toBe(0);
    expect(utilizationBp(500, 0)).toBeNull();
    expect(utilizationBp(0, 0)).toBeNull();
  });

  it('splits minutes so the parts sum exactly, remainder first', () => {
    expect(splitEven(100, 3)).toEqual([34, 33, 33]);
    expect(splitEven(2, 5)).toEqual([1, 1, 0, 0, 0]);
    expect(splitEven(0, 3)).toEqual([0, 0, 0]);
    expect(splitEven(7, 0)).toEqual([]);
    expect(assigneeShare(100, ['c', 'a', 'b'], 'a')).toBe(34);
    expect(assigneeShare(100, ['c', 'a', 'b'], 'b')).toBe(33);
    expect(assigneeShare(100, ['c', 'a', 'b'], 'zzz')).toBe(0);
  });

  it('classifies the load state', () => {
    expect(loadState(0, 0)).toBe('unavailable');
    expect(loadState(60, 0)).toBe('unavailable');
    expect(loadState(100, 100)).toBe('within');
    expect(loadState(101, 100)).toBe('over');
  });
});

describe('calendar helpers', () => {
  it('ISO weekdays, week starts and week buckets clipped to the period', () => {
    expect(isoWeekday('2026-03-02')).toBe(1);
    expect(isoWeekday('2026-03-08')).toBe(7);
    expect(weekStart('2026-03-08')).toBe('2026-03-02');
    expect(weekBuckets('2026-03-04', '2026-03-17')).toEqual([
      { from: '2026-03-04', to: '2026-03-08' },
      { from: '2026-03-09', to: '2026-03-15' },
      { from: '2026-03-16', to: '2026-03-17' },
    ]);
    expect(weekBuckets('2026-03-02', '2026-03-02')).toEqual([
      { from: '2026-03-02', to: '2026-03-02' },
    ]);
  });

  it('task windows', () => {
    expect(taskWindow(null, null)).toBeNull();
    expect(taskWindow(null, '2026-03-05')).toEqual({ start: '2026-03-05', end: '2026-03-05' });
    expect(taskWindow('2026-03-05', null)).toEqual({ start: '2026-03-05', end: '2026-03-05' });
    expect(taskWindow('2026-03-09', '2026-03-05')).toEqual({
      start: '2026-03-05',
      end: '2026-03-05',
    });
  });
});

describe('available hours = scheduled - holidays - approved leave', () => {
  it('a plain week has 2100 available minutes and the weekend none', () => {
    const [w] = weekOf(calendar());
    expect(w).toMatchObject({
      scheduledMinutes: 2100,
      holidayMinutes: 0,
      leaveMinutes: 0,
      availableMinutes: 2100,
      state: 'within',
      utilizationBp: 0,
      unavailableReason: null,
    });
  });

  it('a weekday holiday removes the day', () => {
    const cal = calendar({ orgHolidays: new Map([['2026-03-04', 'Founders day']]) });
    expect(dayCapacity(cal, '2026-03-04')).toMatchObject({
      scheduled: 420,
      holiday: 420,
      holidayName: 'Founders day',
      available: 0,
    });
    const [w] = weekOf(cal);
    expect(w).toMatchObject({
      scheduledMinutes: 2100,
      holidayMinutes: 420,
      availableMinutes: 1680,
    });
    expect(w?.holidays).toEqual([{ day: '2026-03-04', name: 'Founders day' }]);
  });

  it('a holiday on a weekend removes nothing and is never counted twice', () => {
    const cal = calendar({
      orgHolidays: new Map([
        ['2026-03-07', 'Saturday holiday'],
        ['2026-03-08', 'Sunday holiday'],
      ]),
    });
    expect(dayCapacity(cal, '2026-03-07')).toMatchObject({
      scheduled: 0,
      holiday: 0,
      available: 0,
    });
    const [w] = weekOf(cal);
    expect(w).toMatchObject({ holidayMinutes: 0, availableMinutes: 2100 });
    expect(w?.holidays).toHaveLength(2);
  });

  it('a holiday on a weekend of a weekend-shift schedule does remove that shift', () => {
    const sat: ShiftDay[] = [{ weekday: 6, startMinute: 600, endMinute: 840, breakMinutes: 0 }];
    const cal = calendar({ orgHolidays: new Map([['2026-03-07', 'H']]) }, sat);
    expect(dayCapacity(cal, '2026-03-07')).toMatchObject({
      scheduled: 240,
      holiday: 240,
      available: 0,
    });
  });

  it('a schedule holiday applies only to that schedule', () => {
    const a = scheduleModel('A', NY, office);
    const b = scheduleModel('B', NY, office);
    const base = {
      schedules: new Map([
        ['A', a],
        ['B', b],
      ]),
      assignments: [],
      orgHolidays: new Map<string, string>(),
      scheduleHolidays: new Map([['A', new Map([['2026-03-04', 'A only']])]]),
      leave: [],
    };
    expect(dayCapacity({ ...base, defaultScheduleId: 'A' }, '2026-03-04').available).toBe(0);
    expect(dayCapacity({ ...base, defaultScheduleId: 'B' }, '2026-03-04').available).toBe(420);
  });

  it('whole-day and partial leave, never below zero, never on top of a holiday', () => {
    const cal = calendar({
      orgHolidays: new Map([['2026-03-04', 'H']]),
      leave: [
        { start: '2026-03-04', end: '2026-03-05', minutesPerDay: null },
        { start: '2026-03-02', end: '2026-03-02', minutesPerDay: 120 },
        { start: '2026-03-02', end: '2026-03-02', minutesPerDay: 90 },
        { start: '2026-03-03', end: '2026-03-03', minutesPerDay: 900 },
      ],
    });
    expect(dayCapacity(cal, '2026-03-02')).toMatchObject({ leave: 210, available: 210 });
    expect(dayCapacity(cal, '2026-03-03')).toMatchObject({ leave: 420, available: 0 });
    expect(dayCapacity(cal, '2026-03-04')).toMatchObject({ holiday: 420, leave: 0, available: 0 });
    expect(dayCapacity(cal, '2026-03-05')).toMatchObject({ leave: 420, available: 0 });
    const [w] = weekOf(cal);
    expect(w).toMatchObject({
      scheduledMinutes: 2100,
      holidayMinutes: 420,
      leaveMinutes: 210 + 420 + 420,
      availableMinutes: 2100 - 420 - 1050,
    });
    expect(w?.availableMinutes).toBe(630);
  });

  it('the schedule in force follows dated assignments', () => {
    const half: ShiftDay[] = [1, 2, 3, 4, 5].map((weekday) => ({
      weekday,
      startMinute: 540,
      endMinute: 780,
      breakMinutes: 0,
    }));
    const cal: MemberCalendar = {
      ...calendar(),
      schedules: new Map([
        ['S', scheduleModel('S', NY, office)],
        ['H', scheduleModel('H', NY, half)],
      ]),
      assignments: [{ from: '2026-03-04', scheduleId: 'H' }],
    };
    expect(dayCapacity(cal, '2026-03-03').scheduled).toBe(420);
    expect(dayCapacity(cal, '2026-03-04').scheduled).toBe(240);
    const [w] = weekOf(cal);
    expect(w?.scheduledMinutes).toBe(420 * 2 + 240 * 3);
  });
});

describe('daylight saving boundaries', () => {
  const night: ShiftDay[] = [{ weekday: 6, startMinute: 1320, endMinute: 1800, breakMinutes: 0 }];
  const s = scheduleModel('N', NY, night);

  it('a Saturday 22:00 to 06:00 shift is 8h normally, 7h when clocks go forward, 9h when they go back', () => {
    expect(scheduledMinutes(s, '2026-02-28')).toBe(480);
    expect(scheduledMinutes(s, '2026-03-07')).toBe(420);
    expect(scheduledMinutes(s, '2026-10-24')).toBe(480);
    expect(scheduledMinutes(s, '2026-10-31')).toBe(540);
  });

  it('a start inside the skipped hour moves forward; a repeated hour means the first occurrence', () => {
    const sun: ShiftDay[] = [{ weekday: 7, startMinute: 150, endMinute: 630, breakMinutes: 0 }];
    const spring = scheduleModel('Sp', NY, sun);
    // 02:30 does not exist on 2026-03-08: it becomes 03:30 EDT (07:30Z); the shift ends 10:30 EDT (14:30Z).
    expect(localInstant('2026-03-08', 150, NY).toISOString()).toBe('2026-03-08T07:30:00.000Z');
    expect(scheduledMinutes(spring, '2026-03-08')).toBe(420);
    const fall = scheduleModel('F', NY, [
      { weekday: 7, startMinute: 90, endMinute: 570, breakMinutes: 0 },
    ]);
    // 01:30 happens twice on 2026-11-01: the first is 01:30 EDT (05:30Z); the shift ends 09:30 EST (14:30Z).
    expect(localInstant('2026-11-01', 90, NY).toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(scheduledMinutes(fall, '2026-11-01')).toBe(540);
  });

  it('works for zones east of Greenwich and without daylight saving', () => {
    // Europe/Cairo went back at 2026-10-30 00:00 local (23:00 local on the 29th repeats).
    const cairoNight = scheduleModel('C', 'Africa/Cairo', [
      { weekday: 4, startMinute: 1320, endMinute: 1800, breakMinutes: 0 },
    ]);
    expect(scheduledMinutes(cairoNight, '2026-10-29')).toBe(540);
    const utc = scheduleModel('U', 'UTC', night);
    expect(scheduledMinutes(utc, '2026-03-07')).toBe(480);
  });

  it('the DST week shows in the weekly total', () => {
    const cal = calendar({}, night);
    const [w] = buildWeeks({
      cal,
      from: '2026-03-02',
      to: '2026-03-08',
      tasks: [],
      allocations: [],
      actualByDay: new Map(),
    });
    expect(w?.availableMinutes).toBe(420);
  });
});

describe('zero capacity is a state, never a division', () => {
  it('no schedule at all', () => {
    const cal = calendar({ defaultScheduleId: null });
    const [w] = weekOf(cal, {
      tasks: [
        {
          taskId: 't1',
          projectId: 'p',
          window: { start: '2026-03-03', end: '2026-03-03' },
          minutes: 300,
        },
      ],
    });
    expect(w).toMatchObject({
      availableMinutes: 0,
      assignedMinutes: 300,
      unavailableEffortMinutes: 300,
      utilizationBp: null,
      state: 'unavailable',
      unavailableReason: 'no_schedule',
      scheduledWorkOnUnavailable: true,
      conflict: true,
    });
  });

  it('a week fully on leave, and a schedule without working days', () => {
    const away = calendar({
      leave: [{ start: '2026-03-02', end: '2026-03-08', minutesPerDay: null }],
    });
    const [w] = weekOf(away);
    expect(w).toMatchObject({
      scheduledMinutes: 2100,
      availableMinutes: 0,
      utilizationBp: null,
      state: 'unavailable',
      unavailableReason: 'holiday_or_leave',
      scheduledWorkOnUnavailable: false,
      conflict: false,
    });
    const none = calendar({}, []);
    expect(weekOf(none)[0]).toMatchObject({
      state: 'unavailable',
      unavailableReason: 'no_working_time',
    });
  });

  it('zero available with allocation: no ratio either', () => {
    const cal = calendar({ defaultScheduleId: null });
    const [w] = weekOf(cal, {
      allocations: [
        {
          id: 'a',
          projectId: 'p',
          start: '2026-03-02',
          end: '2026-03-08',
          unit: 'minutes_per_week',
          amount: 600,
        },
      ],
    });
    expect(w).toMatchObject({ allocatedMinutes: 600, allocationBp: null, overAllocated: true });
  });
});

describe('planned utilization = assigned effort / available', () => {
  const t = (taskId: string, start: string, end: string, minutes: number | null) => ({
    taskId,
    projectId: 'P',
    window: { start, end },
    minutes,
  });

  it('spreads a task over its working days', () => {
    const cal = calendar();
    expect(
      placeEffort(cal, { start: '2026-03-02', end: '2026-03-06' }, 1050).map((p) => p.minutes),
    ).toEqual([210, 210, 210, 210, 210]);
    expect(
      placeEffort(cal, { start: '2026-03-02', end: '2026-03-04' }, 100).map((p) => p.minutes),
    ).toEqual([34, 33, 33]);
    // Fri-Mon over a weekend: two working days.
    expect(placeEffort(cal, { start: '2026-03-06', end: '2026-03-09' }, 601)).toEqual([
      { day: '2026-03-06', minutes: 301 },
      { day: '2026-03-09', minutes: 300 },
    ]);
    // Only a Saturday: nothing to spread over, everything lands on the due day.
    expect(placeEffort(cal, { start: '2026-03-07', end: '2026-03-07' }, 90)).toEqual([
      { day: '2026-03-07', minutes: 90 },
    ]);
  });

  it('exact figures for a week: 1050 / 2100 = 50.00 %', () => {
    const [w] = weekOf(calendar(), { tasks: [t('A', '2026-03-02', '2026-03-06', 1050)] });
    expect(w).toMatchObject({
      availableMinutes: 2100,
      assignedMinutes: 1050,
      utilizationBp: 5000,
      state: 'within',
      conflict: false,
    });
    expect(w?.contributors).toEqual([{ taskId: 'A', projectId: 'P', minutes: 1050 }]);
  });

  it('overbooking is a conflict explained by its tasks, largest first', () => {
    const [w] = weekOf(calendar(), {
      tasks: [t('A', '2026-03-02', '2026-03-06', 1050), t('B', '2026-03-04', '2026-03-04', 2100)],
    });
    expect(w).toMatchObject({
      assignedMinutes: 3150,
      utilizationBp: 15000,
      state: 'over',
      conflict: true,
    });
    expect(w?.contributors.map((c) => [c.taskId, c.minutes])).toEqual([
      ['B', 2100],
      ['A', 1050],
    ]);
  });

  it('effort on a holiday is assigned but reported as unavailable effort', () => {
    const cal = calendar({ orgHolidays: new Map([['2026-03-04', 'H']]) });
    const [w] = weekOf(cal, { tasks: [t('A', '2026-03-04', '2026-03-04', 120)] });
    expect(w).toMatchObject({
      availableMinutes: 1680,
      assignedMinutes: 120,
      unavailableEffortMinutes: 120,
      utilizationBp: 714,
    });
  });

  it('a task over two weeks is split between them; a period shorter than the task counts only its part', () => {
    const cal = calendar();
    const weeks = buildWeeks({
      cal,
      from: '2026-03-02',
      to: '2026-03-15',
      tasks: [t('A', '2026-03-06', '2026-03-09', 601)],
      allocations: [],
      actualByDay: new Map(),
    });
    expect(weeks.map((w) => w.assignedMinutes)).toEqual([301, 300]);
    const clipped = buildWeeks({
      cal,
      from: '2026-03-09',
      to: '2026-03-15',
      tasks: [t('A', '2026-03-06', '2026-03-09', 601)],
      allocations: [],
      actualByDay: new Map(),
    });
    expect(clipped.map((w) => w.assignedMinutes)).toEqual([300]);
  });

  it('carries an overdue open task to the next seven days and leaves other windows alone', () => {
    expect(carryOverdue({ start: '2026-03-02', end: '2026-03-04' }, '2026-03-05')).toEqual({
      start: '2026-03-05',
      end: '2026-03-11',
    });
    const due = { start: '2026-03-02', end: '2026-03-05' };
    expect(carryOverdue(due, '2026-03-05')).toEqual(due);
  });

  it('unestimated tasks are counted apart and add no minutes', () => {
    const [w] = weekOf(calendar(), {
      tasks: [
        t('U1', '2026-03-02', '2026-03-03', null),
        t('U2', '2026-03-09', '2026-03-10', null),
        t('A', '2026-03-02', '2026-03-02', 420),
      ],
    });
    expect(w).toMatchObject({ unestimatedTasks: 1, assignedMinutes: 420, utilizationBp: 2000 });
  });

  it('actual time is reported next to the plan', () => {
    const [w] = weekOf(calendar(), {
      actualByDay: new Map([
        ['2026-03-02', 400],
        ['2026-03-03', 35],
      ]),
    });
    expect(w?.actualMinutes).toBe(435);
  });

  it('allocations: percent of available, hours per week prorated by working days', () => {
    const cal = calendar({ orgHolidays: new Map([['2026-03-04', 'H']]) });
    const [w] = weekOf(cal, {
      allocations: [
        {
          id: 'pct',
          projectId: 'P',
          start: '2026-03-02',
          end: '2026-03-08',
          unit: 'percent',
          amount: 50,
        },
        {
          id: 'hrs',
          projectId: 'Q',
          start: '2026-03-02',
          end: '2026-03-04',
          unit: 'minutes_per_week',
          amount: 600,
        },
      ],
    });
    // percent: 50 % of 1680 = 840. hours: Mon-Wed is 3 of 5 working days = 360.
    expect(w?.allocations).toEqual([
      { allocationId: 'pct', projectId: 'P', minutes: 840 },
      { allocationId: 'hrs', projectId: 'Q', minutes: 360 },
    ]);
    expect(w).toMatchObject({ allocatedMinutes: 1200, allocationBp: 7143, overAllocated: false });
  });

  it('over-allocation is flagged', () => {
    const [w] = weekOf(calendar(), {
      allocations: [
        {
          id: 'a',
          projectId: 'P',
          start: '2026-03-02',
          end: '2026-03-08',
          unit: 'minutes_per_week',
          amount: 2400,
        },
      ],
    });
    expect(w).toMatchObject({ allocatedMinutes: 2400, allocationBp: 11429, overAllocated: true });
  });
});
