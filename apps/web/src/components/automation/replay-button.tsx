'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, useConfirm, useToast } from '@plan/ui';
import { replayRunAction } from '../../app/(shell)/automation/actions';
import { useAutomationError } from './common';

/**
 * Replays a failed, blocked or cancelled run (`automation.replay`, audited). It asks first: a replay runs the same
 * pinned version again as the workflow's current run identity; steps that already succeeded are not repeated.
 */
export function ReplayButton({ runId, workflowId }: { runId: string; workflowId: string }) {
  const t = useTranslations('automation.replay');
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const message = useAutomationError();
  const [busy, setBusy] = useState(false);

  async function replay() {
    if (busy) return;
    const ok = await confirm({ title: t('title'), text: t('text'), confirmLabel: t('confirm') });
    if (!ok) return;
    setBusy(true);
    const r = await replayRunAction(runId);
    setBusy(false);
    if (!r.ok) {
      toast(message(r.error), { tone: 'red', icon: 'alert' });
      return;
    }
    toast(t('done'), { tone: 'green', icon: 'check' });
    router.push(`/automation/${workflowId}/runs/${r.data.id}`);
  }

  return (
    <Button variant="dark" onClick={() => void replay()} disabled={busy} data-testid="replay">
      {t('button')}
    </Button>
  );
}
