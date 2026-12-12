'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useToast } from '@plan/ui';
import type { ActionResult } from '../../lib/api/org';

/** Shared plumbing of the planning pages: busy flag, toast, localized API error text and a server refresh. */
export function usePlanningRun() {
  const t = useTranslations('planning');
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const errorText = (code: string): string =>
    t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic');

  /** Runs an action; on success toasts and refreshes. Returns the result so a form can show the error inline. */
  async function run<T>(
    action: Promise<ActionResult<T>>,
    success?: string,
  ): Promise<ActionResult<T> & { text?: string }> {
    setBusy(true);
    try {
      const res = await action;
      if (res.ok) {
        if (success) toast(success, { tone: 'green', icon: 'check' });
        router.refresh();
        return res;
      }
      const text = errorText(res.error.code);
      toast(text, { tone: 'red', icon: 'alert' });
      if (['STALE_VERSION', 'PROJECT_ARCHIVED'].includes(res.error.code)) router.refresh();
      return { ...res, text };
    } finally {
      setBusy(false);
    }
  }
  return { busy, run, errorText, t };
}
