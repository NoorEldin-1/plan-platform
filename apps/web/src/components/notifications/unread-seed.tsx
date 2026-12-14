'use client';

import { useEffect } from 'react';
import { useNotifications } from './notifications-provider';

/**
 * Hands the unread count, read on the server AFTER the shell was streamed, to the bell. The shell no longer waits
 * for that request; the badge fills in when it arrives (and again after a `router.refresh()` re-reads it).
 */
export function UnreadSeed({ count }: { count: number }) {
  const { setUnread } = useNotifications();
  useEffect(() => setUnread(count), [count, setUnread]);
  return null;
}
