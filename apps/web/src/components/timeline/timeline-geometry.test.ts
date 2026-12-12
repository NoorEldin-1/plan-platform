import { describe, expect, it } from 'vitest';
import type { TimelineDependency, TimelineTask } from '../../lib/api/dependencies';
import { addDays, buildLayout, dayNumber, HEAD_HEIGHT, ROW_HEIGHT } from './timeline-geometry';

const task = (
  id: string,
  startDate: string | null,
  dueDate: string | null,
  over = {},
): TimelineTask => ({
  id,
  code: id.toUpperCase(),
  title: id,
  status: 'todo',
  startDate,
  dueDate,
  parentId: null,
  phaseId: null,
  scheduled: startDate !== null && dueDate !== null,
  scheduleViolation: false,
  ...over,
});
const dep = (id: string, p: string, s: string, bad = false): TimelineDependency => ({
  id,
  projectId: 'p',
  predecessorId: p,
  successorId: s,
  type: 'finish_to_start',
  violation: bad ? { overlapDays: 1, predecessorDueDate: '', successorStartDate: '' } : null,
  createdAt: '',
});

const tasks = [
  task('a', '2026-12-14', '2026-12-20'),
  task('b', '2026-12-18', '2026-12-30'),
  task('u', null, null),
];
const base = {
  timeline: { tasks, milestones: [], dependencies: [dep('d1', 'a', 'b', true)] },
  today: '2026-12-15',
  zoom: 'day' as const,
};

describe('date helpers', () => {
  it('count whole days and cross month boundaries', () => {
    expect(dayNumber('2026-12-31') - dayNumber('2026-12-01')).toBe(30);
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });
});

describe('buildLayout (LTR)', () => {
  const l = buildLayout({ ...base, rtl: false });
  it('pads the range and sizes the chart per zoom', () => {
    expect(l.min).toBe('2026-12-10');
    expect(l.max).toBe('2027-01-07');
    expect(l.width).toBe(l.days * 24);
    expect(buildLayout({ ...base, rtl: false, zoom: 'month' }).width).toBe(l.days * 5);
    expect(l.height).toBe(HEAD_HEIGHT + 2 * ROW_HEIGHT);
  });
  it('puts scheduled tasks on rows and unscheduled ones aside', () => {
    expect(l.rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(l.unscheduled.map((t) => t.id)).toEqual(['u']);
  });
  it('spans a bar from the start of its first day to the end of its due day', () => {
    const a = l.bars.find((b) => b.id === 'a')!;
    expect(a.x).toBe(4 * 24);
    expect(a.width).toBe(7 * 24);
    expect(a.cy).toBe(HEAD_HEIGHT + ROW_HEIGHT / 2);
  });
  it('routes an arrow from the end of the predecessor to the start of the successor and flags it', () => {
    const [arrow] = l.arrows;
    const a = l.bars.find((b) => b.id === 'a')!;
    const b = l.bars.find((x) => x.id === 'b')!;
    expect(arrow?.violation).toBe(true);
    expect(arrow?.path).toBe(`M${a.endX},${a.cy} H${a.endX + 10} V${b.cy} H${b.startX}`);
    expect(l.bars.find((x) => x.id === 'b')?.violation).toBe(true);
    expect(a.violation).toBe(false);
  });
  it('marks overdue open tasks only', () => {
    const l2 = buildLayout({
      ...base,
      rtl: false,
      today: '2027-01-15',
      timeline: {
        ...base.timeline,
        tasks: [
          task('a', '2026-12-14', '2026-12-20'),
          task('c', '2026-12-14', '2026-12-20', { status: 'completed' }),
        ],
      },
    });
    expect(l2.bars.map((b) => b.late)).toEqual([true, false]);
  });
  it('skips arrows whose ends are not on the chart', () => {
    const l3 = buildLayout({
      ...base,
      rtl: false,
      timeline: { ...base.timeline, dependencies: [dep('d2', 'a', 'u')] },
    });
    expect(l3.arrows).toEqual([]);
  });
  it('lists milestones as rows before tasks and centres their diamond on the due day', () => {
    const l4 = buildLayout({
      ...base,
      rtl: false,
      timeline: {
        ...base.timeline,
        milestones: [
          { id: 'm', name: 'Beta', nameAr: null, dueDate: '2026-12-25', status: 'open' },
        ],
      },
    });
    expect(l4.rows.map((r) => r.id)).toEqual(['m', 'a', 'b']);
    expect(l4.milestones[0]?.x).toBe((dayNumber('2026-12-25') - dayNumber(l4.min)) * 24 + 12);
  });
  it('is an empty chart (today only) with no tasks', () => {
    const e = buildLayout({
      timeline: { tasks: [], milestones: [], dependencies: [] },
      today: '2026-12-15',
      zoom: 'week',
      rtl: false,
    });
    expect(e.rows).toEqual([]);
    expect(e.height).toBe(HEAD_HEIGHT);
    expect(e.days).toBe(12);
  });
});

describe('buildLayout (RTL)', () => {
  const ltr = buildLayout({ ...base, rtl: false });
  const rtl = buildLayout({ ...base, rtl: true });
  it('mirrors every bar inside the same width', () => {
    expect(rtl.width).toBe(ltr.width);
    for (const b of ltr.bars) {
      const m = rtl.bars.find((x) => x.id === b.id)!;
      expect(m.width).toBe(b.width);
      expect(m.x).toBe(ltr.width - b.x - b.width);
    }
  });
  it('time runs right to left: a later task sits further left', () => {
    const a = rtl.bars.find((b) => b.id === 'a')!;
    const b = rtl.bars.find((x) => x.id === 'b')!;
    expect(b.x + b.width).toBeLessThan(a.x + a.width);
  });
  it('mirrors arrows too: they leave to the left of the predecessor end', () => {
    const a = rtl.bars.find((x) => x.id === 'a')!;
    const path = rtl.arrows[0]!.path;
    expect(path.startsWith(`M${a.endX},${a.cy} H${a.endX - 10}`)).toBe(true);
    expect(rtl.todayX).toBe(ltr.width - (dayNumber('2026-12-15') - dayNumber(ltr.min)) * 24 - 12);
  });
});
