// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import en from '../../../../messages/en.json';
import type { Workflow } from '../../../lib/api/task-workflow';

vi.mock('../../files/actions', () => ({
  completeUploadAction: vi.fn(),
  createUploadAction: vi.fn(),
  getFileAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('../../../app/(shell)/tasks/workflow-actions', () => ({
  listTaskFilesAction: vi.fn(),
  submitTaskAction: vi.fn(),
  transitionTaskAction: vi.fn(),
}));
let refreshing = true;
vi.mock('../task-sync', () => ({ useTaskSync: () => ({ refreshing, refresh: vi.fn() }) }));

import { WorkflowPanel } from './workflow-panel';

const workflow: Workflow = {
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
};

const ui = () =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ToastProvider>
        <WorkflowPanel workflow={workflow} acceptance={[]} />
      </ToastProvider>
    </NextIntlClientProvider>,
  );

describe('workflow panel while the task page refreshes', () => {
  it('locks the status controls until the new version has arrived', () => {
    refreshing = true;
    ui();
    expect(screen.getByTestId('wf-move')).toBeDisabled();
    expect(screen.getByTestId('wf-submit')).toBeDisabled();
  });

  it('unlocks them afterwards', () => {
    refreshing = false;
    ui();
    expect(screen.getByTestId('wf-move')).toBeEnabled();
    expect(screen.getByTestId('wf-submit')).toBeEnabled();
  });
});
