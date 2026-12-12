import type { BadgeTone } from '@plan/ui';
import type { TaskPriority, TaskStatus } from '../../lib/api/tasks';

export const STATUS_TONE: Record<TaskStatus, BadgeTone> = {
  backlog: 'gray',
  todo: 'blue',
  in_progress: 'blue',
  submitted: 'violet',
  in_review: 'violet',
  pending_approval: 'amber',
  changes_requested: 'amber',
  completed: 'green',
  blocked: 'red',
  cancelled: 'dark',
};

export const PRIORITY_TONE: Record<TaskPriority, BadgeTone> = {
  low: 'gray',
  normal: 'blue',
  high: 'amber',
  urgent: 'red',
};

export const PRIORITIES: readonly TaskPriority[] = ['low', 'normal', 'high', 'urgent'];

/** 90 -> "1h 30m", 45 -> "45m", 120 -> "2h" (units are the same in both languages: numerals follow the locale elsewhere). */
export function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}
