// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import en from '../../../../messages/en.json';
import type { Workflow } from '../../../lib/api/task-workflow';

const refresh = vi.fn();
vi.mock('../../files/actions', () => ({
  completeUploadAction: vi.fn(),
  createUploadAction: vi.fn(),
  getFileAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('../../../app/(shell)/tasks/workflow-actions', () => ({
  listTaskFilesAction: vi.fn(async () => ({ ok: true, data: [] })),
  submitTaskAction: vi.fn(),
  transitionTaskAction: vi.fn(async () => ({ ok: true, data: {} })),
}));

import { transitionTaskAction } from '../../../app/(shell)/tasks/workflow-actions';
import { TaskSyncProvider, useTaskSync } from '../task-sync';
import { WorkflowPanel } from './workflow-panel';

const workflow = (): Workflow => ({
  taskId: 't1',
  status: 'todo',
  version: 3,
  revision: 0,
  approvalRequired: false,
  approvalPolicyMissing: false,
  transitions: [
    { to: 'in_progress', action: 'start', channel: 'user', reasonRequired: false },
    { to: 'in_review', action: 'submit', channel: 'submit', reasonRequired: false },
  ],
  warnings: { openSubtasks: 0 },
  blocked: null,
  review: null,
  approval: null,
  submissions: [],
  history: [],
});

const ui = (children: React.ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ToastProvider>{children}</ToastProvider>
    </NextIntlClientProvider>,
  );

describe('workflow panel and the task refresh lock', () => {
  beforeEach(() => vi.clearAllMocks());

  it('moves the task and asks the shared provider (not the router directly) to refresh', async () => {
    const user = userEvent.setup();
    ui(
      <TaskSyncProvider>
        <WorkflowPanel workflow={workflow()} acceptance={[]} />
      </TaskSyncProvider>,
    );
    await user.click(screen.getByTestId('wf-move'));
    await user.click(screen.getByTestId('wf-move-start'));
    expect(transitionTaskAction).toHaveBeenCalledWith('t1', {
      to: 'in_progress',
      expectedVersion: 3,
    });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it('shares one refresh with the other editors of the task page', async () => {
    function Other() {
      const sync = useTaskSync();
      return (
        <button type="button" data-testid="other-save" onClick={sync.refresh}>
          save
        </button>
      );
    }
    const user = userEvent.setup();
    ui(
      <TaskSyncProvider>
        <Other />
        <WorkflowPanel workflow={workflow()} acceptance={[]} />
      </TaskSyncProvider>,
    );
    await user.click(screen.getByTestId('other-save'));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
