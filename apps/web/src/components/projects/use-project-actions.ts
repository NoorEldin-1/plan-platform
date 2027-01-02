'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToast } from '@plan/ui';
import type { ActionResult } from '../../lib/api/org';
import { blockersOf, deliveryBlockerTexts } from './delivery-blockers';

/** Message for an API failure code (generic fallback for unknown codes). A refused delivery says what is missing. */
export function useProjectErrorMessage(): (error: { code: string; details?: unknown }) => string {
  const t = useTranslations('projects.errors');
  const tg = useTranslations('projects.overview.gate');
  return (error) => {
    if (error.code === 'DELIVERY_GATES_NOT_MET') {
      const reasons = deliveryBlockerTexts(blockersOf(error.details), tg as never);
      if (reasons.length) return [t('DELIVERY_BLOCKED'), ...reasons].join(' ');
    }
    return t.has(error.code) ? t(error.code) : t('generic');
  };
}

/** Runs a server action, toasts the outcome and refreshes server data (also after a stale version). */
export function useProjectActions() {
  const router = useRouter();
  const toast = useToast();
  const message = useProjectErrorMessage();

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
    if (['STALE_VERSION', 'PROJECT_ARCHIVED', 'ILLEGAL_TRANSITION'].includes(result.error.code))
      router.refresh();
    return { ...result, message: text };
  }
  return { exec, message };
}
