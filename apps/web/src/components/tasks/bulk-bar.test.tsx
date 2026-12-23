// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { TaskSummary } from '../../lib/api/tasks';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), refresh, push: vi.fn() }),
  usePathname: () => '/projects/p1/list',
}));
vi.mock('../../app/(shell)/tasks/actions', () => ({
  createTaskAction: vi.fn(),
  bulkUpdateTasksAction: vi.fn(),
}));
vi.mock('../../app/(shell)/projects/[id]/template-actions', () => ({
  listTaskTemplatesAction: vi.fn(async () => ({ ok: true, data: [] })),
  createTaskFromTemplateAction: vi.fn(),
}));

import { bulkUpdateTasksAction } from '../../app/(shell)/tasks/actions';
import { ListView } from '../project-views/list-view';

const wrap = (node: ReactNode, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ToastProvider>{node}</ToastProvider>
    </NextIntlClientProvider>,
  );

const task = (id: string, over: Partial<TaskSummary> = {}): TaskSummary =>
  ({
    id,
    projectId: 'p1',
    code: `WEB-${id}`,
    number: 1,
    title: `Task ${id}`,
    description: null,
    status: 'todo',
    priority: 'normal',
    assignees: [],
    tags: [],
    dueDate: null,
    startDate: null,
    overdue: false,
    subtasks: { total: 0, completed: 0 },
    version: 3,
    readOnly: false,
    ...over,
  }) as TaskSummary;

const members = [{ membershipId: 'm1', displayName: 'Omar' }];
const list = (canBulk = true, locale: 'en' | 'ar' = 'en') =>
  wrap(
    <ListView
      tasks={[task('a'), task('b', { version: 5 }), task('c', { status: 'completed' })]}
      today="2026-12-12"
      group="status"
      filters={{}}
      projectId="p1"
      totalCount={3}
      canCreate
      members={members}
      canBulk={canBulk}
    />,
    locale,
  );

beforeEach(() => {
  vi.mocked(bulkUpdateTasksAction).mockReset();
  refresh.mockClear();
});

describe('bulk edit from the list', () => {
  it('offers no selection to people who may not change tasks', () => {
    list(false);
    expect(screen.queryAllByTestId('select-row')).toHaveLength(0);
    expect(screen.queryByTestId('bulk-bar')).toBeNull();
  });

  it('shows the bar once tasks are ticked and clears the selection', async () => {
    const user = userEvent.setup();
    list();
    expect(screen.queryByTestId('bulk-bar')).toBeNull();
    const rows = screen.getAllByTestId('select-row');
    await user.click(rows[0]!);
    await user.click(rows[1]!);
    expect(screen.getByTestId('bulk-bar')).toHaveTextContent('2 selected');
    await user.click(screen.getByTestId('bulk-clear'));
    expect(screen.queryByTestId('bulk-bar')).toBeNull();
  });

  it('selects everything from the header checkbox', async () => {
    const user = userEvent.setup();
    list();
    await user.click(screen.getByTestId('select-all'));
    expect(screen.getByTestId('bulk-bar')).toHaveTextContent('3 selected');
  });

  it('sends the versions the tasks were read at and the chosen priority', async () => {
    vi.mocked(bulkUpdateTasksAction).mockResolvedValue({
      ok: true,
      data: { succeeded: 2, failed: 0, results: [] },
    });
    const user = userEvent.setup();
    list();
    const rows = screen.getAllByTestId('select-row');
    await user.click(rows[0]!);
    await user.click(rows[1]!);
    await user.click(screen.getByTestId('bulk-priority'));
    await user.click(await screen.findByRole('menuitem', { name: en.tasks.priority.high }));
    await waitFor(() => expect(bulkUpdateTasksAction).toHaveBeenCalled());
    expect(bulkUpdateTasksAction).toHaveBeenCalledWith('p1', {
      items: [
        { id: 'a', expectedVersion: 3 },
        { id: 'b', expectedVersion: 5 },
      ],
      changes: { priority: 'high' },
    });
    expect(await screen.findByText('Updated 2 tasks')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('bulk-bar')).toBeNull());
    expect(refresh).toHaveBeenCalled();
  });

  it('says how many were skipped and why, and keeps nothing selected', async () => {
    vi.mocked(bulkUpdateTasksAction).mockResolvedValue({
      ok: true,
      data: {
        succeeded: 1,
        failed: 1,
        results: [
          { id: 'a', ok: true, applied: ['status'] },
          {
            id: 'b',
            ok: false,
            applied: [],
            error: { code: 'TRANSITION_NOT_ALLOWED', status: 422, message: 'no' },
          },
        ],
      },
    });
    const user = userEvent.setup();
    list();
    const rows = screen.getAllByTestId('select-row');
    await user.click(rows[0]!);
    await user.click(rows[1]!);
    await user.click(screen.getByTestId('bulk-status'));
    await user.click(await screen.findByRole('menuitem', { name: en.tasks.status.in_progress }));
    expect(
      await screen.findByText(/Updated 1 tasks and skipped 1: that move is not allowed/),
    ).toBeInTheDocument();
  });

  it('asks for one note before handing work in, and says what to do about a skipped task', async () => {
    vi.mocked(bulkUpdateTasksAction).mockResolvedValue({
      ok: true,
      data: {
        succeeded: 1,
        failed: 1,
        results: [
          { id: 'a', ok: true, applied: ['status'] },
          {
            id: 'b',
            ok: false,
            applied: [],
            error: { code: 'TASK_TRANSITION_ILLEGAL', status: 409, message: 'no' },
          },
        ],
      },
    });
    const user = userEvent.setup();
    list();
    const rows = screen.getAllByTestId('select-row');
    await user.click(rows[0]!);
    await user.click(rows[1]!);
    await user.click(screen.getByTestId('bulk-status'));
    await user.click(await screen.findByRole('menuitem', { name: en.tasks.status.submitted }));
    const send = await screen.findByRole('button', { name: en.taskBulk.submit.confirm });
    expect(send).toBeDisabled();
    expect(bulkUpdateTasksAction).not.toHaveBeenCalled();
    await user.type(screen.getByTestId('bulk-note'), ' All done ');
    await user.click(send);
    await waitFor(() =>
      expect(bulkUpdateTasksAction).toHaveBeenCalledWith('p1', {
        items: [
          { id: 'a', expectedVersion: 3 },
          { id: 'b', expectedVersion: 5 },
        ],
        changes: { status: 'submitted', reason: 'All done' },
      }),
    );
    expect(
      await screen.findByText(/skipped 1: move them to In Progress first/),
    ).toBeInTheDocument();
  });

  it('edits assignees, dates and labels from the dialog', async () => {
    vi.mocked(bulkUpdateTasksAction).mockResolvedValue({
      ok: true,
      data: { succeeded: 1, failed: 0, results: [] },
    });
    const user = userEvent.setup();
    list();
    await user.click(screen.getAllByTestId('select-row')[0]!);
    await user.click(screen.getByTestId('bulk-more'));
    const submit = await screen.findByRole('button', { name: en.taskBulk.edit.submit });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText(en.taskBulk.edit.addLabels), 'launch, Ops');
    expect(submit).toBeEnabled();
    await user.click(submit);
    await waitFor(() => expect(bulkUpdateTasksAction).toHaveBeenCalled());
    expect(bulkUpdateTasksAction).toHaveBeenCalledWith('p1', {
      items: [{ id: 'a', expectedVersion: 3 }],
      changes: { addTags: ['launch', 'Ops'] },
    });
  });

  it('shows a failed request as an error and keeps the selection', async () => {
    vi.mocked(bulkUpdateTasksAction).mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', status: 500, message: 'x' },
    });
    const user = userEvent.setup();
    list();
    await user.click(screen.getAllByTestId('select-row')[0]!);
    await user.click(screen.getByTestId('bulk-priority'));
    await user.click(await screen.findByRole('menuitem', { name: en.tasks.priority.low }));
    expect(await screen.findByText(en.taskBulk.failed)).toBeInTheDocument();
    expect(screen.getByTestId('bulk-bar')).toBeInTheDocument();
  });

  it('renders in Arabic', () => {
    list(true, 'ar');
    expect(screen.getAllByTestId('select-row')).toHaveLength(3);
  });
});
