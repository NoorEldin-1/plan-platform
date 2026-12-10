'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToast } from '@plan/ui';
import type { ActionResult } from '../../lib/api/org';

/** Message for an API failure code (falls back to a generic message for codes we do not know). */
export function useErrorMessage(): (error: { code: string }) => string {
  const t = useTranslations('org.errors');
  return (error) => (t.has(error.code) ? t(error.code) : t('generic'));
}

/**
 * Runs a server action, toasts the outcome and refreshes the server-rendered data. A stale version also refreshes,
 * so the next attempt starts from what the other person saved.
 */
export function useOrgActions() {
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
      // Callers that navigate right after (create/delete) skip the refresh: a refresh racing a navigation can
      // land last and replace the freshly rendered page with a stale one.
      if (opts.refresh !== false) router.refresh();
      return result;
    }
    const text = message(result.error);
    toast(text, { tone: 'red', icon: 'alert' });
    if (result.error.code === 'STALE_VERSION') router.refresh();
    return { ...result, message: text };
  }
  return { exec, message, refresh: () => router.refresh() };
}
