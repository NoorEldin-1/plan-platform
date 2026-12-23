// @vitest-environment jsdom
import { pickValue } from '../../test/controls';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { TaskSummary } from '../../lib/api/tasks';

const replace = vi.fn();
const refresh = vi.fn();
const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh, push }),
  usePathname: () => '/projects/p1/list',
}));
vi.mock('../../app/(shell)/projects/[id]/views-actions', () => ({
  getTaskMovesAction: vi.fn(),
  createSavedViewAction: vi.fn(async () => ({
    ok: true,
    data: {
      id: 'sv-new',
      projectId: 'p1',
      name: 'Mine',
      kind: 'list',
      filters: { priority: 'high' },
      shared: false,
      owner: { membershipId: 'm1', displayName: 'Me' },
      mine: true,
      canEdit: true,
      version: 1,
      createdAt: '2026-12-14T00:00:00Z',
      updatedAt: '2026-12-14T00:00:00Z',
    },
  })),
  deleteSavedViewAction: vi.fn(async () => ({ ok: true, data: null })),
  updateSavedViewAction: vi.fn(),
}));
vi.mock('../../app/(shell)/tasks/actions', () => ({ createTaskAction: vi.fn() }));
vi.mock('../../app/(shell)/projects/[id]/template-actions', () => ({
  listTaskTemplatesAction: vi.fn(async () => ({ ok: true, data: [] })),
  createTaskFromTemplateAction: vi.fn(),
}));

vi.mock('../../app/(shell)/tasks/workflow-actions', () => ({
  submitTaskAction: vi.fn(async () => ({ ok: true, data: { submission: {} } })),
  transitionTaskAction: vi.fn(),
}));

import * as views from '../../app/(shell)/projects/[id]/views-actions';
import { createTaskAction } from '../../app/(shell)/tasks/actions';
import { submitTaskAction, transitionTaskAction } from '../../app/(shell)/tasks/workflow-actions';
import { BoardView } from './board-view';
import { CalendarView } from './calendar-view';
import { ListView } from './list-view';
import { ViewToolbar } from './view-toolbar';

function ui(node: ReactNode, locale: 'en' | 'ar' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
      <ToastProvider>
        <ConfirmProvider>{node}</ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );
}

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

const base = { projectId: 'p1', totalCount: 1, canCreate: true };

const moves = (transitions: { to: string; channel?: string; reasonRequired?: boolean }[]) => ({
  ok: true as const,
  data: {
    taskId: 'a',
    version: 3,
    transitions: transitions.map((t) => ({
      to: t.to,
      action: 'start',
      channel: t.channel ?? 'user',
      reasonRequired: t.reasonRequired ?? false,
    })),
  },
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('BoardView keyboard alternative', () => {
  it('opens the move menu with M, lists disallowed targets with a reason, and moves through the transition API', async () => {
    vi.mocked(views.getTaskMovesAction).mockResolvedValue(
      moves([
        { to: 'in_progress' },
        { to: 'blocked', reasonRequired: true },
        { to: 'in_review', channel: 'submit' },
      ]) as never,
    );
    vi.mocked(transitionTaskAction).mockResolvedValue({
      ok: true,
      data: { entry: { taskVersion: 4 } },
    } as never);
    const user = userEvent.setup();
    ui(<BoardView tasks={[task('a')]} today="2026-12-12" {...base} />);

    const card = screen.getByTestId('board-card');
    card.focus();
    await user.keyboard('m');
    const dialog = await screen.findByTestId('move-dialog');
    await waitFor(() => expect(within(dialog).getByTestId('move-to-in_progress')).toBeTruthy());
    expect(
      within(dialog).getByTestId('move-to-in_progress').getAttribute('aria-disabled'),
    ).toBeNull();
    const refused = within(dialog).getByTestId('move-to-completed');
    expect(refused.getAttribute('aria-disabled')).toBe('true');
    expect(refused.getAttribute('aria-describedby')).toBeTruthy();

    await user.click(within(dialog).getByTestId('move-to-in_progress'));
    await waitFor(() =>
      expect(transitionTaskAction).toHaveBeenCalledWith('a', {
        to: 'in_progress',
        expectedVersion: 3,
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('board-live').textContent).toBe('WEB-a moved to In Progress'),
    );
    const col = screen
      .getAllByTestId('board-column')
      .find((c) => c.dataset.status === 'in_progress');
    expect(within(col!).getByTestId('board-card')).toBeTruthy();
  });

  it('never calls the transition API for a refused move and announces why', async () => {
    vi.mocked(views.getTaskMovesAction).mockResolvedValue(moves([{ to: 'in_progress' }]) as never);
    const user = userEvent.setup();
    ui(<BoardView tasks={[task('a')]} today="2026-12-12" {...base} />);
    screen.getByTestId('board-card').focus();
    await user.keyboard('m');
    const dialog = await screen.findByTestId('move-dialog');
    await user.click(await within(dialog).findByTestId('move-to-completed'));
    expect(transitionTaskAction).not.toHaveBeenCalled();
    expect(screen.getByTestId('board-live').textContent).toContain(
      'You cannot move this task from To Do to Completed',
    );
  });

  it('a submit move asks for a note and hands the work in without a file', async () => {
    vi.mocked(views.getTaskMovesAction).mockResolvedValue(
      moves([{ to: 'submitted', channel: 'submit' }]) as never,
    );
    const user = userEvent.setup();
    ui(<BoardView tasks={[task('a', { status: 'in_progress' })]} today="2026-12-12" {...base} />);
    screen.getByTestId('board-card').focus();
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    await user.type(await screen.findByTestId('move-reason'), 'Scope agreed with the client');
    await user.click(screen.getByRole('button', { name: 'Submit for review' }));
    await waitFor(() =>
      expect(submitTaskAction).toHaveBeenCalledWith('a', {
        expectedVersion: 3,
        note: 'Scope agreed with the client',
        fileIds: [],
      }),
    );
    expect(transitionTaskAction).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId('board-live').textContent).toBe('WEB-a moved to Submitted'),
    );
  });

  it('handed-in work is completed in one move: the review starts on the way', async () => {
    vi.mocked(views.getTaskMovesAction).mockResolvedValue(moves([{ to: 'in_review' }]) as never);
    vi.mocked(transitionTaskAction)
      .mockResolvedValueOnce({ ok: true, data: { entry: { taskVersion: 4 } } } as never)
      .mockResolvedValueOnce({ ok: true, data: { entry: { taskVersion: 5 } } } as never);
    const user = userEvent.setup();
    ui(<BoardView tasks={[task('a', { status: 'submitted' })]} today="2026-12-12" {...base} />);
    screen.getByTestId('board-card').focus();
    await user.keyboard('m');
    await user.click(await screen.findByTestId('move-to-completed'));
    await waitFor(() =>
      expect(screen.getByTestId('board-live').textContent).toBe('WEB-a moved to Completed'),
    );
    expect(vi.mocked(transitionTaskAction).mock.calls.slice(-2)).toEqual([
      ['a', { to: 'in_review', expectedVersion: 3 }],
      ['a', { to: 'completed', expectedVersion: 4 }],
    ]);
  });

  it('asks for a reason, rolls the card back and shows the API refusal (self review)', async () => {
    vi.mocked(views.getTaskMovesAction).mockResolvedValue(
      moves([{ to: 'blocked', reasonRequired: true }]) as never,
    );
    vi.mocked(transitionTaskAction).mockResolvedValue({
      ok: false,
      error: { status: 403, code: 'TASK_SELF_REVIEW', message: 'x' },
    } as never);
    const user = userEvent.setup();
    ui(<BoardView tasks={[task('a')]} today="2026-12-12" {...base} />);
    screen.getByTestId('board-card').focus();
    await user.keyboard('m');
    await user.click(await screen.findByTestId('move-to-blocked'));
    await user.type(await screen.findByTestId('move-reason'), 'Waiting for the vendor');
    await user.click(screen.getByRole('button', { name: 'Move task' }));
    await waitFor(() =>
      expect(transitionTaskAction).toHaveBeenCalledWith('a', {
        to: 'blocked',
        expectedVersion: 3,
        reason: 'Waiting for the vendor',
      }),
    );
    expect(
      (await screen.findAllByText('You cannot review work you did or submitted')).length,
    ).toBeGreaterThan(0);
    const todo = screen.getAllByTestId('board-column').find((c) => c.dataset.status === 'todo');
    expect(within(todo!).getByTestId('board-card')).toBeTruthy();
  });

  it('refreshes the page on a stale version', async () => {
    vi.mocked(views.getTaskMovesAction).mockResolvedValue(moves([{ to: 'in_progress' }]) as never);
    vi.mocked(transitionTaskAction).mockResolvedValue({
      ok: false,
      error: { status: 409, code: 'STALE_VERSION', message: 'x' },
    } as never);
    const user = userEvent.setup();
    ui(<BoardView tasks={[task('a')]} today="2026-12-12" {...base} />);
    screen.getByTestId('board-card').focus();
    await user.keyboard('m');
    await user.click(await screen.findByTestId('move-to-in_progress'));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('read-only tasks (archived project) cannot be moved', async () => {
    vi.mocked(views.getTaskMovesAction).mockResolvedValue(moves([]) as never);
    const user = userEvent.setup();
    ui(<BoardView tasks={[task('a', { readOnly: true })]} today="2026-12-12" {...base} />);
    screen.getByTestId('board-card').focus();
    await user.keyboard('m');
    await user.click(await screen.findByTestId('move-to-in_progress'));
    expect(transitionTaskAction).not.toHaveBeenCalled();
  });

  it('hides empty columns on request and renders Arabic labels', async () => {
    const user = userEvent.setup();
    ui(<BoardView tasks={[task('a')]} today="2026-12-12" {...base} />, 'ar');
    expect(screen.getAllByTestId('board-column')).toHaveLength(10);
    await user.click(screen.getByTestId('hide-empty'));
    expect(screen.getAllByTestId('board-column')).toHaveLength(1);
    expect(screen.getByLabelText(/المهام/)).toBeTruthy();
  });
});

describe('ListView', () => {
  it('groups by status and links tasks', () => {
    ui(
      <ListView
        tasks={[task('a'), task('b', { status: 'completed' })]}
        today="2026-12-12"
        {...base}
        group="status"
        filters={{}}
      />,
    );
    expect(screen.getAllByTestId('list-group-body')).toHaveLength(2);
    expect(screen.getAllByTestId('list-row')).toHaveLength(2);
  });
  it('keeps the filters in the URL when the grouping changes', async () => {
    ui(
      <ListView
        tasks={[task('a')]}
        today="2026-12-12"
        {...base}
        group="status"
        filters={{ priority: 'high' }}
      />,
    );
    await pickValue(screen.getByTestId('list-group'), 'priority');
    expect(replace).toHaveBeenCalledWith('/projects/p1/list?priority=high&group=priority', {
      scroll: false,
    });
  });
  it('shows the empty state', () => {
    ui(
      <ListView
        tasks={[]}
        today="2026-12-12"
        {...base}
        totalCount={0}
        group="status"
        filters={{}}
      />,
    );
    expect(screen.getByTestId('list-empty')).toBeTruthy();
  });
});

describe('CalendarView', () => {
  it('places tasks on their due day and lists unscheduled ones', () => {
    ui(
      <CalendarView
        tasks={[task('a', { dueDate: '2026-12-15' }), task('b')]}
        today="2026-12-12"
        month={{ year: 2026, month: 12 }}
        filters={{}}
      />,
    );
    const day = screen.getAllByTestId('cal-day').find((d) => d.dataset.date === '2026-12-15');
    expect(within(day!).getByTestId('cal-task').dataset.code).toBe('WEB-a');
    expect(
      within(screen.getByTestId('cal-unscheduled')).getAllByTestId('cal-unscheduled-task'),
    ).toHaveLength(1);
    expect(screen.getByTestId('cal-prev').getAttribute('href')).toBe(
      '/projects/p1/list?month=2026-11',
    );
  });
});

describe('ViewToolbar', () => {
  const base = {
    projectId: 'p1',
    kind: 'list' as const,
    extra: {},
    labels: ['ux'],
    members: [{ membershipId: '11111111-1111-4111-8111-111111111111', displayName: 'Amy' }],
    savedViews: [],
    canShare: false,
    shown: 1,
    total: 4,
  };
  it('writes a changed filter to the URL and keeps the others', async () => {
    const user = userEvent.setup();
    ui(<ViewToolbar {...base} filters={{ priority: 'high' }} />);
    await pickValue(screen.getByTestId('filter-status'), 'todo');
    expect(replace).toHaveBeenCalledWith('/projects/p1/list?status=todo&priority=high', {
      scroll: false,
    });
    await user.click(screen.getByTestId('filter-clear'));
    expect(replace).toHaveBeenLastCalledWith('/projects/p1/list', { scroll: false });
  });
  it('saves the current filters as a view, and a view cannot be saved without filters', async () => {
    const user = userEvent.setup();
    const { unmount } = ui(<ViewToolbar {...base} filters={{}} />);
    expect((screen.getByTestId('save-view') as HTMLButtonElement).disabled).toBe(true);
    unmount();
    ui(<ViewToolbar {...base} filters={{ priority: 'high' }} />);
    await user.click(screen.getByTestId('save-view'));
    await user.type(await screen.findByTestId('saved-view-name'), 'Mine');
    expect(screen.queryByTestId('saved-view-shared')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(views.createSavedViewAction).toHaveBeenCalledWith('p1', {
        name: 'Mine',
        kind: 'list',
        filters: { priority: 'high' },
        shared: false,
      }),
    );
    // the new view shows up in the list without re-rendering the whole page on the server
    expect(await screen.findByRole('link', { name: /Mine/ })).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });
  it('links a saved view to its route with its filters and marks the active one', () => {
    ui(
      <ViewToolbar
        {...base}
        filters={{ status: 'todo' }}
        savedViews={[
          {
            id: 'v1',
            projectId: 'p1',
            name: 'Todo board',
            kind: 'board',
            filters: { status: 'todo' },
            shared: true,
            owner: { membershipId: 'm', displayName: 'Pat' },
            mine: false,
            canEdit: false,
            version: 1,
            createdAt: '',
            updatedAt: '',
          },
        ]}
      />,
    );
    const link = screen.getByRole('link', { name: /Todo board/ });
    expect(link.getAttribute('href')).toBe('/projects/p1/board?status=todo');
    expect(screen.queryByTestId('saved-view-delete')).toBeNull();
  });
});

describe('creating tasks', () => {
  beforeEach(() => {
    vi.mocked(createTaskAction).mockReset();
    vi.mocked(createTaskAction).mockResolvedValue({
      ok: true,
      data: { code: 'WEB-9' },
    } as never);
    refresh.mockClear();
  });

  async function fillAndSubmit(user: ReturnType<typeof userEvent.setup>) {
    const submit = screen.getByRole('button', { name: 'Create task' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByTestId('new-task-title'), '  Write the brief ');
    await user.click(submit);
  }

  it('adds a task from a Board column with that column as the status', async () => {
    const user = userEvent.setup();
    ui(<BoardView tasks={[task('a')]} today="2026-12-12" {...base} />);
    const todo = screen
      .getAllByTestId('board-column')
      .find((c) => c.dataset.status === 'todo') as HTMLElement;
    await user.click(within(todo).getByTestId('column-add'));
    await fillAndSubmit(user);
    await waitFor(() =>
      expect(createTaskAction).toHaveBeenCalledWith('p1', {
        title: 'Write the brief',
        status: 'todo',
        priority: 'normal',
      }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('offers quick-add only on creatable columns, and only with permission', () => {
    const { unmount } = ui(<BoardView tasks={[task('a')]} today="2026-12-12" {...base} />);
    const adds = screen.getAllByTestId('column-add');
    expect(adds).toHaveLength(2);
    unmount();
    ui(<BoardView tasks={[task('a')]} today="2026-12-12" {...base} canCreate={false} />);
    expect(screen.queryByTestId('column-add')).toBeNull();
  });

  it('creates from the List empty state and shows the start-here message', async () => {
    const user = userEvent.setup();
    ui(
      <ListView
        tasks={[]}
        today="2026-12-12"
        {...base}
        totalCount={0}
        group="status"
        filters={{}}
      />,
    );
    expect(screen.getByText('No tasks yet')).toBeTruthy();
    await user.click(screen.getByTestId('new-task'));
    await fillAndSubmit(user);
    await waitFor(() => expect(createTaskAction).toHaveBeenCalledTimes(1));
  });

  it('shows the Board empty state with a create button when the project has no tasks', () => {
    ui(<BoardView tasks={[]} today="2026-12-12" {...base} totalCount={0} />);
    expect(screen.getByTestId('board-empty').dataset.empty).toBe('no-tasks');
    expect(screen.getByTestId('new-task')).toBeTruthy();
  });

  it('says the filter hides everything only when tasks exist', () => {
    ui(<BoardView tasks={[]} today="2026-12-12" {...base} totalCount={3} />);
    expect(screen.getByText('No tasks match these filters.')).toBeTruthy();
    expect(screen.queryByText('No tasks yet')).toBeNull();
    expect(screen.queryByTestId('new-task')).toBeNull();
  });

  it('hides the empty-state button without permission and renders in Arabic', () => {
    ui(
      <BoardView tasks={[]} today="2026-12-12" {...base} totalCount={0} canCreate={false} />,
      'ar',
    );
    expect(screen.getByText('لا توجد مهام بعد')).toBeTruthy();
    expect(screen.queryByTestId('new-task')).toBeNull();
  });

  it('shows an inline error when the API refuses', async () => {
    const user = userEvent.setup();
    vi.mocked(createTaskAction).mockResolvedValue({
      ok: false,
      error: { status: 403, code: 'FORBIDDEN', message: 'no' },
    } as never);
    ui(<BoardView tasks={[]} today="2026-12-12" {...base} totalCount={0} />);
    await user.click(screen.getByTestId('new-task'));
    await fillAndSubmit(user);
    expect(
      await screen.findByText('You do not have permission to create tasks here.'),
    ).toBeTruthy();
  });
});
