'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { Button, Modal, useToast } from '@plan/ui';
import type { DecisionKind } from '../../lib/api/approvals';
import { DecideForm, type DecideTarget } from './decide-form';

/** The decision form in a dialog (inbox rows). On success the dialog closes and the page data is refreshed. */
export function DecideDialog({
  target,
  initial,
  title,
  onClose,
}: {
  target: DecideTarget;
  initial: DecisionKind;
  title: string;
  onClose: () => void;
}) {
  const t = useTranslations('approvals.decide');
  const router = useRouter();
  const toast = useToast();
  const formId = `dd${useId().replace(/:/g, '')}`;
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      width="520px"
      footer={
        <>
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button
            type="submit"
            form={formId}
            variant="dark"
            loading={busy}
            data-testid="decision-submit"
          >
            {t('submit')}
          </Button>
        </>
      }
    >
      <DecideForm
        formId={formId}
        hideSubmit
        target={target}
        initial={initial}
        onBusyChange={setBusy}
        onReload={() => {
          onClose();
          router.refresh();
        }}
        onDone={() => {
          toast(t('done'), { tone: 'green', icon: 'check' });
          onClose();
          router.refresh();
        }}
      />
    </Modal>
  );
}
