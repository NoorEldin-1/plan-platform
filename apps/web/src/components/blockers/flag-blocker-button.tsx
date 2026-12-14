'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@plan/ui';
import { FlagBlockerDialog, type BlockerTask } from './flag-blocker-dialog';

/** The "Flag a blocker" button with its dialog (dashboard head and card, My tasks head). */
export function FlagBlockerButton({
  tasks,
  testId = 'flag-blocker',
}: {
  tasks: BlockerTask[];
  testId?: string;
}) {
  const t = useTranslations('blockers');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon="flag" onClick={() => setOpen(true)} data-testid={testId}>
        {t('button')}
      </Button>
      <FlagBlockerDialog tasks={tasks} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
