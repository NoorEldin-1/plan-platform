import type { ChannelState, PlanStatus } from './vocab.js';

export function statusAfterChannels(
  current: PlanStatus,
  states: readonly ChannelState[],
): PlanStatus {
  if (states.length === 0)
    return current === 'published' || current === 'failed' ? 'scheduled' : current;
  if (states.some((s) => s === 'failed')) return 'failed';
  if (states.every((s) => s === 'published')) return 'published';
  return current === 'published' || current === 'failed' ? 'scheduled' : current;
}

export function channelsAfterStatus(
  status: PlanStatus,
  states: readonly ChannelState[],
): ChannelState[] {
  if (status === 'published') return states.map(() => 'published');
  if (status === 'failed') return states.map((s) => (s === 'published' ? 'published' : 'failed'));
  return states.map(() => 'pending');
}

/** Now as `YYYY-MM-DD` and `HH:MM` in a time zone. */
export function localNow(now: Date, timeZone: string): { date: string; time: string } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export function isLate(
  post: { plannedDate: string; plannedTime: string | null; status: PlanStatus },
  now: Date,
  timeZone: string,
): boolean {
  if (post.status === 'published' || post.status === 'failed') return false;
  const n = localNow(now, timeZone);
  if (post.plannedDate !== n.date) return post.plannedDate < n.date;
  return post.plannedTime !== null && post.plannedTime < n.time;
}
