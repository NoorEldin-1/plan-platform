'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToast } from '@plan/ui';
import type { ActionResult } from '../../lib/api/org';
import { errorKey, isStaleCode } from './content-logic';

/** Runs a Studio content server action, toasts the outcome and refreshes the server-rendered data. */
export function useContentActions() {
  const router = useRouter();
  const toast = useToast();
  const t = useTranslations('studioContent.errors');

  async function exec<T>(
    action: Promise<ActionResult<T>>,
    successMessage: string,
    options: { refresh?: boolean } = {},
  ): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
    const result = await action;
    if (result.ok) {
      toast(successMessage, { tone: 'green', icon: 'check' });
      if (options.refresh !== false) router.refresh();
      return { ok: true, data: result.data };
    }
    // a signed-out session cannot do anything here: go to the sign-in page
    if (result.error.status === 401) {
      window.location.assign('/login');
      return { ok: false, message: t('signedOut') };
    }
    const text = t(errorKey(result.error.code, result.error.status));
    toast(text, { tone: 'red', icon: 'alert' });
    if (isStaleCode(result.error.code)) router.refresh();
    return { ok: false, message: text };
  }
  return { exec };
}
