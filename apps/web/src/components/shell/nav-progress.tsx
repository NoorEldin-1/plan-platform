'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import './nav-progress.css';

type State = 'idle' | 'loading' | 'done';

/** Fired by the app's programmatic navigation helper (menus, view-transition pushes) that has no link to click. */
export const NAV_START_EVENT = 'plan:navigation-start';
/** The bar never runs longer than this: a navigation that has not committed by then was cancelled or failed. */
export const NAV_PROGRESS_MAX_MS = 10_000;

/** Paths that answer with a file or a redirect to another site, not with a page of this app. */
const NOT_A_PAGE = /^\/(?:auth|api|realtime|rt|_next)\/|\/export(?:\/|$)|\.[a-z0-9]{1,6}$/i;

/** Would opening this URL replace the current page (as opposed to downloading, leaving the app or staying put)? */
export function isPageUrl(url: URL, current: URL): boolean {
  if (url.origin !== current.origin) return false;
  if (url.pathname === current.pathname && url.search === current.search) return false;
  return !NOT_A_PAGE.test(url.pathname);
}

/**
 * A click that will navigate inside the app: a plain left click on a page link (not a new tab, a download, a file
 * route, an anchor or another site).
 *
 * `defaultPrevented` is deliberately NOT a reason to ignore the click: next/link calls `preventDefault()` itself and
 * navigates through the router, as does TransitionLink, so every in-app link looks "handled". No link of this app
 * prevents the default without navigating (dialogs and menus are buttons), and a navigation that never commits is cut
 * off by NAV_PROGRESS_MAX_MS.
 */
export function isInternalNavigation(e: MouseEvent, current: URL): boolean {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (!(a instanceof HTMLAnchorElement)) return false;
  if ((a.target && a.target !== '_self') || a.hasAttribute('download')) return false;
  // The page switches by itself, without a request (chat conversations).
  if (a.hasAttribute('data-instant')) return false;
  return isPageUrl(new URL(a.getAttribute('href') ?? '', current), current);
}

function Bar() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [state, setState] = useState<State>('idle');
  const safety = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const start = () => {
      setState('loading');
      if (safety.current) clearTimeout(safety.current);
      safety.current = setTimeout(() => setState('idle'), NAV_PROGRESS_MAX_MS);
    };
    const onClick = (e: MouseEvent) => {
      if (isInternalNavigation(e, new URL(window.location.href))) start();
    };
    const onAppNavigation = (e: Event) => {
      const href = (e as CustomEvent<{ href?: string }>).detail?.href;
      const here = new URL(window.location.href);
      if (!href || isPageUrl(new URL(href, here), here)) start();
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener(NAV_START_EVENT, onAppNavigation);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener(NAV_START_EVENT, onAppNavigation);
      if (safety.current) clearTimeout(safety.current);
    };
  }, []);

  // The new route (or its loading skeleton) has committed.
  useEffect(() => {
    if (safety.current) clearTimeout(safety.current);
    setState((s) => (s === 'loading' ? 'done' : s));
    const t = setTimeout(() => setState((s) => (s === 'done' ? 'idle' : s)), 500);
    return () => clearTimeout(t);
  }, [pathname, search]);

  return (
    <div className="nav-progress" data-state={state} aria-hidden="true">
      <span />
    </div>
  );
}

export function NavProgress() {
  return (
    <Suspense fallback={null}>
      <Bar />
    </Suspense>
  );
}
