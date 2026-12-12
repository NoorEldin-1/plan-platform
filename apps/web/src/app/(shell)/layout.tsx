import type { ReactNode } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { NotificationsProvider } from '../../components/notifications/notifications-provider';
import { getNotificationsApi } from '../../lib/notifications/api.server';
import { getSession } from '../../lib/session';

/** The bell must never break a page: any failure reads as "nothing unread". */
async function initialUnread(): Promise<number> {
  try {
    return await (await getNotificationsApi()).unreadCount();
  } catch {
    return 0;
  }
}

export default async function ShellLayout({ children }: { children: ReactNode }) {
  const session = await getSession(); // signed-out visitors go to /login
  const unread = await initialUnread();
  return (
    <NotificationsProvider initialUnread={unread} realtime={!session.mock}>
      <AppShell>{children}</AppShell>
    </NotificationsProvider>
  );
}
