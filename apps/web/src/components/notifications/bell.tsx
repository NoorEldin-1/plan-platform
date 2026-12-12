'use client';

import { useTranslations } from 'next-intl';
import { Icon } from '@plan/ui';
import { badgeText } from '../../lib/notifications/model';
import { TransitionLink } from '../../lib/view-transitions';
import { useNotifications } from './notifications-provider';

/** Topbar bell: opens the notification center and shows the live unread count. */
export function NotificationBell() {
  const t = useTranslations('shell');
  const { unread } = useNotifications();
  const label =
    unread > 0 ? t('notificationsUnread', { count: badgeText(unread) }) : t('notifications');
  return (
    <TransitionLink
      className="btn btn-ghost btn-icon"
      href="/notifications"
      title={label}
      style={{ position: 'relative' }}
      data-testid="notification-bell"
    >
      <Icon name="bell" />
      <span className="sr-only">{t('notifications')}</span>
      {unread > 0 ? (
        <span
          data-testid="notification-badge"
          style={{
            position: 'absolute',
            top: 4,
            insetInlineEnd: 4,
            minWidth: 16,
            height: 16,
            padding: '0 4px',
            borderRadius: 999,
            background: 'var(--red)',
            color: 'var(--on-inv)',
            fontSize: 10,
            fontWeight: 700,
            lineHeight: '16px',
            textAlign: 'center',
          }}
        >
          {badgeText(unread)}
        </span>
      ) : null}
    </TransitionLink>
  );
}
