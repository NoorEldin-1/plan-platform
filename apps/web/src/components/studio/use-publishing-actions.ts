'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToast } from '@plan/ui';
import type { ActionResult } from '../../lib/api/org';

export type ExecResult<T> =
  { ok: true; data: T } | { ok: false; code: string; message: string; details: unknown };

/** Codes after which what the person saw is outdated: the page data is reloaded. */
const RELOAD = new Set([
  'STALE_VERSION',
  'PUBLISHING_JOB_STATE',
  'PUBLISHING_RECONCILE_FIRST',
  'PUBLISHING_SCHEDULE_NOT_ACTIVE',
  'PUBLISHING_NOTHING_PENDING',
  'CONTENT_VERSION_STALE',
  'NOT_FOUND',
]);

/**
 * Runs a publishing server action. A success toasts and refreshes the server-rendered data. A failure returns the
 * code, a friendly message and the API's details (the daylight-saving answers need them) and toasts only when the
 * caller does not handle the code itself (`quiet`).
 */
export function usePublishingActions() {
  const router = useRouter();
  const toast = useToast();
  const t = useTranslations('studioPublishing.errors');
  const message = (code: string): string => (t.has(code) ? t(code) : t('generic'));

  async function exec<T>(
    action: Promise<ActionResult<T>>,
    successMessage: string,
    quiet: readonly string[] = [],
  ): Promise<ExecResult<T>> {
    const result = await action;
    if (result.ok) {
      toast(successMessage, { tone: 'green', icon: 'check' });
      router.refresh();
      return { ok: true, data: result.data };
    }
    const { code, details } = result.error;
    const text = message(code);
    if (!quiet.includes(code)) toast(text, { tone: 'red', icon: 'alert' });
    if (RELOAD.has(code)) router.refresh();
    return { ok: false, code, message: text, details };
  }
  return { exec, message };
}
