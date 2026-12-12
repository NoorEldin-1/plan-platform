'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToast } from '@plan/ui';
import type { ActionResult } from '../../lib/api/org';

/** Runs a portal server action, toasts the outcome and refreshes the server-rendered data. */
export function usePortalActions() {
  const router = useRouter();
  const toast = useToast();
  const t = useTranslations('portal.errors');
  const message = (code: string): string => (t.has(code) ? t(code) : t('generic'));

  async function exec<T>(
    action: Promise<ActionResult<T>>,
    successMessage: string | null,
  ): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
    const result = await action;
    if (result.ok) {
      if (successMessage) toast(successMessage, { tone: 'green', icon: 'check' });
      router.refresh();
      return { ok: true, data: result.data };
    }
    const text = message(result.error.code);
    toast(text, { tone: 'red', icon: 'alert' });
    // The page was showing something that moved on: show what is true now.
    if (result.error.status === 404 || result.error.status === 409) router.refresh();
    return { ok: false, message: text };
  }
  return { exec };
}
