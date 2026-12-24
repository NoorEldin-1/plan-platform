'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import { Badge, Button, Card, Icon, useToast } from '@plan/ui';
import type { DeliverableVersion, FileItem } from '../../lib/api/files';
import { useFormat } from '../../lib/use-format';
import { downloadLinkAction, listVersionsAction } from './actions';
import { FileUpload } from './file-upload';
import { useDeleteFile } from './use-delete-file';

export interface DeliverableVersionsProps {
  deliverableId: string;
  deliverableName: string;
  /** Server-rendered list (newest first); `null` when it could not be loaded. */
  initial: DeliverableVersion[] | null;
  canUpload: boolean;
  canDelete?: boolean;
}

function statusTone(s: FileItem['status']): 'green' | 'amber' | 'red' | 'gray' {
  return s === 'clean' ? 'green' : s === 'quarantined' || s === 'rejected' ? 'red' : 'amber';
}

/**
 * The versions of one deliverable (newest first) with the scan state of each, a download button that is enabled
 * only for clean files, and an upload that creates the next version.
 */
export function DeliverableVersions({
  deliverableId,
  deliverableName,
  initial,
  canUpload,
  canDelete = false,
}: DeliverableVersionsProps) {
  const t = useTranslations('files');
  const f = useFormat();
  const toast = useToast();
  const [versions, setVersions] = useState<DeliverableVersion[] | null>(initial);
  const [failed, setFailed] = useState(initial === null);
  const [note, setNote] = useState('');

  const reload = useCallback(async () => {
    const res = await listVersionsAction(deliverableId);
    if (res.ok) {
      setVersions(res.data);
      setFailed(false);
    } else setFailed(true);
  }, [deliverableId]);

  const { remove, deletingId } = useDeleteFile(() => void reload());

  const download = async (file: FileItem) => {
    const res = await downloadLinkAction(file.id);
    if (!res.ok) {
      toast(t(res.error.code === 'FILE_NOT_AVAILABLE' ? 'errors.notAvailable' : 'errors.network'), {
        tone: 'amber',
        icon: 'lock',
      });
      return;
    }
    // A short-lived signed URL: navigate (it answers with Content-Disposition: attachment).
    window.location.assign(res.data.url);
  };

  return (
    <Card className="fl-card" data-testid="deliverable-versions" data-deliverable={deliverableId}>
      <div className="card-head">
        <div>
          <h3 className="h3">{deliverableName}</h3>
          <div className="sub">{t('versionsSub')}</div>
        </div>
        {versions && versions.length > 0 ? (
          <Badge tone="dark">{t('current', { v: f.num(versions[0]?.versionNo ?? 1) })}</Badge>
        ) : null}
      </div>

      {failed ? (
        <p className="muted" role="alert">
          {t('loadFailed')}{' '}
          <Button size="sm" onClick={() => void reload()}>
            {t('retry')}
          </Button>
        </p>
      ) : versions && versions.length > 0 ? (
        <ol className="fl-versions" aria-label={t('versionHistory')} data-testid="version-list">
          {versions.map((v, i) => (
            <li key={v.id} data-testid="version-row" data-version={v.versionNo}>
              <span className={`fl-dot${i === 0 ? ' is-cur' : ''}`} aria-hidden="true" />
              <div className="fl-main">
                <div className="row between">
                  <b>
                    v{f.num(v.versionNo)}
                    {i === 0 ? ` · ${t('currentWord')}` : ''}
                  </b>
                  <span className="muted fl-sub">{f.dateLong(v.createdAt)}</span>
                </div>
                <div className="fl-sub muted">
                  <span dir="auto">{v.file.fileName}</span> ·{' '}
                  {f.num(Math.round(v.file.sizeBytes / 1024))} KB
                  {v.note ? ` · ${v.note}` : ''}
                </div>
                <div className="row gap-sm fl-actions">
                  <Badge tone={statusTone(v.file.status)} data-testid="scan-badge">
                    {t(`status.${v.file.status}`)}
                  </Badge>
                  <Button
                    size="sm"
                    disabled={!v.file.usable}
                    aria-disabled={!v.file.usable}
                    title={v.file.usable ? undefined : t('downloadBlocked')}
                    onClick={() => void download(v.file)}
                    data-testid="download"
                  >
                    <Icon name="download" size={14} /> {t('download')}
                  </Button>
                  {canDelete ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="trash"
                      loading={deletingId === v.file.id}
                      onClick={() => void remove(v.file)}
                      data-testid="delete-version"
                    >
                      {t('delete.confirm')}
                    </Button>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">{t('noVersions')}</p>
      )}

      {canUpload ? (
        <div className="fl-new">
          <label className="label" htmlFor={`fl-note-${deliverableId}`}>
            {t('noteLabel')}
          </label>
          <input
            id={`fl-note-${deliverableId}`}
            className="input"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            data-testid="version-note"
          />
          <FileUpload
            resourceType="deliverable"
            resourceId={deliverableId}
            note={note.trim() || undefined}
            label={t('dropVersion')}
            testId={`upload-${deliverableId}`}
            onUploaded={() => void reload()}
            onClean={() => void reload()}
          />
        </div>
      ) : null}
    </Card>
  );
}
