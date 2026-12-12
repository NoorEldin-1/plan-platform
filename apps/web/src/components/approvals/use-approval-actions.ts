'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToast } from '@plan/ui';
import type { ActionResult } from '../../lib/api/org';

/** Message for an API failure code (falls back to a generic message for codes we do not know). */
export function useErrorMessage(): (error: { code: string; details?: unknown }) => string {
  const t = useTranslations('approvals.errors');
  return (error) => {
    if (!t.has(error.code)) return t('generic');
    const details = (error.details ?? {}) as Record<string, unknown>;
    const current = details.currentRevision ?? details.latestSubmittedRevision;
    return t(error.code, { current: typeof current === 'number' ? current : '?' });
  };
}

/** Runs a server action, toasts the outcome and refreshes the server-rendered data. */
export function useApprovalActions() {
  const router = useRouter();
  const toast = useToast();
  const message = useErrorMessage();

  async function exec<T>(
    action: Promise<ActionResult<T>>,
    successMessage?: string,
    opts: { refresh?: boolean } = {},
  ): Promise<ActionResult<T> & { message?: string }> {
    const result = await action;
    if (result.ok) {
      if (successMessage) toast(successMessage, { tone: 'green', icon: 'check' });
      if (opts.refresh !== false) router.refresh();
      return result;
    }
    const text = message(result.error);
    toast(text, { tone: 'red', icon: 'alert' });
    return { ...result, message: text };
  }
  return { exec, message, refresh: () => router.refresh() };
}
