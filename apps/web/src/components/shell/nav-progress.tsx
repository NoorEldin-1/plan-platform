'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import './nav-progress.css';

type State = 'idle' | 'loading' | 'done';

/** A click on a link that will navigate inside the app (not a download, new tab, anchor or other origin). */
export function isInternalNavigation(e: MouseEvent, current: URL): boolean {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (!(a instanceof HTMLAnchorElement)) return false;
  if ((a.target && a.target !== '_self') || a.hasAttribute('download')) return false;
  const url = new URL(a.getAttribute('href') ?? '', current);
  if (url.origin !== current.origin) return false;
  if (url.pathname === current.pathname && url.search === current.search) return false;
  return true;
}

function Bar() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [state, setState] = useState<State>('idle');
  const safety = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!isInternalNavigation(e, new URL(window.location.href))) return;
      setState('loading');
      if (safety.current) clearTimeout(safety.current);
      // Never leave the bar running if the navigation was cancelled or failed.
      safety.current = setTimeout(() => setState('idle'), 15_000);
    };
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      if (safety.current) clearTimeout(safety.current);
    };
  }, []);

  // The new route (or its loading skeleton) has committed.
  useEffect(() => {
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
