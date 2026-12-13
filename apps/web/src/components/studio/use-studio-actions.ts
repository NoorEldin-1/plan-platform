'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToast } from '@plan/ui';
import type { ActionResult } from '../../lib/api/org';

/** Runs a Studio server action, toasts the outcome and refreshes the server-rendered data. */
export function useStudioActions() {
  const router = useRouter();
  const toast = useToast();
  const t = useTranslations('studioAdmin.errors');
  const th = useTranslations('studioHub.errors');
  const message = (code: string): string =>
    t.has(code) ? t(code) : th.has(code) ? th(code) : t('generic');

  async function exec<T>(
    action: Promise<ActionResult<T>>,
    successMessage: string,
    /** Messages for codes whose meaning depends on the action (for example INVALID_STATE). */
    overrides: Record<string, string> = {},
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    const result = await action;
    if (result.ok) {
      toast(successMessage, { tone: 'green', icon: 'check' });
      router.refresh();
      return { ok: true };
    }
    const text = overrides[result.error.code] ?? message(result.error.code);
    toast(text, { tone: 'red', icon: 'alert' });
    if (result.error.code === 'STALE_VERSION') router.refresh();
    return { ok: false, message: text };
  }
  return { exec };
}
