// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { TaskDetail } from '../../lib/api/tasks';

const refresh = vi.fn();
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push }) }));
vi.mock('../../app/(shell)/tasks/actions', () => ({
  updateTaskAction: vi.fn(),
  deleteTaskAction: vi.fn(async () => ({ ok: true, data: null })),
  listParentTasksAction: vi.fn(async () => ({ ok: true, data: [] })),
  createSubtaskAction: vi.fn(),
  addChecklistItemAction: vi.fn(async () => ({ ok: true, data: {} })),
  updateChecklistItemAction: vi.fn(async () => ({ ok: true, data: {} })),
  deleteChecklistItemAction: vi.fn(async () => ({ ok: true, data: null })),
}));

import {
  addChecklistItemAction,
  deleteTaskAction,
  updateTaskAction,
} from '../../app/(shell)/tasks/actions';
import { TaskDetailView } from './task-detail';

const wrap = (task: TaskDetail, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ToastProvider>
        <ConfirmProvider>
          <TaskDetailView task={task} members={[{ membershipId: 'm1', displayName: 'Omar' }]} />
        </ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );

const person = { membershipId: 'm1', userId: 'u1', displayName: 'Omar', email: 'o@x.test' };
const task = (over: Partial<TaskDetail> = {}): TaskDetail => ({
  id: 't1',
  projectId: 'p1',
  code: 'WEB-7',
  number: 7,
  title: 'Write copy',
  description: 'Landing page text',
  status: 'todo',
  priority: 'high',
  parentId: null,
  departmentId: null,
  phaseId: null,
  assignees: [person],
  reviewer: null,
  approver: null,
  startDate: '2026-12-14',
  dueDate: '2026-12-20',
  overdue: false,
  estimateMinutes: 90,
  actualMinutes: 0,
  acceptanceCriteria: [{ id: 'c1', text: 'Reads well', done: false }],
  tags: ['web'],
  customFields: { tier: 'gold' },
  subtasks: { total: 0, completed: 0 },
  checklist: { total: 1, done: 0 },
  version: 4,
  completedAt: null,
  createdBy: person,
  updatedBy: null,
  createdAt: '2026-12-12T10:00:00.000Z',
  updatedAt: '2026-12-12T10:00:00.000Z',
  readOnly: false,
  capabilities: { update: true, assign: true, delete: false },
  project: { id: 'p1', code: 'WEB', title: 'Website', titleAr: 'الموقع', status: 'active' },
  parent: null,
  checklistItems: [{ id: 'i1', text: 'Draft', done: false, position: 0, doneAt: null }],
  subtaskList: [],
  customFieldDefinitions: [
    {
      id: 'd1',
      key: 'tier',
      label: 'Tier',
      labelAr: 'الفئة',
      type: 'select',
      options: [{ value: 'gold', label: 'Gold', labelAr: 'ذهبي' }],
      required: false,
      position: 0,
      archived: false,
    },
  ],
  ...over,
});

describe('TaskDetailView', () => {
  it('shows the record: code, status, priority, version, people, dates and custom fields', () => {
    wrap(task());
    expect(screen.getByTestId('task-code')).toHaveTextContent('WEB-7');
    expect(screen.getByTestId('task-status')).toHaveTextContent('To Do');
    expect(screen.getByTestId('task-priority')).toHaveTextContent('High');
    expect(screen.getByTestId('task-version')).toHaveTextContent('v4');
    expect(screen.getByTestId('prop-assignees')).toHaveTextContent('Omar');
    expect(screen.getByTestId('prop-tags')).toHaveTextContent('web');
    expect(screen.getByTestId('prop-cf-tier')).toHaveTextContent('Gold');
  });

  it('shows the Arabic labels and the localized select option', () => {
    wrap(task(), 'ar');
    expect(screen.getByTestId('task-status')).toHaveTextContent('للتنفيذ');
    expect(screen.getByTestId('prop-cf-tier')).toHaveTextContent('ذهبي');
  });

  it('saves a title with the current version', async () => {
    vi.mocked(updateTaskAction).mockResolvedValueOnce({ ok: true, data: task() });
    wrap(task());
    await userEvent.click(screen.getByTestId('task-title-edit'));
    const input = screen.getByTestId('task-title-input');
    await userEvent.clear(input);
    await userEvent.type(input, 'Better copy');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(updateTaskAction).toHaveBeenCalledWith('t1', {
      title: 'Better copy',
      expectedVersion: 4,
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('blocks the page with the conflict banner on a stale version until refreshed', async () => {
    vi.mocked(updateTaskAction).mockResolvedValueOnce({
      ok: false,
      error: {
        status: 409,
        code: 'STALE_VERSION',
        message: 'x',
        details: { currentVersion: 6, updatedBy: { displayName: 'Lina' } },
      },
    });
    wrap(task());
    await userEvent.click(screen.getByTestId('task-title-edit'));
    await userEvent.type(screen.getByTestId('task-title-input'), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const banner = await screen.findByTestId('stale-banner');
    expect(banner).toHaveTextContent('Lina');
    expect(banner).toHaveTextContent('v4');
    expect(banner).toHaveTextContent('v6');
    expect(screen.queryByTestId('task-title-edit')).toBeNull();
    await userEvent.click(screen.getByTestId('stale-refresh'));
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByTestId('stale-banner')).toBeNull();
  });

  it('adds a checklist item', async () => {
    wrap(task());
    await userEvent.type(screen.getByTestId('checklist-add-input'), 'Proofread');
    await userEvent.click(screen.getByTestId('checklist-add-submit'));
    expect(addChecklistItemAction).toHaveBeenCalledWith('t1', 'Proofread');
  });

  it('is read-only for an archived project and without update rights', () => {
    wrap(task({ readOnly: true }));
    expect(screen.getByTestId('readonly-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('task-title-edit')).toBeNull();
    expect(screen.queryByTestId('props-edit')).toBeNull();
    expect(screen.queryByTestId('checklist-add-input')).toBeNull();
  });

  it('hides edit controls for a viewer', () => {
    wrap(task({ capabilities: { update: false, assign: false, delete: false } }));
    expect(screen.queryByTestId('task-title-edit')).toBeNull();
    expect(screen.queryByTestId('description-input')).toBeNull();
    expect(screen.getByTestId('description-text')).toHaveTextContent('Landing page text');
  });

  it('offers Edit task and Delete task only to the people who run the project', () => {
    wrap(task());
    expect(screen.queryByTestId('task-edit')).toBeNull();
    expect(screen.queryByTestId('task-delete')).toBeNull();
  });

  const lead = { update: true, assign: true, delete: true };

  it('edits every detail in one form and sends only what changed', async () => {
    vi.mocked(updateTaskAction).mockResolvedValueOnce({ ok: true, data: task() });
    wrap(task({ capabilities: lead }));
    await userEvent.click(screen.getByTestId('task-edit'));
    const title = await screen.findByTestId('task-edit-title');
    await userEvent.clear(title);
    await userEvent.type(title, 'New title');
    await userEvent.clear(screen.getByLabelText('Criterion 1'));
    await userEvent.type(screen.getByLabelText('Criterion 1'), 'Reads better');
    await userEvent.clear(screen.getByTestId('task-edit-estimate'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(updateTaskAction).toHaveBeenCalledWith('t1', {
        title: 'New title',
        acceptanceCriteria: [{ id: 'c1', text: 'Reads better', done: false }],
        estimateMinutes: null,
        expectedVersion: 4,
      }),
    );
  });

  it('deletes after a confirmation and goes back to the project', async () => {
    wrap(task({ capabilities: lead }));
    await userEvent.click(screen.getByTestId('task-delete'));
    expect(deleteTaskAction).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete task' }));
    await waitFor(() => expect(deleteTaskAction).toHaveBeenCalledWith('t1', 4));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/projects/p1/board'));
  });

  it('offers assignee editing only with task.assign', async () => {
    wrap(task({ capabilities: { update: true, assign: false, delete: false } }));
    await userEvent.click(screen.getByTestId('props-edit'));
    expect(screen.getByTestId('edit-priority')).toBeInTheDocument();
    expect(screen.queryByTestId('edit-assignee-m1')).toBeNull();
    expect(screen.queryByRole('combobox', { name: /^Reviewer/ })).toBeNull();
  });

  it('sets the reviewer from Edit properties', async () => {
    vi.mocked(updateTaskAction).mockResolvedValueOnce({ ok: true, data: task() });
    wrap(task());
    await userEvent.click(screen.getByTestId('props-edit'));
    await userEvent.click(screen.getByRole('combobox', { name: /^Reviewer/ }));
    await userEvent.click(screen.getByRole('option', { name: 'Omar' }));
    await userEvent.click(screen.getByTestId('props-save'));
    expect(updateTaskAction).toHaveBeenCalledWith('t1', {
      reviewerMembershipId: 'm1',
      expectedVersion: 4,
    });
  });
});
