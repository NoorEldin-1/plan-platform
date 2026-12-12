import type { Prisma, Tx } from '@plan/database';

export interface LockedTimesheet {
  id: string;
  membershipId: string;
  status: string;
  revision: number;
  version: number;
  periodStart: Date;
  periodEnd: Date;
}

/** Row lock on a timesheet. Lock order everywhere: approval request -> timesheet (the member advisory lock comes first). */
export async function lockTimesheet(
  tx: Tx,
  organizationId: string,
  id: string,
): Promise<LockedTimesheet | null> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      membership_id: string;
      status: string;
      revision: number;
      version: number;
      period_start: Date;
      period_end: Date;
    }[]
  >`SELECT id, membership_id, status, revision, version, period_start, period_end FROM timesheets
    WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
  const r = rows[0];
  return r
    ? {
        id: r.id,
        membershipId: r.membership_id,
        status: r.status,
        revision: r.revision,
        version: r.version,
        periodStart: r.period_start,
        periodEnd: r.period_end,
      }
    : null;
}

/** What a submission freezes, and what a correction or decision later refers back to. */
export interface FrozenEntry {
  id: string;
  projectId: string;
  taskId: string | null;
  workDate: string;
  durationMinutes: number;
  revision: number;
  note: string | null;
}

export async function frozenEntries(
  tx: Tx,
  organizationId: string,
  timesheetId: string,
): Promise<FrozenEntry[]> {
  const rows = await tx.timeEntry.findMany({
    where: { organizationId, timesheetId, status: 'recorded' },
    orderBy: [{ workDate: 'asc' }, { startedAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    taskId: r.taskId,
    workDate: r.workDate.toISOString().slice(0, 10),
    durationMinutes: r.durationMinutes ?? 0,
    revision: r.revision,
    note: r.note,
  }));
}

export function snapshotJson(entries: FrozenEntry[], totalMinutes: number): Prisma.InputJsonObject {
  return {
    totalMinutes,
    entries: entries.map((e) => ({ ...e })),
  };
}

/** Gives the entries back to the member: the week is editable again. */
export async function unlinkEntries(
  tx: Tx,
  organizationId: string,
  timesheetId: string,
): Promise<number> {
  const res = await tx.timeEntry.updateMany({
    where: { organizationId, timesheetId },
    data: { timesheetId: null },
  });
  return res.count;
}
