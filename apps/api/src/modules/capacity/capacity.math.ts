import { addDays, eachDay, isoWeekday, localInstant, weekStart } from './capacity.time.js';

/**
 * Capacity and utilization arithmetic (spec p.9, task 3.10). Pure and integer-only: every amount is whole minutes,
 * every ratio a whole number of basis points (1 bp = 0.01 %), rounded half up. No floating point, no division by zero.
 *
 *   available   = scheduled working minutes - holiday minutes - approved leave minutes
 *   utilization = assigned effort / available   (basis points; null when available is 0)
 *
 * Rulings are documented in `docs/capacity-workload.md`.
 */

export interface ShiftDay {
  /** ISO weekday, Monday = 1 ... Sunday = 7. */
  weekday: number;
  /** Minutes after local midnight the shift starts. */
  startMinute: number;
  /** Minutes after local midnight of the START day the shift ends (above 1440 = it ends the next day). */
  endMinute: number;
  breakMinutes: number;
}

export interface ScheduleModel {
  id: string;
  timeZone: string;
  byWeekday: Map<number, ShiftDay>;
  /** Memoized elapsed minutes per start day (the daylight-saving aware measurement is the expensive part). */
  cache: Map<string, number>;
}

export function scheduleModel(
  id: string,
  timeZone: string,
  days: readonly ShiftDay[],
): ScheduleModel {
  return { id, timeZone, byWeekday: new Map(days.map((d) => [d.weekday, d])), cache: new Map() };
}

/** Nominal length of a shift, ignoring daylight-saving changes. */
export const nominalMinutes = (s: ShiftDay): number =>
  Math.max(0, s.endMinute - s.startMinute - s.breakMinutes);

/**
 * Real elapsed working minutes of the shift that STARTS on `day` (it belongs to its start day): the wall clock is
 * resolved in the schedule's zone, so a night shift over a clock change is one hour shorter or longer.
 */
export function scheduledMinutes(schedule: ScheduleModel, day: string): number {
  const cached = schedule.cache.get(day);
  if (cached !== undefined) return cached;
  const shift = schedule.byWeekday.get(isoWeekday(day));
  let minutes = 0;
  if (shift) {
    const start = localInstant(day, shift.startMinute, schedule.timeZone).getTime();
    const end = localInstant(day, shift.endMinute, schedule.timeZone).getTime();
    minutes = Math.max(0, Math.round((end - start) / 60_000) - shift.breakMinutes);
  }
  schedule.cache.set(day, minutes);
  return minutes;
}

export interface LeaveRange {
  start: string;
  end: string;
  /** null = whole days. */
  minutesPerDay: number | null;
}

export interface MemberCalendar {
  schedules: Map<string, ScheduleModel>;
  /** Ascending by `from`: the schedule in force on a day is the last one starting on or before it. */
  assignments: { from: string; scheduleId: string }[];
  defaultScheduleId: string | null;
  /** Organization-wide holidays: day -> name. */
  orgHolidays: Map<string, string>;
  /** Holidays of one schedule: schedule id -> day -> name. */
  scheduleHolidays: Map<string, Map<string, string>>;
  /** Approved leave only. */
  leave: LeaveRange[];
}

export function scheduleFor(cal: MemberCalendar, day: string): ScheduleModel | null {
  let id: string | null = null;
  for (const a of cal.assignments) {
    if (a.from <= day) id = a.scheduleId;
    else break;
  }
  id ??= cal.defaultScheduleId;
  return id ? (cal.schedules.get(id) ?? null) : null;
}

export interface DayCapacity {
  /** The schedule in force, or null (no assignment and no default: the member has no capacity at all). */
  scheduleId: string | null;
  scheduled: number;
  holiday: number;
  holidayName: string | null;
  leave: number;
  available: number;
}

/**
 * One day. A holiday removes the day's scheduled minutes (a holiday on a day without a shift removes nothing: it is
 * never counted twice and never makes capacity negative); leave removes what is left, whole day or partial.
 */
export function dayCapacity(cal: MemberCalendar, day: string): DayCapacity {
  const schedule = scheduleFor(cal, day);
  if (!schedule) {
    return {
      scheduleId: null,
      scheduled: 0,
      holiday: 0,
      holidayName: null,
      leave: 0,
      available: 0,
    };
  }
  const scheduled = scheduledMinutes(schedule, day);
  const holidayName =
    cal.orgHolidays.get(day) ?? cal.scheduleHolidays.get(schedule.id)?.get(day) ?? null;
  const holiday = holidayName !== null ? scheduled : 0;
  const remaining = scheduled - holiday;
  let leave = 0;
  let partial = 0;
  let whole = false;
  for (const l of cal.leave) {
    if (day < l.start || day > l.end) continue;
    if (l.minutesPerDay === null) whole = true;
    else partial += l.minutesPerDay;
  }
  if (remaining > 0) leave = whole ? remaining : Math.min(partial, remaining);
  return {
    scheduleId: schedule.id,
    scheduled,
    holiday,
    holidayName,
    leave,
    available: remaining - leave,
  };
}

/** a / b rounded half up, for non-negative integers (b > 0). */
export const divRound = (a: number, b: number): number => Math.floor((2 * a + b) / (2 * b));

/** Utilization in basis points, or null when nothing is available (zero capacity is a state, not a number). */
export function utilizationBp(assigned: number, available: number): number | null {
  return available > 0 ? divRound(assigned * 10_000, available) : null;
}

export type LoadState = 'unavailable' | 'within' | 'over';

export function loadState(assigned: number, available: number): LoadState {
  if (available <= 0) return 'unavailable';
  return assigned > available ? 'over' : 'within';
}

export type UnavailableReason = 'no_schedule' | 'no_working_time' | 'holiday_or_leave';

/** `total` minutes shared by `n` people or days: the first `total mod n` get one extra, so the parts sum exactly. */
export function splitEven(total: number, n: number): number[] {
  if (n <= 0) return [];
  const base = Math.floor(total / n);
  const extra = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}

/** A member's share of a task estimate: equal split over all assignees, ordered by id so it is deterministic. */
export function assigneeShare(
  estimate: number,
  assigneeIds: readonly string[],
  me: string,
): number {
  const sorted = [...assigneeIds].sort();
  const i = sorted.indexOf(me);
  return i < 0 ? 0 : (splitEven(estimate, sorted.length)[i] ?? 0);
}

export interface TaskWindow {
  start: string;
  end: string;
}

/** Start/due dates of a task as one window (a missing end is the other one; start after due collapses to due). */
export function taskWindow(start: string | null, due: string | null): TaskWindow | null {
  if (!start && !due) return null;
  const s = start ?? (due as string);
  const e = due ?? s;
  return s > e ? { start: e, end: e } : { start: s, end: e };
}

/**
 * An open task whose due date has passed still has to be done: seen from a period that contains today its effort is
 * carried to the next seven days, not left on days that are gone.
 */
export function carryOverdue(window: TaskWindow, today: string): TaskWindow {
  return window.end < today ? { start: today, end: addDays(today, 6) } : window;
}

/**
 * Where a task's effort lands for one member: spread evenly over the scheduled working days of its window (holidays
 * and leave are not known to the planner, so they still receive a share: that share is reported as unavailable
 * effort). A window without any working day puts everything on its due day.
 */
export function placeEffort(
  cal: MemberCalendar,
  window: TaskWindow,
  minutes: number,
): { day: string; minutes: number }[] {
  const eligible = eachDay(window.start, window.end).filter((d) => {
    const s = scheduleFor(cal, d);
    const shift = s?.byWeekday.get(isoWeekday(d));
    return shift ? nominalMinutes(shift) > 0 : false;
  });
  if (eligible.length === 0) return minutes > 0 ? [{ day: window.end, minutes }] : [];
  return splitEven(minutes, eligible.length).map((m, i) => ({
    day: eligible[i] as string,
    minutes: m,
  }));
}

export interface WeekRange {
  from: string;
  to: string;
}

/** ISO weeks (Monday to Sunday) covering [from, to], the first and last clipped to the period. */
export function weekBuckets(from: string, to: string): WeekRange[] {
  const out: WeekRange[] = [];
  for (let s = weekStart(from); s <= to; s = addDays(s, 7)) {
    const e = addDays(s, 6);
    out.push({ from: s < from ? from : s, to: e > to ? to : e });
  }
  return out;
}

export interface TaskLoad {
  taskId: string;
  projectId: string;
  window: TaskWindow | null;
  /** The member's share in minutes; null when the task has no estimate. */
  minutes: number | null;
}

export interface AllocationInput {
  id: string;
  projectId: string;
  start: string;
  end: string;
  unit: 'minutes_per_week' | 'percent';
  amount: number;
}

export interface WeekResult {
  from: string;
  to: string;
  scheduledMinutes: number;
  holidayMinutes: number;
  leaveMinutes: number;
  availableMinutes: number;
  /** Task effort planned inside the week (includes `unavailableEffortMinutes`). */
  assignedMinutes: number;
  /** The part of assigned effort that lands on days with no available time. */
  unavailableEffortMinutes: number;
  /** Open tasks in the week without an estimate: counted, never valued at zero or guessed. */
  unestimatedTasks: number;
  allocatedMinutes: number;
  actualMinutes: number;
  utilizationBp: number | null;
  allocationBp: number | null;
  state: LoadState;
  unavailableReason: UnavailableReason | null;
  /** Work is planned but there is no time to do it (zero capacity or booked beyond it). */
  conflict: boolean;
  /** Work is scheduled in a week with zero available time. */
  scheduledWorkOnUnavailable: boolean;
  overAllocated: boolean;
  holidays: { day: string; name: string }[];
  contributors: { taskId: string; projectId: string; minutes: number }[];
  allocations: { allocationId: string; projectId: string; minutes: number }[];
}

export interface BuildInput {
  cal: MemberCalendar;
  from: string;
  to: string;
  tasks: readonly TaskLoad[];
  allocations: readonly AllocationInput[];
  /** Recorded time entry minutes by work date. */
  actualByDay: ReadonlyMap<string, number>;
}

const overlaps = (a: WeekRange, w: TaskWindow): boolean => w.start <= a.to && w.end >= a.from;

function reasonFor(
  cal: MemberCalendar,
  scheduled: number,
  from: string,
  to: string,
): UnavailableReason {
  const hasSchedule = eachDay(from, to).some((d) => scheduleFor(cal, d) !== null);
  if (!hasSchedule) return 'no_schedule';
  return scheduled === 0 ? 'no_working_time' : 'holiday_or_leave';
}

function allocationMinutes(
  cal: MemberCalendar,
  bucket: WeekRange,
  a: AllocationInput,
  days: Map<string, DayCapacity>,
): number {
  const from = a.start > bucket.from ? a.start : bucket.from;
  const to = a.end < bucket.to ? a.end : bucket.to;
  if (from > to) return 0;
  const covered = eachDay(from, to);
  if (a.unit === 'percent') {
    const avail = covered.reduce((s, d) => s + (days.get(d)?.available ?? 0), 0);
    return divRound(avail * a.amount, 100);
  }
  const working = (d: string): boolean => {
    const shift = scheduleFor(cal, d)?.byWeekday.get(isoWeekday(d));
    return shift ? nominalMinutes(shift) > 0 : false;
  };
  const num = covered.filter(working).length;
  const den = eachDay(weekStart(bucket.from), addDays(weekStart(bucket.from), 6)).filter(
    working,
  ).length;
  if (den > 0) return divRound(a.amount * num, den);
  return divRound(a.amount * covered.length, 7);
}

/** The weekly breakdown of one member over [from, to]. */
export function buildWeeks(input: BuildInput): WeekResult[] {
  const { cal, from, to } = input;
  const days = new Map<string, DayCapacity>();
  for (const d of eachDay(from, to)) days.set(d, dayCapacity(cal, d));
  const buckets = weekBuckets(from, to);
  const results: WeekResult[] = buckets.map((b) => ({
    from: b.from,
    to: b.to,
    scheduledMinutes: 0,
    holidayMinutes: 0,
    leaveMinutes: 0,
    availableMinutes: 0,
    assignedMinutes: 0,
    unavailableEffortMinutes: 0,
    unestimatedTasks: 0,
    allocatedMinutes: 0,
    actualMinutes: 0,
    utilizationBp: null,
    allocationBp: null,
    state: 'unavailable',
    unavailableReason: null,
    conflict: false,
    scheduledWorkOnUnavailable: false,
    overAllocated: false,
    holidays: [],
    contributors: [],
    allocations: [],
  }));
  const indexOf = (day: string): number => buckets.findIndex((b) => day >= b.from && day <= b.to);

  for (const [day, c] of days) {
    const w = results[indexOf(day)] as WeekResult;
    w.scheduledMinutes += c.scheduled;
    w.holidayMinutes += c.holiday;
    w.leaveMinutes += c.leave;
    w.availableMinutes += c.available;
    if (c.holidayName !== null) w.holidays.push({ day, name: c.holidayName });
    w.actualMinutes += input.actualByDay.get(day) ?? 0;
  }

  for (const t of input.tasks) {
    if (!t.window) continue;
    if (t.minutes === null) {
      results.forEach((w, i) => {
        if (overlaps(buckets[i] as WeekRange, t.window as TaskWindow)) w.unestimatedTasks += 1;
      });
      continue;
    }
    const per = new Map<number, number>();
    for (const p of placeEffort(cal, t.window, t.minutes)) {
      if (p.day < from || p.day > to) continue;
      const i = indexOf(p.day);
      const w = results[i] as WeekResult;
      w.assignedMinutes += p.minutes;
      if ((days.get(p.day)?.available ?? 0) === 0) w.unavailableEffortMinutes += p.minutes;
      per.set(i, (per.get(i) ?? 0) + p.minutes);
    }
    for (const [i, minutes] of per) {
      if (minutes > 0) {
        (results[i] as WeekResult).contributors.push({
          taskId: t.taskId,
          projectId: t.projectId,
          minutes,
        });
      }
    }
  }

  for (const a of input.allocations) {
    results.forEach((w, i) => {
      const minutes = allocationMinutes(cal, buckets[i] as WeekRange, a, days);
      if (minutes > 0) {
        w.allocatedMinutes += minutes;
        w.allocations.push({ allocationId: a.id, projectId: a.projectId, minutes });
      }
    });
  }

  for (const w of results) {
    w.contributors.sort((x, y) => y.minutes - x.minutes || x.taskId.localeCompare(y.taskId));
    w.allocations.sort(
      (x, y) => y.minutes - x.minutes || x.allocationId.localeCompare(y.allocationId),
    );
    w.utilizationBp = utilizationBp(w.assignedMinutes, w.availableMinutes);
    w.allocationBp = utilizationBp(w.allocatedMinutes, w.availableMinutes);
    w.state = loadState(w.assignedMinutes, w.availableMinutes);
    w.unavailableReason =
      w.state === 'unavailable' ? reasonFor(cal, w.scheduledMinutes, w.from, w.to) : null;
    w.scheduledWorkOnUnavailable = w.availableMinutes === 0 && w.assignedMinutes > 0;
    w.conflict = w.assignedMinutes > w.availableMinutes;
    w.overAllocated = w.allocatedMinutes > w.availableMinutes;
  }
  return results;
}
