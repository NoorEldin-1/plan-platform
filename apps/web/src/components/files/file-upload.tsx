'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Badge, Icon, Progress } from '@plan/ui';
import { sha256Hex, uploadErrorKind, type FileItem } from '../../lib/api/files';
import { useFormat } from '../../lib/use-format';
import { completeUploadAction, createUploadAction, getFileAction } from './actions';

type Phase = 'hashing' | 'uploading' | 'scanning' | 'clean' | 'error';
interface Entry {
  key: number;
  name: string;
  size: number;
  phase: Phase;
  pct: number;
  /** i18n key under `files.errors.*` when phase is `error`. */
  error?: string;
  file?: FileItem;
}

const POLL_MS = 1500;
const POLL_MAX = 80;

/** Sends the bytes to the presigned URL (XHR: `fetch` has no upload progress). Resolves with the HTTP status. */
function putWithProgress(
  upload: { url: string; headers: Record<string, string> },
  body: Blob,
  onProgress: (pct: number) => void,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', upload.url);
    for (const [k, v] of Object.entries(upload.headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => resolve(xhr.status);
    xhr.onerror = () => reject(new Error('network'));
    xhr.send(body);
  });
}

export interface FileUploadProps {
  resourceType: string;
  resourceId: string;
  /** Free-text note stored with a new deliverable version. */
  note?: string;
  /** Called once a file is clean (usable). */
  onClean?: (file: FileItem) => void;
  /** Called as soon as the upload was accepted (before the scan finishes). */
  onUploaded?: (file: FileItem) => void;
  /** Visible label of the drop zone (defaults to the generic one). */
  label?: string;
  testId?: string;
}

/**
 * Drag-and-drop / browse upload (reference `x-upload`): hash -> intent -> PUT to the object store -> complete ->
 * "scanning" until the scan worker reports clean or quarantined. The server decides everything that matters
 * (type, size, content, scan); this component only reports what it said.
 */
export function FileUpload({
  resourceType,
  resourceId,
  note,
  onClean,
  onUploaded,
  label,
  testId = 'file-upload',
}: FileUploadProps) {
  const t = useTranslations('files');
  const f = useFormat();
  const inputRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [drag, setDrag] = useState(false);
  const keyRef = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const patch = useCallback((key: number, p: Partial<Entry>) => {
    if (!mounted.current) return;
    setEntries((all) => all.map((e) => (e.key === key ? { ...e, ...p } : e)));
  }, []);

  const run = useCallback(
    async (key: number, file: File) => {
      try {
        const sha256 = await sha256Hex(await file.arrayBuffer());
        const created = await createUploadAction({
          resourceType,
          resourceId,
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
          sha256,
        });
        if (!created.ok)
          return patch(key, { phase: 'error', error: uploadErrorKind(created.error.code) });
        const { upload, file: pending } = created.data;
        patch(key, { phase: 'uploading', pct: 0 });
        const status = await putWithProgress(upload, file, (pct) => patch(key, { pct }));
        if (status < 200 || status >= 300) return patch(key, { phase: 'error', error: 'network' });
        const done = await completeUploadAction(pending.id, note);
        if (!done.ok)
          return patch(key, { phase: 'error', error: uploadErrorKind(done.error.code) });
        patch(key, { phase: 'scanning', file: done.data });
        onUploaded?.(done.data);
        for (let i = 0; i < POLL_MAX && mounted.current; i++) {
          await new Promise((r) => setTimeout(r, POLL_MS));
          const cur = await getFileAction(pending.id);
          if (!cur.ok) continue;
          if (cur.data.status === 'clean') {
            patch(key, { phase: 'clean', file: cur.data });
            onClean?.(cur.data);
            return;
          }
          if (cur.data.status === 'quarantined' || cur.data.status === 'rejected')
            return patch(key, { phase: 'error', error: 'quarantined', file: cur.data });
        }
        // still scanning after the polling window: the file stays unusable until the scan finishes
      } catch {
        patch(key, { phase: 'error', error: 'network' });
      }
    },
    [resourceType, resourceId, note, onClean, onUploaded, patch],
  );

  const add = useCallback(
    (list: FileList | File[]) => {
      for (const file of Array.from(list).slice(0, 20)) {
        const key = ++keyRef.current;
        setEntries((all) => [
          ...all,
          { key, name: file.name, size: file.size, phase: 'hashing', pct: 0 },
        ]);
        void run(key, file);
      }
    },
    [run],
  );

  const sizeText = (b: number) =>
    b >= 1048576
      ? `${f.num(Math.round((b / 1048576) * 10) / 10)} MB`
      : b >= 1024
        ? `${f.num(Math.round(b / 1024))} KB`
        : `${f.num(b)} B`;

  return (
    <div className="x-upload" data-testid={testId}>
      <div
        className={`x-drop${drag ? ' is-drag' : ''}`}
        role="button"
        tabIndex={0}
        aria-describedby={hintId}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setDrag(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          add(e.dataTransfer.files);
        }}
      >
        <span className="x-drop-ico" aria-hidden="true">
          <Icon name="upload" size={20} />
        </span>
        <span className="x-drop-t">
          <b>{label ?? t('drop')}</b> {t('or')} <u>{t('browse')}</u>
        </span>
        <span className="x-drop-h" id={hintId}>
          {t('hint')}
        </span>
      </div>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid={`${testId}-input`}
        onChange={(e) => {
          if (e.target.files) add(e.target.files);
          e.target.value = '';
        }}
      />
      <ul className="x-files" aria-live="polite" aria-label={t('selected')}>
        {entries.map((e) => (
          <li className="x-file" key={e.key} data-state={e.phase} data-testid="upload-entry">
            <span className="x-file-ico" aria-hidden="true">
              <Icon name="file" size={18} />
            </span>
            <span className="x-file-main">
              <span className="x-file-n">{e.name}</span>
              <span className="x-file-m">
                <span className="num">{sizeText(e.size)}</span> ·{' '}
                {e.phase === 'scanning' ? (
                  <span className="spin x-spin" aria-hidden="true" />
                ) : null}
                <span className="x-file-st" data-testid="upload-status">
                  {e.phase === 'error'
                    ? t(`errors.${e.error ?? 'network'}`)
                    : e.phase === 'uploading'
                      ? t('uploading', { pct: f.num(e.pct) })
                      : t(`phase.${e.phase}`)}
                </span>
              </span>
              {e.phase === 'uploading' ? (
                <Progress brand value={e.pct / 100} label={e.name} className="x-file-p" />
              ) : null}
            </span>
            {e.phase === 'clean' ? (
              <Badge tone="green">
                <Icon name="shield" size={11} />
                {t('clean')}
              </Badge>
            ) : e.phase === 'error' ? (
              <Badge tone="red">{t('blocked')}</Badge>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
