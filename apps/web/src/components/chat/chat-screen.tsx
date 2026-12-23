'use client';

import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { EmptyState } from '@plan/ui';
import type { ChatChannelDto, ChatMessagePageDto, ChatPersonDto } from '@plan/validation';
import { chatStoreFor, connectChat } from '../../lib/chat/client';
import { useNotifications } from '../notifications/notifications-provider';
import { ChannelList } from './channel-list';
import { Conversation } from './conversation';
import type { DialogName } from './dialogs';
import { ChatStoreProvider, useChannels } from './use-chat';
import './chat.css';

const Dialogs = lazy(() => import('./dialogs'));

export interface ChatInitial {
  channels: ChatChannelDto[];
  /** The opened channel when this person has not joined it. */
  preview?: ChatChannelDto;
  page?: { id: string; page: ChatMessagePageDto; lastChange: number };
}

export function ChatScreen({
  organizationId,
  me,
  initial,
}: {
  organizationId: string;
  me: ChatPersonDto;
  initial: ChatInitial;
}) {
  const t = useTranslations('chat');
  const { attach } = useNotifications();
  const [store] = useState(() => {
    const s = chatStoreFor(organizationId, me);
    s.hydrate(initial);
    return s;
  });
  // The last conversation of this tab; only known after a visit, so the first paint equals the server's.
  const [remembered] = useState(() => store.active);
  const channels = useChannels(store);
  const asked = usePathname().split('/')[2] ?? null;
  const fallback = useMemo(() => {
    const list = channels ?? [];
    return (
      list.find((c) => c.id === remembered)?.id ??
      list.find((c) => c.kind === 'org')?.id ??
      list[0]?.id ??
      null
    );
  }, [channels, remembered]);
  const id = asked ?? fallback;
  const [dialog, setDialog] = useState<DialogName | null>(null);

  useEffect(() => connectChat(store, organizationId, attach), [store, organizationId, attach]);
  useEffect(() => {
    // Coming back to the page without a socket: the list in memory may be old.
    if (!store.live) void store.loadChannels();
    const online = () => store.resume();
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, [store]);
  useEffect(() => {
    store.setActive(id);
    if (id) void store.open(id);
  }, [store, id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === 'KeyJ') {
        e.preventDefault();
        setDialog((d) => (d === 'switch' ? null : 'switch'));
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const close = useCallback(() => setDialog(null), []);
  return (
    <ChatStoreProvider value={store}>
      <div className="ch-app" data-pane={asked ? 'conv' : 'list'} data-testid="chat">
        <ChannelList activeId={id} onDialog={setDialog} />
        {id ? (
          <Conversation key={id} id={id} onDialog={setDialog} />
        ) : (
          <section className="ch-conv ch-center">
            <EmptyState icon="message" title={t('noneTitle')} description={t('noneText')} />
          </section>
        )}
      </div>
      {dialog ? (
        <Suspense fallback={null}>
          <Dialogs name={dialog} channelId={id} onClose={close} onDialog={setDialog} />
        </Suspense>
      ) : null}
    </ChatStoreProvider>
  );
}
