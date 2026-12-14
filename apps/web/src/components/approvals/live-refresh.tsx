'use client';

import { useRouter } from 'next/navigation';
import { startTransition, useEffect, useRef } from 'react';
import { useNotifications } from '../notifications/notifications-provider';

/** Notifications that arrive within this window are answered by ONE refresh. */
export const LIVE_REFRESH_DEBOUNCE_MS = 500;

/**
 * Keeps approval screens current: an approval notification pushed over the realtime socket (a new request for
 * you, a decision on yours, an escalation) re-fetches the server-rendered data. Without realtime nothing happens
 * and the screens still work from their REST data on every navigation.
 *
 * A burst (a bulk delegation, an escalation sweep) must not become a burst of full-page server renders: pushes are
 * coalesced into one refresh per window, run as a transition (the current screen stays interactive until the new one
 * is ready), and held back while the tab is hidden until it is visible again.
 */
export function LiveRefresh() {
  const router = useRouter();
  const { onCreated } = useNotifications();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef(false);

  useEffect(() => {
    const refresh = () => {
      timer.current = null;
      if (document.visibilityState === 'hidden') return; // refreshed when the tab is shown again
      pending.current = false;
      startTransition(() => router.refresh());
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible' && pending.current && !timer.current) refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    const off = onCreated((item) => {
      if (!(item.category === 'approval' || item.link?.startsWith('/approvals'))) return;
      pending.current = true;
      if (timer.current) return; // already scheduled: this push rides the same refresh
      timer.current = setTimeout(refresh, LIVE_REFRESH_DEBOUNCE_MS);
    });
    return () => {
      off();
      document.removeEventListener('visibilitychange', onVisible);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [onCreated, router]);
  return null;
}
