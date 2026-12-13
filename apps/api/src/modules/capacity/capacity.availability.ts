import type { Tx } from '@plan/database';
import { dayCapacity, scheduleModel, type MemberCalendar } from './capacity.math.js';
import { eachDay } from './capacity.time.js';

const day = (d: Date): string => d.toISOString().slice(0, 10);
const date = (s: string): Date => new Date(`${s}T00:00:00Z`);

type ShiftJson = {
  weekday: number;
  startMinute: number;
  endMinute: number;
  breakMinutes: number;
}[];

/**
 * Everything needed to compute availability of `membershipIds` over [from, to]: schedules, dated assignments, holidays
 * and APPROVED leave (pending, rejected and cancelled leave never reduce availability). Runs in the caller's tenant
 * transaction, so row-level security applies.
 */
export async function loadCalendars(
  tx: Tx,
  organizationId: string,
  membershipIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, MemberCalendar>> {
  const ids = [...membershipIds];
  const [schedules, assignments, holidays, leave] = await Promise.all([
    tx.workSchedule.findMany({ where: { organizationId } }),
    tx.scheduleAssignment.findMany({
      where: { organizationId, membershipId: { in: ids } },
      orderBy: { effectiveFrom: 'asc' },
    }),
    tx.holiday.findMany({
      where: { organizationId, holidayDate: { gte: date(from), lte: date(to) } },
    }),
    tx.leaveEntry.findMany({
      where: {
        organizationId,
        membershipId: { in: ids },
        status: 'approved',
        startDate: { lte: date(to) },
        endDate: { gte: date(from) },
      },
    }),
  ]);
  const models = new Map(
    schedules.map((s) => [s.id, scheduleModel(s.id, s.timeZone, s.days as ShiftJson)]),
  );
  const orgHolidays = new Map<string, string>();
  const scheduleHolidays = new Map<string, Map<string, string>>();
  for (const h of holidays) {
    if (h.scheduleId === null) orgHolidays.set(day(h.holidayDate), h.name);
    else {
      const m = scheduleHolidays.get(h.scheduleId) ?? new Map<string, string>();
      m.set(day(h.holidayDate), h.name);
      scheduleHolidays.set(h.scheduleId, m);
    }
  }
  const defaultScheduleId = schedules.find((s) => s.isDefault)?.id ?? null;
  return new Map(
    ids.map((id) => [
      id,
      {
        schedules: models,
        assignments: assignments
          .filter((a) => a.membershipId === id)
          .map((a) => ({ from: day(a.effectiveFrom), scheduleId: a.scheduleId })),
        defaultScheduleId,
        orgHolidays,
        scheduleHolidays,
        leave: leave
          .filter((l) => l.membershipId === id)
          .map((l) => ({
            start: day(l.startDate),
            end: day(l.endDate),
            minutesPerDay: l.minutesPerDay,
          })),
      },
    ]),
  );
}

/** Available minutes of one member over [from, to] (scheduled - holidays - approved leave, per day). */
export function availableMinutesOf(cal: MemberCalendar, from: string, to: string): number {
  return eachDay(from, to).reduce((sum, d) => sum + dayCapacity(cal, d).available, 0);
}

/** Total available minutes of a group of people over [from, to]; used by the executive dashboard. */
export async function availableMinutes(
  tx: Tx,
  organizationId: string,
  membershipIds: readonly string[],
  from: string,
  to: string,
): Promise<number> {
  if (membershipIds.length === 0) return 0;
  const cals = await loadCalendars(tx, organizationId, membershipIds, from, to);
  let total = 0;
  for (const cal of cals.values()) total += availableMinutesOf(cal, from, to);
  return total;
}
