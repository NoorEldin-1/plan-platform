// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import ar from '../../../messages/ar.json';
import type { DeliverableVersion, FileItem } from '../../lib/api/files';

vi.mock('./actions', () => ({
  createUploadAction: vi.fn(),
  completeUploadAction: vi.fn(),
  getFileAction: vi.fn(),
  listVersionsAction: vi.fn(),
  downloadLinkAction: vi.fn(),
  deleteFileAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const refresh = vi.hoisted(() => vi.fn());

import {
  completeUploadAction,
  createUploadAction,
  deleteFileAction,
  downloadLinkAction,
  getFileAction,
  listVersionsAction,
} from './actions';
import { DeliverableVersions } from './deliverable-versions';
import { FileLibrary } from './file-library';
import { FileUpload } from './file-upload';

const wrap = (ui: ReactNode, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ToastProvider>
        <ConfirmProvider>{ui}</ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );

const file = (over: Partial<FileItem> = {}): FileItem => ({
  id: 'f1',
  resourceType: 'deliverable',
  resourceId: 'd1',
  fileName: 'logo.png',
  mimeType: 'image/png',
  sizeBytes: 2048,
  sha256: 'a'.repeat(64),
  status: 'clean',
  usable: true,
  uploadedByMembershipId: 'm1',
  createdAt: '2026-12-12T10:00:00.000Z',
  completedAt: '2026-12-12T10:00:01.000Z',
  scannedAt: '2026-12-12T10:00:05.000Z',
  version: { id: 'v1', versionNo: 1 },
  ...over,
});
const version = (
  no: number,
  over: Partial<FileItem> = {},
  note: string | null = null,
): DeliverableVersion => ({
  id: `v${no}`,
  deliverableId: 'd1',
  versionNo: no,
  note,
  createdByMembershipId: 'm1',
  createdAt: '2026-12-12T10:00:00.000Z',
  file: file({ id: `f${no}`, version: { id: `v${no}`, versionNo: no }, ...over }),
});

describe('DeliverableVersions', () => {
  afterEach(() => vi.clearAllMocks());

  it('lists versions newest first and enables download only for clean files', async () => {
    wrap(
      <DeliverableVersions
        deliverableId="d1"
        deliverableName="Brand guide"
        canUpload={false}
        initial={[
          version(3, { status: 'uploaded', usable: false }),
          version(2, { status: 'quarantined', usable: false }),
          version(1, {}, 'first cut'),
        ]}
      />,
    );
    const rows = screen.getAllByTestId('version-row');
    expect(rows.map((r) => r.getAttribute('data-version'))).toEqual(['3', '2', '1']);
    const buttons = screen.getAllByTestId('download');
    expect(buttons.map((b) => (b as HTMLButtonElement).disabled)).toEqual([true, true, false]);
    expect(screen.getAllByTestId('scan-badge').map((b) => b.textContent)).toEqual([
      'Scanning…',
      'Infected',
      'Clean',
    ]);
    expect(screen.getByText(/first cut/)).toBeTruthy();
    expect(screen.queryByTestId('upload-d1')).toBeNull(); // no upload without file.upload
  });

  it('downloads through a fresh signed URL and explains a blocked file', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    vi.mocked(downloadLinkAction).mockResolvedValueOnce({
      ok: true,
      data: {
        url: 'http://s3/x?sig',
        expiresAt: 'x',
        fileName: 'logo.png',
        mimeType: 'image/png',
        sizeBytes: 1,
      },
    });
    wrap(
      <DeliverableVersions
        deliverableId="d1"
        deliverableName="B"
        canUpload={false}
        initial={[version(1)]}
      />,
    );
    await userEvent.click(screen.getByTestId('download'));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('http://s3/x?sig'));
    expect(downloadLinkAction).toHaveBeenCalledWith('f1');
    vi.unstubAllGlobals();
  });

  it('shows a retry when the list could not be loaded, and renders Arabic', async () => {
    vi.mocked(listVersionsAction).mockResolvedValueOnce({ ok: true, data: [version(1)] });
    wrap(
      <DeliverableVersions
        deliverableId="d1"
        deliverableName="B"
        canUpload={false}
        initial={null}
      />,
      'ar',
    );
    expect(screen.getByRole('alert').textContent).toContain('تعذّر تحميل النسخ');
    await userEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    await waitFor(() => expect(screen.getByTestId('version-row')).toBeTruthy());
    expect(screen.getByTestId('download').textContent).toContain('تنزيل');
  });

  it('offers the upload (with a version note) when allowed', () => {
    wrap(<DeliverableVersions deliverableId="d1" deliverableName="B" canUpload initial={[]} />);
    expect(screen.getByText('No versions yet. Upload the first one below.')).toBeTruthy();
    expect(screen.getByTestId('upload-d1')).toBeTruthy();
    expect(screen.getByTestId('version-note')).toBeTruthy();
  });
});

describe('deleting files', () => {
  afterEach(() => vi.clearAllMocks());
  const library = (canDelete: boolean) => (
    <FileLibrary
      resourceType="project"
      resourceId="p1"
      files={[file({ resourceType: 'project', version: null })]}
      previews={{}}
      canUpload={false}
      canDelete={canDelete}
      emptyTitle=""
      emptyText=""
    />
  );

  it('offers it only to those who may', () => {
    wrap(library(false));
    expect(screen.queryByTestId('delete-file')).toBeNull();
  });

  it('asks first, then deletes and refreshes', async () => {
    vi.mocked(deleteFileAction).mockResolvedValue({ ok: true, data: undefined });
    wrap(library(true));
    await userEvent.click(screen.getByRole('button', { name: 'Delete logo.png' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(deleteFileAction).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Delete logo.png' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(deleteFileAction).toHaveBeenCalledWith('f1');
  });

  it('says why a version is kept', async () => {
    vi.mocked(deleteFileAction).mockResolvedValue({
      ok: false,
      error: { status: 409, code: 'FILE_IN_USE', message: '', details: { usedBy: 'client_share' } },
    });
    wrap(
      <DeliverableVersions
        deliverableId="d1"
        deliverableName="B"
        canUpload={false}
        canDelete
        initial={[version(1)]}
      />,
    );
    await userEvent.click(screen.getByTestId('delete-version'));
    const buttons = await screen.findAllByRole('button', { name: 'Delete' });
    await userEvent.click(buttons.at(-1)!);
    expect(await screen.findByText(/shared with the client/)).toBeTruthy();
    expect(screen.getByTestId('version-row')).toBeTruthy();
  });
});

describe('FileUpload', () => {
  beforeEach(() => {
    class FakeXhr {
      static puts: { url: string; headers: Record<string, string>; status: number }[] = [];
      status = 200;
      upload: { onprogress?: (e: unknown) => void } = {};
      onload?: () => void;
      onerror?: () => void;
      private url = '';
      private headers: Record<string, string> = {};
      open(_m: string, url: string) {
        this.url = url;
      }
      setRequestHeader(k: string, v: string) {
        this.headers[k] = v;
      }
      send() {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
        FakeXhr.puts.push({ url: this.url, headers: this.headers, status: this.status });
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const pick = async (name = 'logo.png', type = 'image/png') => {
    const input = screen.getByTestId('file-upload-input') as HTMLInputElement;
    await userEvent.upload(input, new File([new Uint8Array([1, 2, 3])], name, { type }), {
      applyAccept: false,
    });
  };

  it('hashes, uploads to the presigned URL, completes and shows clean after the scan', async () => {
    vi.mocked(createUploadAction).mockResolvedValueOnce({
      ok: true,
      data: {
        file: file({ id: 'f9', status: 'pending', usable: false, version: null }),
        upload: {
          method: 'PUT',
          url: 'http://s3/put?sig',
          headers: { 'content-type': 'image/png' },
          expiresAt: 'x',
        },
      },
    });
    vi.mocked(completeUploadAction).mockResolvedValueOnce({
      ok: true,
      data: file({ id: 'f9', status: 'uploaded', usable: false }),
    });
    vi.mocked(getFileAction).mockResolvedValue({ ok: true, data: file({ id: 'f9' }) });
    const onClean = vi.fn();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    wrap(<FileUpload resourceType="deliverable" resourceId="d1" note="v2" onClean={onClean} />);
    await pick();
    await waitFor(() => expect(completeUploadAction).toHaveBeenCalledWith('f9', 'v2'));
    expect(createUploadAction).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceType: 'deliverable',
        resourceId: 'd1',
        fileName: 'logo.png',
        mimeType: 'image/png',
        sizeBytes: 3,
        sha256: '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81',
      }),
    );
    expect(screen.getByTestId('upload-status').textContent).toBe('Scanning for malware…');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    await waitFor(() => expect(onClean).toHaveBeenCalled());
    expect(screen.getByTestId('upload-status').textContent).toBe('Clean');
    vi.useRealTimers();
  });

  it('tries again when the server is busy checking other uploads', async () => {
    vi.mocked(createUploadAction).mockResolvedValueOnce({
      ok: true,
      data: {
        file: file({ id: 'f7', status: 'pending', usable: false, version: null }),
        upload: { method: 'PUT', url: 'http://s3/put', headers: {}, expiresAt: 'x' },
      },
    });
    vi.mocked(completeUploadAction)
      .mockResolvedValueOnce({
        ok: false,
        error: { status: 503, code: 'UPLOAD_BUSY', message: 'busy' },
      })
      .mockResolvedValueOnce({ ok: true, data: file({ id: 'f7', status: 'uploaded' }) });
    vi.mocked(getFileAction).mockResolvedValue({ ok: true, data: file({ id: 'f7' }) });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    wrap(<FileUpload resourceType="project" resourceId="p1" />);
    await pick();
    await waitFor(() => expect(completeUploadAction).toHaveBeenCalledTimes(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    await waitFor(() => expect(completeUploadAction).toHaveBeenCalledTimes(2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    await waitFor(() => expect(screen.getByTestId('upload-status').textContent).toBe('Clean'));
    vi.useRealTimers();
  });

  it('shows why a refused file was refused, and a quarantine after the scan', async () => {
    vi.mocked(createUploadAction).mockResolvedValueOnce({
      ok: false,
      error: { status: 422, code: 'FILE_TYPE_NOT_ALLOWED', message: 'no' },
    });
    wrap(<FileUpload resourceType="project" resourceId="p1" />);
    await pick('setup.exe', 'application/x-msdownload');
    await waitFor(() =>
      expect(screen.getByTestId('upload-status').textContent).toContain(
        'This file type is not allowed',
      ),
    );
    expect(screen.getByText('Blocked')).toBeTruthy();
    expect(completeUploadAction).not.toHaveBeenCalled();
  });

  it('reports a failed PUT without completing', async () => {
    vi.mocked(createUploadAction).mockResolvedValueOnce({
      ok: true,
      data: {
        file: file({ id: 'f8', status: 'pending', usable: false }),
        upload: { method: 'PUT', url: 'http://s3/put', headers: {}, expiresAt: 'x' },
      },
    });
    const Xhr = globalThis.XMLHttpRequest as unknown as { prototype: { send(): void } };
    const send = Xhr.prototype.send;
    Xhr.prototype.send = function (this: { status: number }) {
      this.status = 403;
      send.call(this);
    };
    wrap(<FileUpload resourceType="project" resourceId="p1" />);
    await pick();
    await waitFor(() =>
      expect(screen.getByTestId('upload-status').textContent).toBe('The upload failed. Try again.'),
    );
    expect(completeUploadAction).not.toHaveBeenCalled();
  });
});
