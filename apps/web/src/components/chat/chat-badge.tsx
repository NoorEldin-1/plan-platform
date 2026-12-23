'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { chatStoreFor, connectChat } from '../../lib/chat/client';
import { useFormat } from '../../lib/use-format';
import { useSession } from '../../lib/session-context';
import { useNotifications } from '../notifications/notifications-provider';
import './chat-badge.css';

/** Unread chat on the navigation item, live on every page. Loaded after the page, so no page waits for it. */
export default function ChatBadge({ id }: { id: string }) {
  const t = useTranslations('chat');
  const f = useFormat();
  const { organization, user } = useSession();
  const { attach } = useNotifications();
  const [store] = useState(() =>
    chatStoreFor(organization.id, { userId: user.id, displayName: user.name }),
  );
  useEffect(() => {
    if (!store.channels) void store.loadChannels();
    return connectChat(store, organization.id, attach);
  }, [store, organization.id, attach]);
  // One number out of the list: most changes of the list do not change it.
  const value = useSyncExternalStore(
    (l) => store.subscribe('list', l),
    () => {
      const { count, any } = store.unreadTotal;
      return count > 0 ? count : any ? -1 : 0;
    },
    () => 0,
  );
  if (value === 0) return null;
  return (
    <span id={id} className={value > 0 ? 'side-count' : 'side-dot'} data-testid="chat-badge">
      <span aria-hidden="true">
        {value > 0 ? (value > 99 ? `${f.num(99)}+` : f.num(value)) : ''}
      </span>
      <span className="sr-only">
        {value > 0 ? t('badgeCount', { count: value }) : t('badgeUnread')}
      </span>
    </span>
  );
}
