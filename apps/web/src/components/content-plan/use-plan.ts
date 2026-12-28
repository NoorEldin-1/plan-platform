'use client';

import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect } from 'react';
import { useConfirm, useToast } from '@plan/ui';
import { listPostsAction } from '../../app/(shell)/studio/plan/actions';
import type { PlanPost, PlanPostQuery } from '../../lib/api/content-plan';
import type { ActionResult } from '../../lib/api/org';

type Failure = Extract<ActionResult<never>, { ok: false }>['error'];

/** A server action whose request never arrived (connection lost, app being updated) is an outcome, not a crash. */
export async function attempt<T>(action: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await action();
  } catch {
    return { ok: false, error: { status: 0, code: 'OFFLINE', message: 'No connection' } };
  }
}

const PAGE = 200;
/** Every post of a query, page after page. */
export async function readAllPosts(query: PlanPostQuery): Promise<ActionResult<PlanPost[]>> {
  const all = new Map<string, PlanPost>();
  for (let page = 1; ; page++) {
    const res = await attempt(() => listPostsAction({ ...query, page, pageSize: PAGE }));
    if (!res.ok) return res;
    // By id: a post added meanwhile moves the pages and would come twice.
    for (const p of res.data.items) all.set(p.id, p);
    if (page * PAGE >= res.data.total || res.data.items.length === 0)
      return { ok: true, data: [...all.values()] };
  }
}

/** The reason of a failure in words, and the red toast that says it. */
export function usePlanErrors() {
  const t = useTranslations('contentPlan.errors');
  const toast = useToast();
  const text = useCallback(
    (e: Failure): string =>
      t.has(e.code)
        ? t(e.code)
        : e.status === 403
          ? t('FORBIDDEN')
          : e.status === 404
            ? t('NOT_FOUND')
            : e.status === 400 || e.status === 422
              ? t('VALIDATION_FAILED')
              : t('generic'),
    [t],
  );
  const fail = useCallback(
    (e: Failure) => toast(text(e), { tone: 'red', icon: 'alert', duration: 7000 }),
    [toast, text],
  );
  return { text, fail };
}

export function useProjectName() {
  const ar = useLocale() === 'ar';
  return useCallback(
    (p: { projectName: string | null; projectNameAr: string | null }): string | null =>
      (ar && p.projectNameAr) || p.projectName,
    [ar],
  );
}

/** Asks before unsaved work is lost: closing or reloading the tab, and any link inside the app. */
export function useLeaveGuard(active: boolean) {
  const confirm = useConfirm();
  const router = useRouter();
  const t = useTranslations('contentPlan.leave');
  const ask = useCallback(
    () =>
      confirm({
        title: t('title'),
        text: t('text'),
        confirmLabel: t('confirm'),
        cancelLabel: t('stay'),
        danger: true,
      }),
    [confirm, t],
  );
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    // Runs before Next's own Link handler, so a cancelled navigation never starts.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
        return;
      const a = (e.target as Element | null)?.closest?.('a[href]');
      if (!(a instanceof HTMLAnchorElement) || a.target === '_blank' || a.hasAttribute('download'))
        return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      e.preventDefault();
      e.stopPropagation();
      void ask().then((ok) => ok && router.push(`${url.pathname}${url.search}${url.hash}`));
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', onClick, true);
    };
  }, [active, ask, router]);
  return ask;
}
