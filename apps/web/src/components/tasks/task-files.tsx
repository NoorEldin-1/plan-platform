'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import { Badge, Button, Card, Icon, useToast } from '@plan/ui';
import { listTaskFilesAction } from '../../app/(shell)/tasks/workflow-actions';
import type { FileItem } from '../../lib/api/files';
import { useFormat } from '../../lib/use-format';
import { downloadLinkAction } from '../files/actions';
import { FileUpload } from '../files/file-upload';
import '../files/files.css';

export interface TaskFilesProps {
  taskId: string;
  /** Server-rendered list; `null` when it could not be loaded. */
  initial: FileItem[] | null;
  canUpload: boolean;
}

function statusTone(s: FileItem['status']): 'green' | 'amber' | 'red' | 'gray' {
  return s === 'clean' ? 'green' : s === 'quarantined' || s === 'rejected' ? 'red' : 'amber';
}

/**
 * The files attached to a task (newest first): scan state, a download enabled only for clean files, and an upload.
 * These are also the files a submission can freeze, so attaching them here is the first step of handing work in.
 */
export function TaskFiles({ taskId, initial, canUpload }: TaskFilesProps) {
  const t = useTranslations('tasks.files');
  const tf = useTranslations('files');
  const f = useFormat();
  const toast = useToast();
  const [files, setFiles] = useState<FileItem[] | null>(initial);
  const [failed, setFailed] = useState(initial === null);

  const reload = useCallback(async () => {
    const res = await listTaskFilesAction(taskId);
    if (res.ok) {
      setFiles(res.data);
      setFailed(false);
    } else setFailed(true);
  }, [taskId]);

  const download = async (file: FileItem) => {
    const res = await downloadLinkAction(file.id);
    if (!res.ok) {
      toast(
        tf(res.error.code === 'FILE_NOT_AVAILABLE' ? 'errors.notAvailable' : 'errors.network'),
        {
          tone: 'amber',
          icon: 'lock',
        },
      );
      return;
    }
    window.location.assign(res.data.url);
  };

  const sorted = files ? [...files].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : null;

  return (
    <Card className="fl-card" data-testid="task-files">
      <div className="card-head">
        <div>
          <h2 className="h3">{t('title')}</h2>
          <div className="sub">{t('sub')}</div>
        </div>
        {sorted && sorted.length > 0 ? <Badge tone="dark">{f.num(sorted.length)}</Badge> : null}
      </div>
      {failed ? (
        <p className="muted" role="alert">
          {t('loadFailed')}{' '}
          <Button size="sm" onClick={() => void reload()}>
            {tf('retry')}
          </Button>
        </p>
      ) : sorted && sorted.length > 0 ? (
        <ul className="fl-versions" aria-label={t('title')} data-testid="task-file-list">
          {sorted.map((file) => (
            <li key={file.id} data-testid="task-file-row">
              <span className="fl-dot" aria-hidden="true" />
              <div className="fl-main">
                <div className="row between">
                  <b dir="auto">{file.fileName}</b>
                  <span className="muted fl-sub">{f.dateLong(file.createdAt)}</span>
                </div>
                <div className="fl-sub muted">
                  {f.num(Math.max(1, Math.round(file.sizeBytes / 1024)))} KB
                </div>
                <div className="row gap-sm fl-actions">
                  <Badge tone={statusTone(file.status)} data-testid="scan-badge">
                    {tf(`status.${file.status}`)}
                  </Badge>
                  <Button
                    size="sm"
                    disabled={!file.usable}
                    aria-disabled={!file.usable}
                    title={file.usable ? undefined : tf('downloadBlocked')}
                    onClick={() => void download(file)}
                    data-testid="download"
                  >
                    <Icon name="download" size={14} /> {tf('download')}
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{t('none')}</p>
      )}
      {canUpload ? (
        <FileUpload
          resourceType="task"
          resourceId={taskId}
          onUploaded={() => void reload()}
          onClean={() => void reload()}
          testId="task-file-upload"
        />
      ) : null}
    </Card>
  );
}
