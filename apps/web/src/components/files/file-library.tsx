'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button, EmptyState, Icon, useToast } from '@plan/ui';
import type { FileItem } from '../../lib/api/files';
import { useFormat } from '../../lib/use-format';
import { downloadLinkAction } from './actions';
import { FileUpload } from './file-upload';
import { useDeleteFile } from './use-delete-file';
import { fileKind, KINDS, type FileKind } from './file-kind';

/**
 * The files of one place (a project, its Studio): upload, filter by kind, preview images and download. `previews`
 * holds short-lived signed URLs the server prepared for the clean images.
 */
export function FileLibrary({
  resourceType,
  resourceId,
  files,
  previews,
  canUpload,
  canDelete = false,
  emptyTitle,
  emptyText,
}: {
  resourceType: string;
  resourceId: string;
  files: FileItem[];
  previews: Record<string, string>;
  canUpload: boolean;
  canDelete?: boolean;
  emptyTitle: string;
  emptyText: string;
}) {
  const t = useTranslations('fileLibrary');
  const ts = useTranslations('files.status');
  const f = useFormat();
  const router = useRouter();
  const toast = useToast();
  const [kind, setKind] = useState<FileKind | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const { remove, deletingId } = useDeleteFile(() => router.refresh());
  const counts = new Map<FileKind, number>();
  for (const x of files) counts.set(fileKind(x), (counts.get(fileKind(x)) ?? 0) + 1);
  // The last file of a kind may be gone: its filter goes with it.
  const active = kind && counts.has(kind) ? kind : null;
  const shown = active ? files.filter((x) => fileKind(x) === active) : files;

  const download = async (file: FileItem) => {
    const res = await downloadLinkAction(file.id);
    if (res.ok) window.location.assign(res.data.url);
    else toast(t('downloadFailed'), { tone: 'red', icon: 'alert' });
  };

  return (
    <div className="fl-library" data-testid="file-library">
      {canUpload ? (
        <FileUpload
          resourceType={resourceType}
          resourceId={resourceId}
          onUploaded={() => router.refresh()}
          onClean={() => router.refresh()}
          testId="library-upload"
        />
      ) : null}
      {files.length === 0 ? (
        <EmptyState icon="image" title={emptyTitle} description={emptyText} />
      ) : (
        <>
          <div className="row wrap gap-sm" role="group" aria-label={t('filter')}>
            <button
              type="button"
              className="chip"
              aria-pressed={active === null}
              onClick={() => setKind(null)}
            >
              {t('all')} {f.num(files.length)}
            </button>
            {KINDS.filter((k) => counts.has(k)).map((k) => (
              <button
                key={k}
                type="button"
                className="chip"
                aria-pressed={active === k}
                onClick={() => setKind(k)}
              >
                {t(`kind.${k}`)} {f.num(counts.get(k) ?? 0)}
              </button>
            ))}
          </div>
          <ul className="fl-grid">
            {shown.map((x) => {
              const src = broken.has(x.id) ? undefined : previews[x.id];
              return (
                <li key={x.id} className="fl-tile" data-testid="library-file">
                  <div className="fl-thumb">
                    {src ? (
                      // Signed object-store URLs change on every render: the image optimizer cannot cache them.
                      <img
                        src={src}
                        alt={x.fileName}
                        loading="lazy"
                        onError={() => setBroken((cur) => new Set(cur).add(x.id))}
                      />
                    ) : (
                      <Icon name={fileKind(x) === 'image' ? 'image' : 'file'} size={28} />
                    )}
                  </div>
                  <div className="fl-meta">
                    <b title={x.fileName}>{x.fileName}</b>
                    <span className="muted">{f.dateLong(x.createdAt)}</span>
                  </div>
                  <div className="fl-tile-actions">
                    {x.usable ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        icon="download"
                        aria-label={t('download', { name: x.fileName })}
                        onClick={() => void download(x)}
                      />
                    ) : (
                      <Badge tone={x.status === 'uploaded' ? 'amber' : 'red'}>{ts(x.status)}</Badge>
                    )}
                    {canDelete ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        icon="trash"
                        aria-label={t('delete', { name: x.fileName })}
                        loading={deletingId === x.id}
                        onClick={() => void remove(x)}
                        data-testid="delete-file"
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
