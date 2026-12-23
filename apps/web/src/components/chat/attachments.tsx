'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { Icon, cx } from '@plan/ui';
import type { ChatAttachmentDto } from '@plan/validation';
import { intlLocaleOf, type Locale } from '../../i18n/config';
import type { DraftFile } from '../../lib/chat/store';
import { useSession } from '../../lib/session-context';
import { useStore } from './use-chat';

/** Pictures up to this size are shown in the conversation; bigger ones are a file to open. */
const PREVIEW_MAX = 10 * 1024 * 1024;
const PREVIEW = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** Without a push about the end of the scan the message is read again a few times. */
const ASK_EVERY_MS = 6000;
const ASK_TIMES = 20;

export function useFileSize(): (bytes: number) => string {
  const loc = intlLocaleOf(useLocale() as Locale);
  return useMemo(() => {
    const unit = (u: string) =>
      new Intl.NumberFormat(loc, { style: 'unit', unit: u, maximumFractionDigits: 1 });
    const kb = unit('kilobyte');
    const mb = unit('megabyte');
    return (b) => (b < 1024 * 1024 ? kb.format(Math.max(0.1, b / 1024)) : mb.format(b / 1048576));
  }, [loc]);
}

export const useFileHref = (): ((id: string) => string) => {
  const { organization } = useSession();
  return (id) => `/rt/file/${id}?org=${organization.id}`;
};

/** The files of one message: pictures as pictures, the rest as cards. */
export function Attachments({
  files,
  message,
}: {
  files: readonly ChatAttachmentDto[];
  /** Set for a stored message: its scans are followed. */
  message?: { id: string; channelId: string };
}) {
  const store = useStore();
  const waiting = message !== undefined && files.some((f) => f.status === 'scanning');
  const id = message?.id;
  const channelId = message?.channelId;
  useEffect(() => {
    if (!waiting || !id || !channelId) return;
    let left = ASK_TIMES;
    const timer = setInterval(() => {
      if (left-- <= 0) clearInterval(timer);
      else void store.refresh(channelId, id);
    }, ASK_EVERY_MS);
    return () => clearInterval(timer);
  }, [waiting, id, channelId, store]);
  if (!files.length) return null;
  return (
    <ul className="ch-files">
      {files.map((f) => (
        <li key={f.id}>
          <Attachment file={f} />
        </li>
      ))}
    </ul>
  );
}

function Attachment({ file: f }: { file: ChatAttachmentDto }) {
  const t = useTranslations('chat.file');
  const href = useFileHref();
  const [broken, setBroken] = useState(false);
  if (f.status === 'ready' && PREVIEW.has(f.mimeType) && f.sizeBytes <= PREVIEW_MAX && !broken)
    return (
      <a
        className="ch-image"
        href={href(f.id)}
        target="_blank"
        rel="noopener noreferrer"
        title={f.name}
        data-testid="chat-file"
      >
        {/* The address changes behind the redirect, so the image optimizer has nothing to cache. */}
        <img src={href(f.id)} alt={f.name} loading="lazy" onError={() => setBroken(true)} />
      </a>
    );
  return <FileCard file={f} note={f.status === 'ready' ? undefined : t(f.status)} />;
}

export function FileCard({
  file: f,
  note,
}: {
  file: ChatAttachmentDto;
  note?: string | undefined;
}) {
  const size = useFileSize();
  const href = useFileHref();
  const inner = (
    <>
      <span className="ch-file-icon">
        <Icon
          name={f.status === 'blocked' ? 'ban' : PREVIEW.has(f.mimeType) ? 'image' : 'file'}
          size={18}
        />
      </span>
      <span className="ch-file-text">
        <bdi>{f.name}</bdi>
        <small>{note ?? size(f.sizeBytes)}</small>
      </span>
    </>
  );
  return f.status === 'ready' ? (
    <a
      className="ch-file"
      href={href(f.id)}
      target="_blank"
      rel="noopener noreferrer"
      title={f.name}
      data-testid="chat-file"
    >
      {inner}
    </a>
  ) : (
    <span className={cx('ch-file', f.status === 'blocked' && 'is-blocked')} data-testid="chat-file">
      {inner}
    </span>
  );
}

/** The files chosen for the message that is being written. */
export function DraftFiles({
  files,
  onRemove,
}: {
  files: readonly DraftFile[];
  onRemove(key: string): void;
}) {
  const t = useTranslations('chat.file');
  const te = useTranslations('files.errors');
  const size = useFileSize();
  if (!files.length) return null;
  return (
    <ul className="ch-drafts" data-testid="chat-draft-files">
      {files.map((f) => (
        <li key={f.key} className={cx('ch-file', f.error && 'is-blocked')}>
          <span className="ch-file-icon">
            <Icon name={f.error ? 'alert' : PREVIEW.has(f.mimeType) ? 'image' : 'file'} size={18} />
          </span>
          <span className="ch-file-text">
            <bdi>{f.name}</bdi>
            <small role={f.error ? 'alert' : undefined}>
              {f.error
                ? te(f.error as 'network')
                : f.id
                  ? size(f.sizeBytes)
                  : t('uploading', { percent: f.pct / 100 })}
            </small>
          </span>
          <button
            type="button"
            aria-label={t('remove', { name: f.name })}
            title={t('remove', { name: f.name })}
            onClick={() => onRemove(f.key)}
          >
            <Icon name="x" size={15} />
          </button>
          {f.id || f.error ? null : (
            <i className="ch-file-bar" style={{ transform: `scaleX(${f.pct / 100})` }} />
          )}
        </li>
      ))}
    </ul>
  );
}
