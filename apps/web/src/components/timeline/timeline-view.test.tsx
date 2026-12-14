// @vitest-environment jsdom
import { pickValue } from '../../test/controls';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { Timeline, TimelineTask } from '../../lib/api/dependencies';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('../../app/(shell)/projects/[id]/timeline/actions', () => ({
  addDependencyAction: vi.fn(async () => ({ ok: true, data: {} })),
  removeDependencyAction: vi.fn(async () => ({ ok: true, data: null })),
}));

import {
  addDependencyAction,
  removeDependencyAction,
} from '../../app/(shell)/projects/[id]/timeline/actions';
import { TimelineView } from './timeline-view';

const task = (
  id: string,
  startDate: string | null,
  dueDate: string | null,
  over: Partial<TimelineTask> = {},
): TimelineTask => ({
  id,
  code: `WEB-${id.toUpperCase()}`,
  title: `Task ${id}`,
  status: 'todo',
  startDate,
  dueDate,
  parentId: null,
  phaseId: null,
  scheduled: startDate !== null && dueDate !== null,
  scheduleViolation: false,
  ...over,
});

const timeline = (over: Partial<Timeline> = {}): Timeline => ({
  projectId: 'p1',
  range: { start: '2026-12-14', end: '2026-12-30' },
  tasks: [
    task('a', '2026-12-14', '2026-12-20'),
    task('b', '2026-12-18', '2026-12-30', { scheduleViolation: true }),
    task('u', null, null),
  ],
  unscheduled: ['u'],
  milestones: [{ id: 'm1', name: 'Beta', nameAr: 'بيتا', dueDate: '2026-12-28', status: 'open' }],
  dependencies: [
    {
      id: 'd1',
      projectId: 'p1',
      predecessorId: 'a',
      successorId: 'b',
      type: 'finish_to_start',
      violation: {
        overlapDays: 2,
        predecessorDueDate: '2026-12-20',
        successorStartDate: '2026-12-18',
      },
      createdAt: '',
    },
  ],
  violations: [
    {
      dependencyId: 'd1',
      predecessorId: 'a',
      successorId: 'b',
      overlapDays: 2,
      predecessorDueDate: '2026-12-20',
      successorStartDate: '2026-12-18',
    },
  ],
  truncated: false,
  readOnly: false,
  canManage: true,
  ...over,
});

const submitButton = () =>
  screen.getByTestId('dependency-form').querySelector('button[type=submit]') as HTMLElement;
const project = { id: 'p1', code: 'WEB', title: 'Website', titleAr: 'الموقع' };
const view = (tl: Timeline, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
      <ToastProvider>
        <TimelineView project={project} timeline={tl} today="2026-12-15" />
      </ToastProvider>
    </NextIntlClientProvider>,
  );

describe('TimelineView', () => {
  it('draws bars as keyboard-reachable links, an arrow per dependency and a diamond per milestone', () => {
    view(timeline());
    const bar = screen.getByTestId('bar-WEB-A');
    expect(bar.tagName.toLowerCase()).toBe('a');
    expect(bar).toHaveAttribute('href', '/tasks/a');
    expect(bar.getAttribute('aria-label')).toContain('WEB-A Task a');
    expect(screen.getByTestId('arrow-d1')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Beta/ })).toBeInTheDocument();
    expect(screen.getByTestId('gantt')).toHaveAttribute('tabindex', '0');
  });

  it('highlights a schedule violation on the arrow, the bar, the conflict list and the schedule list', () => {
    view(timeline());
    expect(screen.getByTestId('arrow-d1')).toHaveAttribute('data-violation', 'true');
    expect(screen.getByTestId('flag-WEB-B')).toBeInTheDocument();
    expect(screen.queryByTestId('flag-WEB-A')).toBeNull();
    const conflict = within(screen.getByTestId('conflicts')).getByTestId('conflict');
    expect(conflict).toHaveTextContent('WEB-A is due');
    expect(conflict).toHaveTextContent('2 days early');
    expect(
      within(screen.getByTestId('row-WEB-B')).getByTestId('violation-WEB-B'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('bar-WEB-B').getAttribute('aria-label')).toContain(
      'Schedule violation',
    );
  });

  it('shows no flag and a calm message when every link respects the schedule', () => {
    view(
      timeline({
        violations: [],
        tasks: [task('a', '2026-12-14', '2026-12-20'), task('b', '2026-12-21', '2026-12-30')],
        dependencies: [
          {
            id: 'd1',
            projectId: 'p1',
            predecessorId: 'a',
            successorId: 'b',
            type: 'finish_to_start',
            violation: null,
            createdAt: '',
          },
        ],
      }),
    );
    expect(screen.getByTestId('arrow-d1')).toHaveAttribute('data-violation', 'false');
    expect(screen.queryByTestId('flag-WEB-B')).toBeNull();
    expect(screen.getByText('All dependencies respect the schedule.')).toBeInTheDocument();
  });

  it('lists unscheduled tasks apart from the chart and in the schedule list', () => {
    view(timeline());
    expect(within(screen.getByTestId('unscheduled')).getByText('WEB-U')).toBeInTheDocument();
    expect(screen.queryByTestId('bar-WEB-U')).toBeNull();
    expect(within(screen.getByTestId('row-WEB-U')).getByText('Unscheduled')).toBeInTheDocument();
  });

  it('offers the whole schedule as an ordered list with the dependencies of each task', () => {
    view(timeline());
    expect(screen.getByTestId('schedule-list').querySelector('ol')).not.toBeNull();
    const row = screen.getByTestId('row-WEB-B');
    expect(within(row).getByRole('list', { name: 'Dependencies of WEB-B' })).toBeInTheDocument();
    expect(row).toHaveTextContent('Waits for WEB-A');
    expect(row).toHaveTextContent('starts 2 days early');
  });

  it('shows an empty state when nothing is on the chart', () => {
    view(
      timeline({
        tasks: [task('u', null, null)],
        milestones: [],
        dependencies: [],
        violations: [],
      }),
    );
    expect(screen.getByText('Nothing to plot')).toBeInTheDocument();
    expect(screen.queryByTestId('gantt')).toBeNull();
  });

  it('removes a link from the conflict list and refreshes', async () => {
    const user = userEvent.setup();
    view(timeline());
    await user.click(
      within(screen.getByTestId('conflict')).getByRole('button', { name: 'Remove link' }),
    );
    expect(removeDependencyAction).toHaveBeenCalledWith('b', 'd1');
    expect(refresh).toHaveBeenCalled();
  });

  it('adds a dependency: both tasks are required and a self-link is refused before any request', async () => {
    const user = userEvent.setup();
    vi.mocked(addDependencyAction).mockClear();
    view(timeline());
    await user.click(screen.getByTestId('add-dependency'));
    await user.click(submitButton());
    expect(screen.getByTestId('dependency-error')).toHaveTextContent('Choose both tasks.');
    await pickValue(screen.getByLabelText(/Blocker/), 'a');
    await pickValue(screen.getByLabelText(/Blocked task/), 'a');
    await user.click(submitButton());
    expect(screen.getByTestId('dependency-error')).toHaveTextContent('cannot depend on itself');
    expect(addDependencyAction).not.toHaveBeenCalled();
    await pickValue(screen.getByLabelText(/Blocked task/), 'u');
    await user.click(submitButton());
    expect(addDependencyAction).toHaveBeenCalledWith('u', 'a');
  });

  it('explains a rejected cycle with its path', async () => {
    const user = userEvent.setup();
    vi.mocked(addDependencyAction).mockResolvedValueOnce({
      ok: false,
      error: {
        status: 422,
        code: 'TASK_DEPENDENCY_CYCLE',
        message: 'x',
        details: {
          path: [
            { id: 'b', code: 'WEB-B' },
            { id: 'a', code: 'WEB-A' },
            { id: 'b', code: 'WEB-B' },
          ],
        },
      },
    });
    view(timeline());
    await user.click(screen.getByTestId('add-dependency'));
    await pickValue(screen.getByLabelText(/Blocker/), 'b');
    await pickValue(screen.getByLabelText(/Blocked task/), 'a');
    await user.click(submitButton());
    expect(await screen.findByTestId('dependency-error')).toHaveTextContent(
      'dependency cycle: WEB-B → WEB-A → WEB-B',
    );
  });

  it('hides every write control for a read-only project or a caller who cannot manage', () => {
    const { unmount } = view(timeline({ readOnly: true }));
    expect(screen.getByTestId('readonly-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('add-dependency')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove link' })).toBeNull();
    unmount();
    view(timeline({ canManage: false }));
    expect(screen.queryByTestId('add-dependency')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove link' })).toBeNull();
  });

  it('switches zoom, which changes the chart width', async () => {
    const user = userEvent.setup();
    view(timeline());
    const width = () => Number(document.querySelector('svg.pj-gsvg')!.getAttribute('width'));
    const week = width();
    await user.click(screen.getByRole('button', { name: 'Days' }));
    expect(width()).toBeGreaterThan(week);
    await user.click(screen.getByRole('button', { name: 'Months' }));
    expect(width()).toBeLessThan(week);
  });

  it('mirrors the chart in Arabic and uses Arabic labels', () => {
    const { unmount } = view(timeline(), 'en');
    const ltrX = Number(screen.getByTestId('bar-WEB-A').querySelector('rect')!.getAttribute('x'));
    const w = Number(document.querySelector('svg.pj-gsvg')!.getAttribute('width'));
    const barW = Number(
      screen.getByTestId('bar-WEB-A').querySelector('rect')!.getAttribute('width'),
    );
    unmount();
    view(timeline(), 'ar');
    const rtlX = Number(screen.getByTestId('bar-WEB-A').querySelector('rect')!.getAttribute('x'));
    expect(rtlX).toBe(w - ltrX - barW);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('الجدول الزمني');
    expect(screen.getByTestId('conflicts')).toHaveTextContent('مبكراً');
    expect(screen.getByRole('img', { name: /بيتا/ })).toBeInTheDocument();
  });
});
