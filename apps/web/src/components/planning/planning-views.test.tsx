// @vitest-environment jsdom
import { pickValue } from '../../test/controls';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type {
  Backlog,
  Budget,
  ChangeRequest,
  ChangeRequestList,
  PlanningTask,
  SprintDetail,
} from '../../lib/api/planning';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('../../app/(shell)/tasks/actions', () => ({
  createTaskAction: vi.fn(),
  bulkUpdateTasksAction: vi.fn(),
}));
vi.mock('../../app/(shell)/projects/[id]/template-actions', () => ({
  listTaskTemplatesAction: vi.fn(async () => ({ ok: true, data: [] })),
  createTaskFromTemplateAction: vi.fn(),
}));

vi.mock('../../app/(shell)/projects/[id]/planning-actions', () => ({
  moveTaskAction: vi.fn(async () => ({ ok: true, data: { item: { version: 9 } } })),
  setStoryPointsAction: vi.fn(async () => ({ ok: true, data: { storyPoints: 5, version: 3 } })),
  closeSprintAction: vi.fn(async () => ({ ok: true, data: {} })),
  createSprintAction: vi.fn(),
  startSprintAction: vi.fn(),
  createRiskAction: vi.fn(),
  updateRiskAction: vi.fn(),
  createChangeRequestAction: vi.fn(),
  updateChangeRequestAction: vi.fn(),
  submitChangeRequestAction: vi.fn(),
  withdrawChangeRequestAction: vi.fn(),
  updateBudgetSettingsAction: vi.fn(),
  createBudgetLineAction: vi.fn(),
  updateBudgetLineAction: vi.fn(),
  deleteBudgetLineAction: vi.fn(),
  logExpenseAction: vi.fn(async () => ({ ok: true, data: {} })),
}));

import * as actions from '../../app/(shell)/projects/[id]/planning-actions';
import { bulkUpdateTasksAction, createTaskAction } from '../../app/(shell)/tasks/actions';
import { BacklogView } from './backlog-view';
import { BudgetView } from './budget-view';
import { ChangeRequests } from './change-requests';
import { fakeInstances } from '../../test/echarts-fake';
import { SprintsView } from './sprints-view';

function ui(node: ReactNode, locale: 'en' | 'ar' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
      <ToastProvider>{node}</ToastProvider>
    </NextIntlClientProvider>,
  );
}

const task = (id: string, over: Partial<PlanningTask> = {}): PlanningTask => ({
  id,
  code: `WEB-${id.toUpperCase()}`,
  title: `Task ${id}`,
  status: 'todo',
  priority: 'normal',
  storyPoints: null,
  rank: id,
  version: 1,
  position: 0,
  dueDate: null,
  assignees: [],
  ...over,
});
const sprint = (id: string, over: Partial<SprintDetail> = {}): SprintDetail => ({
  id,
  projectId: 'p1',
  name: `Sprint ${id}`,
  goal: null,
  status: 'planned',
  startDate: '2026-12-14',
  endDate: '2026-12-25',
  startedAt: null,
  closedAt: null,
  closeTargetSprintId: null,
  carriedCount: null,
  points: { planned: 0, completed: 0 },
  taskCount: 0,
  unfinishedCount: 0,
  version: 1,
  readOnly: false,
  tasks: [],
  ...over,
});
const backlog = (items: PlanningTask[], over: Partial<Backlog> = {}): Backlog => ({
  items,
  totals: { count: items.length, points: 0 },
  canPlan: true,
  readOnly: false,
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe('BacklogView bulk edit', () => {
  it('selects backlog tasks and sends one bulk request with their versions', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateTasksAction).mockResolvedValue({
      ok: true,
      data: { succeeded: 2, failed: 0, results: [] },
    });
    ui(
      <BacklogView
        projectId="p1"
        backlog={backlog([task('a'), task('b')])}
        sprints={[]}
        canBulk
        members={[{ membershipId: 'm1', displayName: 'Omar' }]}
      />,
    );
    expect(screen.queryByTestId('bulk-bar')).toBeNull();
    for (const box of screen.getAllByTestId('select-row')) await user.click(box);
    expect(screen.getByTestId('bulk-bar')).toHaveTextContent('2 selected');
    await user.click(screen.getByTestId('bulk-priority'));
    await user.click(await screen.findByRole('menuitem', { name: 'Urgent' }));
    await waitFor(() => expect(bulkUpdateTasksAction).toHaveBeenCalled());
    const body = vi.mocked(bulkUpdateTasksAction).mock.calls[0]![1];
    expect(body.changes).toEqual({ priority: 'urgent' });
    expect(body.items.map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('shows no checkboxes without the permission', () => {
    ui(<BacklogView projectId="p1" backlog={backlog([task('a')])} sprints={[]} />);
    expect(screen.queryAllByTestId('select-row')).toHaveLength(0);
  });
});

describe('BacklogView task creation', () => {
  it('creates a backlog task from the empty state', async () => {
    const user = userEvent.setup();
    vi.mocked(createTaskAction).mockResolvedValue({ ok: true, data: { code: 'WEB-9' } } as never);
    ui(<BacklogView projectId="p1" backlog={backlog([])} sprints={[]} canCreate />);
    await user.click(screen.getByTestId('new-task'));
    await user.type(screen.getByTestId('new-task-title'), 'Plan launch');
    await user.click(screen.getByRole('button', { name: 'Create task' }));
    await waitFor(() =>
      expect(createTaskAction).toHaveBeenCalledWith('p1', {
        title: 'Plan launch',
        status: 'backlog',
        priority: 'normal',
      }),
    );
  });

  it('says there are no tasks yet only when no sprint holds any either', () => {
    const { unmount } = ui(
      <BacklogView projectId="p1" backlog={backlog([])} sprints={[]} canCreate />,
    );
    expect(screen.getByText('No tasks yet')).toBeTruthy();
    unmount();
    ui(
      <BacklogView
        projectId="p1"
        backlog={backlog([])}
        sprints={[sprint('s1', { taskCount: 2 })]}
        canCreate
      />,
    );
    expect(screen.getByText('Backlog is clear')).toBeTruthy();
  });

  it('offers the create button in the empty state, and hides it without permission', () => {
    const { unmount } = ui(
      <BacklogView projectId="p1" backlog={backlog([])} sprints={[]} canCreate />,
    );
    // The page header has the other one, on every view of the Work page.
    expect(screen.getAllByTestId('new-task')).toHaveLength(1);
    unmount();
    ui(<BacklogView projectId="p1" backlog={backlog([])} sprints={[]} />);
    expect(screen.queryByTestId('new-task')).toBeNull();
  });
});

describe('BacklogView', () => {
  const items = [task('a'), task('b'), task('c')];

  it('moves a task with the handle arrow keys, naming the neighbour it now follows', async () => {
    ui(<BacklogView projectId="p1" backlog={backlog(items)} sprints={[]} />);
    const handles = screen.getAllByTestId('drag-handle');
    handles[2]!.focus();
    await userEvent.keyboard('{ArrowUp}');
    await waitFor(() =>
      expect(actions.moveTaskAction).toHaveBeenCalledWith('p1', {
        taskId: 'c',
        expectedVersion: 1,
        sprintId: null,
        afterTaskId: 'a',
      }),
    );
    expect(screen.getAllByTestId('backlog-row').map((r) => r.dataset.code)).toEqual([
      'WEB-A',
      'WEB-C',
      'WEB-B',
    ]);
    expect(screen.getByTestId('backlog-live').textContent).toContain('WEB-C');
  });

  it('the move buttons do the same and the first row cannot move up', async () => {
    ui(<BacklogView projectId="p1" backlog={backlog(items)} sprints={[]} />);
    expect(screen.getAllByTestId('move-up')[0]).toBeDisabled();
    await userEvent.click(screen.getAllByTestId('move-up')[1]!);
    await waitFor(() =>
      expect(actions.moveTaskAction).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({ taskId: 'b', afterTaskId: null }),
      ),
    );
  });

  it('a second quick move sends the version the first one returned', async () => {
    ui(<BacklogView projectId="p1" backlog={backlog(items)} sprints={[]} />);
    const down = () => screen.getAllByTestId('move-down');
    await userEvent.click(down()[0]!);
    await userEvent.click(down()[1]!);
    await waitFor(() => expect(actions.moveTaskAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(actions.moveTaskAction).mock.calls[1]![1]).toMatchObject({
      taskId: 'a',
      expectedVersion: 9,
    });
  });

  it('queued moves use the version of the move before them even when it finishes between renders', async () => {
    let release: (v: unknown) => void = () => {};
    vi.mocked(actions.moveTaskAction).mockImplementationOnce(
      () => new Promise((r) => (release = r)) as never,
    );
    ui(<BacklogView projectId="p1" backlog={backlog(items)} sprints={[]} />);
    const handle = screen.getAllByTestId('drag-handle')[2]!;
    handle.focus();
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(actions.moveTaskAction).toHaveBeenCalledTimes(1);
    release({ ok: true, data: { item: { version: 9 } } });
    await waitFor(() => expect(actions.moveTaskAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(actions.moveTaskAction).mock.calls[1]![1]).toMatchObject({
      taskId: 'c',
      expectedVersion: 9,
      afterTaskId: null,
    });
  });

  it('reverts the order and shows the error when the server refuses', async () => {
    vi.mocked(actions.moveTaskAction).mockResolvedValueOnce({
      ok: false,
      error: { status: 409, code: 'STALE_VERSION', message: 'x' },
    });
    ui(<BacklogView projectId="p1" backlog={backlog(items)} sprints={[]} />);
    await userEvent.click(screen.getAllByTestId('move-down')[0]!);
    await waitFor(() =>
      expect(screen.getAllByTestId('backlog-row').map((r) => r.dataset.code)).toEqual([
        'WEB-A',
        'WEB-B',
        'WEB-C',
      ]),
    );
  });

  it('adds a task to the end of a sprint and saves story points', async () => {
    const s = sprint('s1', { tasks: [task('x'), task('y')] });
    ui(<BacklogView projectId="p1" backlog={backlog(items)} sprints={[s]} />);
    await pickValue(screen.getAllByTestId('add-to-sprint')[0]!, 's1');
    await waitFor(() =>
      expect(actions.moveTaskAction).toHaveBeenCalledWith('p1', {
        taskId: 'a',
        expectedVersion: 1,
        sprintId: 's1',
        afterTaskId: 'y',
      }),
    );
    const input = screen.getAllByTestId('story-points')[1]!;
    await userEvent.type(input, '5{Enter}');
    await waitFor(() => expect(actions.setStoryPointsAction).toHaveBeenCalledWith('b', 1, 5));
  });

  it('refuses story points outside 1..21 without calling the server', async () => {
    ui(<BacklogView projectId="p1" backlog={backlog(items)} sprints={[]} />);
    await userEvent.type(screen.getAllByTestId('story-points')[0]!, '40{Enter}');
    expect(actions.setStoryPointsAction).not.toHaveBeenCalled();
  });

  it('a reader gets no handles, buttons or inputs to change anything', () => {
    ui(<BacklogView projectId="p1" backlog={backlog(items, { canPlan: false })} sprints={[]} />);
    expect(screen.queryAllByTestId('drag-handle')).toHaveLength(0);
    expect(screen.queryAllByTestId('move-up')).toHaveLength(0);
    expect(screen.getAllByTestId('story-points')[0]).toBeDisabled();
  });

  it('renders in Arabic with Arabic-Indic positions', () => {
    ui(<BacklogView projectId="p1" backlog={backlog(items)} sprints={[]} />, 'ar');
    expect(screen.getAllByTestId('drag-handle')[0]!.getAttribute('aria-label')).toContain('١');
  });
});

describe('SprintsView close flow', () => {
  const active = sprint('a', {
    status: 'active',
    unfinishedCount: 2,
    points: { planned: 13, completed: 8 },
    tasks: [task('t1')],
  });
  const next = sprint('b', { startDate: '2026-12-28', endDate: '2027-01-08' });

  it('closing sends the chosen destination and explains what moves', async () => {
    ui(<SprintsView projectId="p1" sprints={[active, next]} canPlan today="2026-12-14" />);
    await userEvent.click(screen.getByTestId('close-sprint'));
    expect(screen.getByTestId('close-summary').textContent).toContain('8');
    await userEvent.click(screen.getByRole('radio', { name: /Sprint b/ }));
    await userEvent.click(screen.getByTestId('confirm-close-sprint'));
    await waitFor(() =>
      expect(actions.closeSprintAction).toHaveBeenCalledWith('a', 1, {
        type: 'sprint',
        sprintId: 'b',
      }),
    );
  });

  it('defaults to the backlog', async () => {
    ui(<SprintsView projectId="p1" sprints={[active, next]} canPlan today="2026-12-14" />);
    await userEvent.click(screen.getByTestId('close-sprint'));
    await userEvent.click(screen.getByTestId('confirm-close-sprint'));
    await waitFor(() =>
      expect(actions.closeSprintAction).toHaveBeenCalledWith('a', 1, { type: 'backlog' }),
    );
  });

  it('cannot start another sprint while one is active', () => {
    ui(<SprintsView projectId="p1" sprints={[active, next]} canPlan today="2026-12-14" />);
    expect(screen.getByTestId('start-sprint')).toBeDisabled();
  });
});

describe('SprintsView velocity', () => {
  it('draws completed against planned points per sprint with ECharts and a data table', async () => {
    const closed = sprint('c', {
      status: 'closed',
      points: { planned: 13, completed: 8 },
    });
    ui(<SprintsView projectId="p1" sprints={[closed]} canPlan={false} today="2026-12-14" />);
    await waitFor(() => expect(fakeInstances).toHaveLength(1));
    const option = fakeInstances[0]!.options[0] as { series: { name: string; data: number[] }[] };
    expect(option.series.map((s) => [s.name, s.data])).toEqual([
      ['Completed points', [8]],
      ['Planned points', [13]],
    ]);
    expect(screen.getByRole('img', { name: /Velocity/ })).toBeInTheDocument();
  });
});

describe('ChangeRequests', () => {
  const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
    id: 'c1',
    projectId: 'p1',
    code: 'WEB-CR1',
    title: 'Add guest checkout',
    description: null,
    timeImpactDays: 10,
    costImpact: '0.30',
    currency: 'USD',
    deliverables: ['Checkout'],
    status: 'draft',
    revision: 1,
    approvalRequestId: null,
    decisionNote: null,
    appliedBudgetLineId: null,
    requestedBy: { membershipId: 'm1', displayName: 'Pat' },
    version: 1,
    capabilities: { edit: true, submit: true, withdraw: true },
    ...over,
  });
  const list = (items: ChangeRequest[]): ChangeRequestList => ({
    items,
    canManage: true,
    readOnly: false,
  });

  it('explains a missing approval template and links to the template settings', async () => {
    vi.mocked(actions.submitChangeRequestAction).mockResolvedValueOnce({
      ok: false,
      error: { status: 422, code: 'CHANGE_REQUEST_APPROVAL_NOT_CONFIGURED', message: 'x' },
    });
    ui(<ChangeRequests projectId="p1" list={list([cr()])} currency="USD" />);
    await userEvent.click(screen.getByTestId('submit-cr'));
    const alert = await screen.findByTestId('cr-not-configured');
    expect(alert).toHaveTextContent(/approval template/i);
    expect(screen.getByTestId('cr-templates-link')).toHaveAttribute('href', '/approvals/templates');
  });

  it('links a submitted request to its decision record and shows exact cost', () => {
    ui(
      <ChangeRequests
        projectId="p1"
        list={list([
          cr({
            status: 'pending',
            approvalRequestId: 'r1',
            capabilities: { edit: false, submit: false, withdraw: true },
          }),
        ])}
        currency="USD"
      />,
    );
    expect(screen.getByTestId('cr-decision-link')).toHaveAttribute(
      'href',
      '/approvals/requests/r1',
    );
    expect(screen.getByTestId('cr-cost')).toHaveTextContent('$0.30');
    expect(screen.queryByTestId('edit-cr')).toBeNull();
  });
});

describe('BudgetView', () => {
  const budget = (over: Partial<Budget> = {}): Budget => ({
    currency: 'USD',
    alertThreshold: '0.8000',
    settingsVersion: 1,
    projectBudget: null,
    lines: [
      {
        id: 'l1',
        name: 'Design',
        nameAr: 'التصميم',
        changeRequestId: null,
        expenseCount: 2,
        version: 1,
        planned: '0.30',
        actual: '0.10',
        variance: '0.20',
        utilization: '0.3333',
        status: 'ok',
      },
    ],
    totals: {
      planned: '0.30',
      actual: '0.10',
      variance: '0.20',
      utilization: '0.3333',
      status: 'ok',
    },
    canEdit: true,
    readOnly: false,
    ...over,
  });

  it('shows the server variance exactly, never recomputed in floats', () => {
    ui(<BudgetView projectId="p1" budget={budget()} today="2026-12-14" />);
    expect(screen.getByTestId('kpi-planned')).toHaveTextContent('$0.30');
    expect(screen.getByTestId('kpi-variance')).toHaveTextContent('$0.20');
    expect(screen.getByTestId('line-variance')).toHaveTextContent('$0.20');
    expect(screen.getByTestId('kpi-utilization')).toHaveTextContent('33%');
  });

  it('marks an overspent line and shows the negative variance', () => {
    const b = budget({
      totals: {
        planned: '100.00',
        actual: '100.10',
        variance: '-0.10',
        utilization: '1.0010',
        status: 'over',
      },
    });
    ui(<BudgetView projectId="p1" budget={b} today="2026-12-14" />);
    expect(screen.getByTestId('kpi-variance')).toHaveTextContent('-$0.10');
    expect(screen.getByTestId('budget-status')).toHaveTextContent('Over budget');
  });

  it('logs an expense as a decimal string', async () => {
    ui(<BudgetView projectId="p1" budget={budget()} today="2026-12-14" />);
    await userEvent.click(screen.getByTestId('log-expense'));
    await userEvent.type(screen.getByTestId('expense-amount'), '0.10');
    await userEvent.click(screen.getByTestId('save-expense'));
    await waitFor(() =>
      expect(actions.logExpenseAction).toHaveBeenCalledWith('l1', {
        amount: '0.10',
        note: null,
        incurredOn: '2026-12-14',
      }),
    );
  });

  it('rejects an amount with too many decimals before calling the server', async () => {
    ui(<BudgetView projectId="p1" budget={budget()} today="2026-12-14" />);
    await userEvent.click(screen.getByTestId('log-expense'));
    await userEvent.type(screen.getByTestId('expense-amount'), '0.105');
    await userEvent.click(screen.getByTestId('save-expense'));
    expect(actions.logExpenseAction).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('asks for a currency when the project has none, and hides edits from readers', () => {
    ui(
      <BudgetView
        projectId="p1"
        budget={budget({ currency: null, lines: [] })}
        today="2026-12-14"
      />,
    );
    expect(screen.getByTestId('budget-currency')).toBeInTheDocument();
    ui(<BudgetView projectId="p1" budget={budget({ canEdit: false })} today="2026-12-14" />);
    expect(screen.queryByTestId('log-expense')).toBeNull();
  });
});
