import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed } from '../../../components/organization/page-state';
import { NotificationsView } from '../../../components/notifications/notifications-view';
import { OrgApiError } from '../../../lib/api/org';
import { getNotificationsApi } from '../../../lib/notifications/api.server';
import { hasPermission } from '../../../lib/permissions';
import { getSession } from '../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('notifications');
  return { title: t('title') };
}

export default async function NotificationsPage() {
  const session = await getSession();
  try {
    const api = await getNotificationsApi();
    const isAdmin = hasPermission(session.permissions, 'org.manage');
    const [page, preferences, deliveries] = await Promise.all([
      api.list({ limit: 30 }),
      api.preferences(),
      isAdmin
        ? api.deliveries({ status: 'failed', limit: 20 }).catch((e: unknown) => {
            if (e instanceof OrgApiError && e.status === 403) return null;
            throw e;
          })
        : Promise.resolve(null),
    ]);
    return (
      <NotificationsView
        initialItems={page.items}
        initialCursor={page.nextCursor}
        initialPreferences={preferences}
        deliveries={deliveries?.items ?? null}
        pushOwner={{ userId: session.user.id, organizationId: session.organization.id }}
      />
    );
  } catch {
    return <LoadFailed />;
  }
}
