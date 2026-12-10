'use client';

import { useTranslations } from 'next-intl';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Button, Modal } from '@plan/ui';

/**
 * A modal with one form. `onSubmit` returns an error message to show inline (the dialog stays open) or null on
 * success (the dialog closes).
 */
export function FormModal({
  title,
  submitLabel,
  valid = true,
  onClose,
  onSubmit,
  children,
  width = '480px',
}: {
  title: string;
  submitLabel: string;
  valid?: boolean;
  onClose: () => void;
  onSubmit: () => Promise<string | null>;
  children: ReactNode;
  width?: string;
}) {
  const t = useTranslations('org.common');
  const formId = `fm${useId().replace(/:/g, '')}`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const message = await onSubmit();
    setBusy(false);
    if (message) setError(message);
    else onClose();
  }

  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      width={width}
      footer={
        <>
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button type="submit" form={formId} variant="dark" disabled={!valid} loading={busy}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} className="col" style={{ gap: 14 }} onSubmit={submit} noValidate>
        {error ? (
          <div className="banner danger" role="alert">
            {error}
          </div>
        ) : null}
        {children}
      </form>
    </Modal>
  );
}
