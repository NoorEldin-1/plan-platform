// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import type { FileItem } from '../../lib/api/files';
import { TaskFiles } from './task-files';

vi.mock('../../app/(shell)/tasks/workflow-actions', () => ({ listTaskFilesAction: vi.fn() }));
vi.mock('../files/actions', () => ({
  downloadLinkAction: vi.fn().mockResolvedValue({ ok: true, data: { url: 'https://files/x' } }),
  createUploadAction: vi.fn(),
  completeUploadAction: vi.fn(),
  getFileAction: vi.fn(),
  listVersionsAction: vi.fn(),
}));

const file = (over: Partial<FileItem> = {}): FileItem => ({
  id: 'f1',
  resourceType: 'task',
  resourceId: 't1',
  fileName: 'proposal.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 140000,
  sha256: 'a'.repeat(64),
  status: 'clean',
  usable: true,
  uploadedByMembershipId: 'm1',
  createdAt: '2026-11-18T12:00:00Z',
  completedAt: '2026-11-18T12:00:00Z',
  scannedAt: '2026-11-18T12:00:00Z',
  version: null,
  ...over,
});

function wrap(ui: ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <ToastProvider>{ui}</ToastProvider>
    </NextIntlClientProvider>,
  );
}

describe('TaskFiles', () => {
  it('lists the task files and downloads a clean one', async () => {
    const { downloadLinkAction } = await import('../files/actions');
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { assign }, writable: true });
    wrap(<TaskFiles taskId="t1" initial={[file()]} canUpload={false} />);
    expect(screen.getByText('proposal.pdf')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('download'));
    expect(downloadLinkAction).toHaveBeenCalledWith('f1');
    expect(assign).toHaveBeenCalledWith('https://files/x');
  });

  it('blocks download until the scan is clean and hides upload without the right', () => {
    wrap(
      <TaskFiles
        taskId="t1"
        initial={[file({ status: 'uploaded', usable: false })]}
        canUpload={false}
      />,
    );
    expect(screen.getByTestId('download')).toBeDisabled();
    expect(screen.queryByTestId('task-file-upload')).toBeNull();
  });

  it('says when nothing is attached', () => {
    wrap(<TaskFiles taskId="t1" initial={[]} canUpload={false} />);
    expect(screen.getByText('No files attached yet.')).toBeInTheDocument();
  });
});
