'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useNotifications } from '../notifications/notifications-provider';

/**
 * Keeps approval screens current: an approval notification pushed over the realtime socket (a new request for
 * you, a decision on yours, an escalation) re-fetches the server-rendered data. Without realtime nothing happens
 * and the screens still work from their REST data on every navigation.
 */
export function LiveRefresh() {
  const router = useRouter();
  const { onCreated } = useNotifications();
  useEffect(
    () =>
      onCreated((item) => {
        if (item.category === 'approval' || item.link?.startsWith('/approvals')) router.refresh();
      }),
    [onCreated, router],
  );
  return null;
}
