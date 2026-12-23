'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Icon, cx, type IconName } from '@plan/ui';
import type { ChatAttachmentDto } from '@plan/validation';
import { intlLocaleOf, type Locale } from '../../i18n/config';
import type { DraftFile } from '../../lib/chat/store';
import { useSession } from '../../lib/session-context';
import { useStore } from './use-chat';

/** Pictures up to this size are shown in the conversation; bigger ones are a file to open. */
const PREVIEW_MAX = 10 * 1024 * 1024;
const PREVIEW = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const PLAYS = /^(video|audio)\//;
const isPicture = (f: ChatAttachmentDto): boolean =>
  f.status === 'ready' && PREVIEW.has(f.mimeType) && f.sizeBytes <= PREVIEW_MAX;
const PictureViewer = lazy(() => import('./picture-viewer'));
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
  const [viewed, setViewed] = useState<string | null>(null);
  if (!files.length) return null;
  const pictures = files.filter(isPicture);
  return (
    <>
      <ul className="ch-files">
        {files.map((f) => (
          <li key={f.id}>
            <Attachment file={f} onView={setViewed} />
          </li>
        ))}
      </ul>
      {viewed && pictures.length ? (
        <Suspense fallback={null}>
          <PictureViewer pictures={pictures} first={viewed} onClose={() => setViewed(null)} />
        </Suspense>
      ) : null}
    </>
  );
}

function Attachment({ file: f, onView }: { file: ChatAttachmentDto; onView(id: string): void }) {
  const t = useTranslations('chat.file');
  const href = useFileHref();
  const [broken, setBroken] = useState(false);
  if (broken || f.status === 'blocked')
    return <FileCard file={f} note={f.status === 'blocked' ? t('blocked') : undefined} />;
  // The place of the picture is kept while it is checked, so nothing jumps when it arrives.
  if (f.status === 'scanning')
    return PREVIEW.has(f.mimeType) && f.sizeBytes <= PREVIEW_MAX ? (
      <span className="ch-image is-waiting" title={f.name} data-testid="chat-file">
        <Icon name="image" size={22} />
        <small>{t('scanning')}</small>
      </span>
    ) : (
      <FileCard file={f} note={t('scanning')} />
    );
  if (isPicture(f))
    return (
      <a
        className="ch-image"
        href={href(f.id)}
        target="_blank"
        rel="noopener noreferrer"
        title={f.name}
        data-testid="chat-file"
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey) return;
          e.preventDefault();
          onView(f.id);
        }}
      >
        {/* The address changes behind the redirect, so the image optimizer has nothing to cache. */}
        <img src={href(f.id)} alt={f.name} loading="lazy" onError={() => setBroken(true)} />
      </a>
    );
  if (PLAYS.test(f.mimeType)) {
    const video = f.mimeType.startsWith('video/');
    return (
      <div className={cx('ch-media', video && 'is-video')}>
        {/* A format this browser cannot play becomes a file to download. */}
        {video ? (
          <video
            controls
            playsInline
            preload="metadata"
            src={href(f.id)}
            aria-label={f.name}
            onError={() => setBroken(true)}
          />
        ) : (
          <audio
            controls
            preload="metadata"
            src={href(f.id)}
            aria-label={f.name}
            onError={() => setBroken(true)}
          />
        )}
        <FileCard file={f} />
      </div>
    );
  }
  return <FileCard file={f} />;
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
      <FileBadge name={f.name} mimeType={f.mimeType} blocked={f.status === 'blocked'} />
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
      download={f.name}
      title={f.name}
      data-testid="chat-file"
    >
      {inner}
      <Icon name="download" size={16} className="ch-file-get" />
    </a>
  ) : (
    <span
      className={cx('ch-file', f.status === 'blocked' && 'is-blocked')}
      title={f.name}
      data-testid="chat-file"
    >
      {inner}
    </span>
  );
}

const FAMILIES: [string, RegExp][] = [
  ['pdf', /^pdf$/],
  ['doc', /^(docx?|odt|rtf)$/],
  ['sheet', /^(xlsx?|ods|csv)$/],
  ['slides', /^(pptx?|odp)$/],
];

/** What kind of file it is, at a glance: its ending, in the colour people know from such documents. */
function FileBadge({
  name,
  mimeType,
  blocked = false,
}: {
  name: string;
  mimeType: string;
  blocked?: boolean;
}) {
  const ending = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase();
  const kind = /^(image|video|audio)\//.exec(mimeType)?.[1];
  const icon: IconName | null = blocked
    ? 'ban'
    : kind === 'image'
      ? 'image'
      : kind === 'video'
        ? 'video'
        : kind === 'audio'
          ? 'play'
          : ending
            ? null
            : 'file';
  return (
    <span
      className="ch-file-icon"
      data-kind={
        (!blocked && ending && FAMILIES.find(([, is]) => is.test(ending))?.[0]) || undefined
      }
      aria-hidden="true"
    >
      {icon ? <Icon name={icon} size={18} /> : ending}
    </span>
  );
}

/** The files chosen for the message that is being written. */
export function DraftFiles({
  files,
  onRemove,
  onAgain,
}: {
  files: readonly DraftFile[];
  onRemove(key: string): void;
  onAgain(key: string): void;
}) {
  const t = useTranslations('chat.file');
  const te = useTranslations('files.errors');
  const size = useFileSize();
  if (!files.length) return null;
  return (
    <ul className="ch-drafts" data-testid="chat-draft-files">
      {files.map((f) => (
        <li key={f.key} className={cx('ch-file', f.error && 'is-blocked')} title={f.name}>
          {f.preview && !f.error ? (
            <img className="ch-file-icon" src={f.preview} alt="" />
          ) : (
            <FileBadge name={f.name} mimeType={f.mimeType} blocked={f.error !== null} />
          )}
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
          {f.error === 'network' ? (
            <button
              type="button"
              aria-label={t('again', { name: f.name })}
              title={t('again', { name: f.name })}
              onClick={() => onAgain(f.key)}
            >
              <Icon name="refresh" size={15} />
            </button>
          ) : null}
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
