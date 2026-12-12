import type { Timeline, TimelineMilestone, TimelineTask } from '../../lib/api/dependencies';

/** Pixels per day for each zoom level (reference `ZOOM`). */
export const ZOOM_PX = { day: 24, week: 12, month: 5 } as const;
export type Zoom = keyof typeof ZOOM_PX;
export const ROW_HEIGHT = 40;
export const HEAD_HEIGHT = 48;
const BAR_MIN = 6;
const PAD_BEFORE = 4;
const PAD_AFTER = 8;
const DAY_MS = 86_400_000;

/** Whole days since the epoch for a `YYYY-MM-DD` date (UTC, so no DST surprises). */
export const dayNumber = (iso: string): number =>
  Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
export const fromDayNumber = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number): string => fromDayNumber(dayNumber(iso) + n);

export type TimelineRow =
  | { kind: 'milestone'; id: string; milestone: TimelineMilestone }
  | { kind: 'task'; id: string; task: TimelineTask };

export interface BarGeometry {
  id: string;
  rowIndex: number;
  /** Left edge of the bar in chart pixels (mirrored in RTL: still the smaller x). */
  x: number;
  width: number;
  cy: number;
  /** Where arrows leave (end of the bar) and enter (start of the bar), in chart pixels. */
  startX: number;
  endX: number;
  late: boolean;
  violation: boolean;
}

export interface MilestoneMark {
  id: string;
  rowIndex: number;
  x: number;
  cy: number;
}

export interface ArrowGeometry {
  id: string;
  path: string;
  violation: boolean;
  predecessorId: string;
  successorId: string;
}

export interface TimelineLayout {
  rtl: boolean;
  min: string;
  max: string;
  days: number;
  dayWidth: number;
  width: number;
  height: number;
  rows: TimelineRow[];
  bars: BarGeometry[];
  milestones: MilestoneMark[];
  arrows: ArrowGeometry[];
  todayX: number;
  /** Dates (and x positions) of month starts, Sundays and every day, for the header. */
  months: { date: string; x: number }[];
  weeks: { date: string; x: number }[];
  dayTicks: { date: string; x: number }[];
  /** Tasks that are not on the chart because a date is missing. */
  unscheduled: TimelineTask[];
}

/**
 * Chart geometry for a project timeline. Pure: the same input always gives the same layout, which is what makes the
 * RTL mirroring and the arrow routing unit-testable. Time runs left-to-right (right-to-left when `rtl`); a bar
 * spans its start day through the END of its due day.
 */
export function buildLayout(input: {
  timeline: Pick<Timeline, 'tasks' | 'milestones' | 'dependencies'>;
  today: string;
  zoom: Zoom;
  rtl: boolean;
}): TimelineLayout {
  const { timeline, today, zoom, rtl } = input;
  const scheduled = timeline.tasks.filter((t) => t.scheduled && t.startDate && t.dueDate);
  const unscheduled = timeline.tasks.filter((t) => !t.scheduled);
  const dates = [
    today,
    ...scheduled.flatMap((t) => [t.startDate as string, t.dueDate as string]),
    ...timeline.milestones.map((m) => m.dueDate),
  ].sort();
  const min = addDays(dates[0] as string, -PAD_BEFORE);
  const max = addDays(dates[dates.length - 1] as string, PAD_AFTER);
  const days = dayNumber(max) - dayNumber(min);
  const dayWidth = ZOOM_PX[zoom];
  const width = days * dayWidth;
  const rows: TimelineRow[] = [
    ...timeline.milestones.map((m) => ({ kind: 'milestone' as const, id: m.id, milestone: m })),
    ...scheduled.map((t) => ({ kind: 'task' as const, id: t.id, task: t })),
  ];
  const height = HEAD_HEIGHT + rows.length * ROW_HEIGHT;
  const X = (iso: string): number => {
    const r = (dayNumber(iso) - dayNumber(min)) * dayWidth;
    return rtl ? width - r : r;
  };
  const rowIndex = new Map(rows.map((r, i) => [r.id, i]));
  const cy = (i: number): number => HEAD_HEIGHT + i * ROW_HEIGHT + ROW_HEIGHT / 2;

  const violating = new Set(
    timeline.dependencies.filter((d) => d.violation).map((d) => d.successorId),
  );
  const bars: BarGeometry[] = [];
  const byTask = new Map<string, BarGeometry>();
  for (const r of rows) {
    if (r.kind !== 'task') continue;
    const t = r.task;
    const start = X(t.startDate as string);
    const end = X(addDays(t.dueDate as string, 1));
    const i = rowIndex.get(t.id) as number;
    const bar: BarGeometry = {
      id: t.id,
      rowIndex: i,
      x: Math.min(start, end),
      width: Math.max(Math.abs(end - start), BAR_MIN),
      cy: cy(i),
      startX: start,
      endX: end,
      late:
        t.dueDate !== null &&
        t.dueDate < today &&
        t.status !== 'completed' &&
        t.status !== 'cancelled',
      violation: violating.has(t.id),
    };
    bars.push(bar);
    byTask.set(t.id, bar);
  }

  const marks: MilestoneMark[] = rows.flatMap((r) =>
    r.kind === 'milestone'
      ? [
          {
            id: r.id,
            rowIndex: rowIndex.get(r.id) as number,
            // the diamond sits in the middle of its due day
            x: X(r.milestone.dueDate) + (rtl ? -dayWidth / 2 : dayWidth / 2),
            cy: cy(rowIndex.get(r.id) as number),
          },
        ]
      : [],
  );

  const dir = rtl ? -1 : 1;
  const arrows: ArrowGeometry[] = timeline.dependencies.flatMap((d) => {
    const from = byTask.get(d.predecessorId);
    const to = byTask.get(d.successorId);
    if (!from || !to) return []; // an end is unscheduled: nothing to draw (the list still shows the link)
    const x1 = from.endX;
    const x2 = to.startX;
    const xm = x1 + dir * 10;
    return [
      {
        id: d.id,
        path: `M${x1},${from.cy} H${xm} V${to.cy} H${x2}`,
        violation: d.violation !== null,
        predecessorId: d.predecessorId,
        successorId: d.successorId,
      },
    ];
  });

  const months: { date: string; x: number }[] = [];
  const weeks: { date: string; x: number }[] = [];
  const dayTicks: { date: string; x: number }[] = [];
  for (let i = 0; i <= days; i++) {
    const date = addDays(min, i);
    const x = X(date);
    const first = date.endsWith('-01');
    if (first || i === 0) months.push({ date, x });
    if (new Date(`${date}T00:00:00Z`).getUTCDay() === 0) weeks.push({ date, x });
    dayTicks.push({ date, x });
  }

  return {
    rtl,
    min,
    max,
    days,
    dayWidth,
    width,
    height,
    rows,
    bars,
    milestones: marks,
    arrows,
    todayX: X(today) + (rtl ? -dayWidth / 2 : dayWidth / 2),
    months,
    weeks,
    dayTicks,
    unscheduled,
  };
}
