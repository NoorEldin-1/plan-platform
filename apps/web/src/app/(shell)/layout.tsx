import { redirect } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { NotificationsProvider } from '../../components/notifications/notifications-provider';
import { UnreadSeed } from '../../components/notifications/unread-seed';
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

/** Streamed: the shell and the page do not wait for the bell's number. */
async function UnreadCount() {
  return <UnreadSeed count={await initialUnread()} />;
}

export default async function ShellLayout({ children }: { children: ReactNode }) {
  const session = await getSession(); // signed-out visitors go to /login
  // Clients live in the portal only: the staff shell is never rendered for them.
  if (!session.mock && session.role === 'client') redirect('/portal');
  return (
    <NotificationsProvider initialUnread={0} realtime={!session.mock}>
      <Suspense fallback={null}>
        <UnreadCount />
      </Suspense>
      <AppShell>
        <SupportAccessBanner />
        {children}
      </AppShell>
    </NotificationsProvider>
  );
}
