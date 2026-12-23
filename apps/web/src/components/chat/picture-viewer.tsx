'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button, Icon, Modal } from '@plan/ui';
import type { ChatAttachmentDto } from '@plan/validation';
import { useFileHref } from './attachments';

/** The pictures of one message over the page: the arrow keys go through them, Escape closes. */
export default function PictureViewer({
  pictures,
  first,
  onClose,
}: {
  pictures: readonly ChatAttachmentDto[];
  first: string;
  onClose(): void;
}) {
  const t = useTranslations('chat');
  const href = useFileHref();
  const [at, setAt] = useState(() =>
    Math.max(
      0,
      pictures.findIndex((p) => p.id === first),
    ),
  );
  const count = pictures.length;
  const shown = pictures[Math.min(at, count - 1)];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const rtl = document.documentElement.dir === 'rtl';
      const step = (e.key === 'ArrowRight') === rtl ? -1 : 1;
      setAt((i) => Math.min(count - 1, Math.max(0, i + step)));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [count]);
  // The message was deleted, or its file was blocked, while it was open.
  if (!shown) return null;
  return (
    <Modal
      open
      title={shown.name}
      closeLabel={t('close')}
      className="ch-viewer"
      onClose={onClose}
      footer={
        <>
          {count > 1 ? (
            <div className="ch-viewer-nav">
              <Button
                variant="ghost"
                iconOnly
                aria-label={t('file.previous')}
                title={t('file.previous')}
                disabled={at === 0}
                onClick={() => setAt((i) => i - 1)}
              >
                <Icon name="chevLeft" size={18} flip />
              </Button>
              <span aria-live="polite">{t('file.position', { at: at + 1, count })}</span>
              <Button
                variant="ghost"
                iconOnly
                aria-label={t('file.next')}
                title={t('file.next')}
                disabled={at === count - 1}
                onClick={() => setAt((i) => i + 1)}
              >
                <Icon name="chevRight" size={18} flip />
              </Button>
            </div>
          ) : null}
          <a className="btn" href={href(shown.id)} download={shown.name}>
            <Icon name="download" size={16} />
            {t('file.download')}
          </a>
        </>
      }
    >
      <img key={shown.id} src={href(shown.id)} alt={shown.name} />
    </Modal>
  );
}
