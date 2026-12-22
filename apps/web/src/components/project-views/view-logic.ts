import { TASK_PRIORITIES, TASK_STATUSES } from '@plan/validation';
import type { TaskStatus, TaskSummary } from '../../lib/api/tasks';
import type { ViewFilters, ViewKind } from '../../lib/api/saved-views';
import { inStage, parseStage } from '../work/work-logic';

/** The keys that live in the URL and in a saved view (the same names as the reference). */
export const FILTER_KEYS = [
  'assignee',
  'status',
  'priority',
  'label',
  'from',
  'to',
  'q',
  'overdue',
] as const satisfies readonly (keyof ViewFilters)[];

export const VIEW_KINDS: readonly ViewKind[] = ['board', 'list', 'calendar'];
export const GROUPS = ['status', 'assignee', 'priority', 'none'] as const;
export type Group = (typeof GROUPS)[number];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isDate = (v: string | null | undefined): v is string =>
  !!v && DATE.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

type Params = { get(name: string): string | null };

/** Reads the filters out of a query string. Unknown or malformed values are dropped, never trusted. */
export function parseFilters(params: Params): ViewFilters {
  const out: ViewFilters = {};
  const assignee = params.get('assignee');
  if (assignee && (assignee === 'me' || assignee === 'none' || UUID.test(assignee))) {
    out.assignee = assignee.toLowerCase();
  }
  const status = params.get('status');
  if (status && (TASK_STATUSES as readonly string[]).includes(status)) {
    out.status = status as TaskStatus;
  }
  const priority = params.get('priority');
  if (priority && (TASK_PRIORITIES as readonly string[]).includes(priority)) {
    out.priority = priority as ViewFilters['priority'];
  }
  const label = params.get('label')?.trim();
  if (label) out.label = label.slice(0, 40);
  const from = params.get('from');
  if (isDate(from)) out.from = from;
  const to = params.get('to');
  if (isDate(to)) out.to = to;
  const q = params.get('q')?.trim();
  if (q) out.q = q.slice(0, 120);
  if (params.get('overdue') === '1') out.overdue = '1';
  const stage = parseStage(params.get('stage'));
  if (stage) out.stage = stage;
  return out;
}

export function parseGroup(params: Params): Group {
  const g = params.get('group');
  return (GROUPS as readonly string[]).includes(g ?? '') ? (g as Group) : 'status';
}

export const activeCount = (f: ViewFilters): number => FILTER_KEYS.filter((k) => f[k]).length;

/** `a=1&b=2` (no leading `?`) for the filters plus any extra keys; empty values are left out. */
export function toQuery(
  filters: ViewFilters,
  extra: Record<string, string | undefined> = {},
): string {
  const p = new URLSearchParams();
  if (filters.stage) p.set('stage', filters.stage);
  for (const k of FILTER_KEYS) if (filters[k]) p.set(k, String(filters[k]));
  for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
  return p.toString();
}

export const sameFilters = (a: ViewFilters, b: ViewFilters): boolean =>
  FILTER_KEYS.every((k) => (a[k] ?? '') === (b[k] ?? ''));

export interface FilterContext {
  /** The signed-in member's membership id in this project (null: not a member). */
  me: string | null;
  /** Today as `YYYY-MM-DD` (the server's day, so the first render never differs from the hydrated one). */
  today: string;
}

const isOpen = (t: TaskSummary): boolean => t.status !== 'completed' && t.status !== 'cancelled';
export const isOverdue = (t: TaskSummary, today: string): boolean =>
  isOpen(t) && t.dueDate !== null && t.dueDate < today;

export function applyFilters(
  tasks: readonly TaskSummary[],
  f: ViewFilters,
  ctx: FilterContext,
): TaskSummary[] {
  const q = f.q?.toLowerCase();
  return tasks.filter((t) => {
    if (!inStage(t, f.stage)) return false;
    if (f.assignee === 'none') {
      if (t.assignees.length > 0) return false;
    } else if (f.assignee) {
      const id = f.assignee === 'me' ? ctx.me : f.assignee;
      if (!id || !t.assignees.some((a) => a.membershipId === id)) return false;
    }
    if (f.status && t.status !== f.status) return false;
    if (f.priority && t.priority !== f.priority) return false;
    if (f.label && !t.tags.includes(f.label)) return false;
    if (f.from && (!t.dueDate || t.dueDate < f.from)) return false;
    if (f.to && (!t.dueDate || t.dueDate > f.to)) return false;
    if (f.overdue && !isOverdue(t, ctx.today)) return false;
    if (q && !`${t.code} ${t.title}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

export const allLabels = (tasks: readonly TaskSummary[]): string[] =>
  [...new Set(tasks.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b));

export interface TaskGroup {
  key: string;
  /** `status` and `priority` groups carry the raw value (the view translates it); assignee groups a name. */
  value: string;
  tasks: TaskSummary[];
}

const PRIORITY_ORDER = ['urgent', 'high', 'normal', 'low'];

export function groupTasks(tasks: readonly TaskSummary[], by: Group): TaskGroup[] {
  if (by === 'none') return tasks.length ? [{ key: 'all', value: '', tasks: [...tasks] }] : [];
  const map = new Map<string, TaskGroup>();
  const push = (key: string, value: string, t: TaskSummary) => {
    const g = map.get(key) ?? { key, value, tasks: [] };
    g.tasks.push(t);
    map.set(key, g);
  };
  for (const t of tasks) {
    if (by === 'status') push(t.status, t.status, t);
    else if (by === 'priority') push(t.priority, t.priority, t);
    else if (t.assignees.length === 0) push('none', '', t);
    else for (const a of t.assignees) push(a.membershipId, a.displayName, t);
  }
  const rank = (g: TaskGroup): number =>
    by === 'status'
      ? (TASK_STATUSES as readonly string[]).indexOf(g.key)
      : by === 'priority'
        ? PRIORITY_ORDER.indexOf(g.key)
        : g.key === 'none'
          ? 1e6
          : 0;
  return [...map.values()].sort((a, b) => rank(a) - rank(b) || a.value.localeCompare(b.value));
}

// ---------------------------------------------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------------------------------------------

export interface Month {
  year: number;
  /** 1-12. */
  month: number;
}

export const monthKey = (m: Month): string => `${m.year}-${String(m.month).padStart(2, '0')}`;

export function parseMonth(value: string | null | undefined, fallback: Month): Month {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value ?? '');
  return m ? { year: Number(m[1]), month: Number(m[2]) } : fallback;
}

export const monthOfDay = (day: string): Month => ({
  year: Number(day.slice(0, 4)),
  month: Number(day.slice(5, 7)),
});

export function shiftMonth(m: Month, by: number): Month {
  const idx = m.year * 12 + (m.month - 1) + by;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

export interface CalendarDay {
  date: string;
  inMonth: boolean;
}

/** Whole weeks covering the month; `weekStart` is 0 (Sunday) to 6 (Saturday). All arithmetic is UTC. */
export function monthGrid(m: Month, weekStart: number): CalendarDay[][] {
  const first = Date.UTC(m.year, m.month - 1, 1);
  const lead = (new Date(first).getUTCDay() - weekStart + 7) % 7;
  const days = new Date(Date.UTC(m.year, m.month, 0)).getUTCDate();
  const weeks = Math.ceil((lead + days) / 7);
  const out: CalendarDay[][] = [];
  for (let w = 0; w < weeks; w++) {
    const row: CalendarDay[] = [];
    for (let d = 0; d < 7; d++) {
      const t = new Date(first + (w * 7 + d - lead) * 86_400_000);
      row.push({ date: t.toISOString().slice(0, 10), inMonth: t.getUTCMonth() === m.month - 1 });
    }
    out.push(row);
  }
  return out;
}

/** Tasks by due day; the second list holds those with no due date. */
export function scheduleTasks(tasks: readonly TaskSummary[]): {
  byDay: Map<string, TaskSummary[]>;
  unscheduled: TaskSummary[];
} {
  const byDay = new Map<string, TaskSummary[]>();
  const unscheduled: TaskSummary[] = [];
  for (const t of tasks) {
    if (!t.dueDate) {
      unscheduled.push(t);
      continue;
    }
    const list = byDay.get(t.dueDate) ?? [];
    list.push(t);
    byDay.set(t.dueDate, list);
  }
  return { byDay, unscheduled };
}
