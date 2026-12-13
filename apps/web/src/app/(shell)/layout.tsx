import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { NotificationsProvider } from '../../components/notifications/notifications-provider';
import { SupportAccessBanner } from '../../components/security/support-access-banner';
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
  // Clients live in the portal only: the staff shell is never rendered for them.
  if (!session.mock && session.role === 'client') redirect('/portal');
  const unread = await initialUnread();
  return (
    <NotificationsProvider initialUnread={unread} realtime={!session.mock}>
      <AppShell>
        <SupportAccessBanner />
        {children}
      </AppShell>
    </NotificationsProvider>
  );
}
