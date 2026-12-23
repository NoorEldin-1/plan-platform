'use client';

import { useTranslations } from 'next-intl';
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState, useToast } from '@plan/ui';
import type { ChatChannelDto, ChatMessagePageDto, ChatPersonDto } from '@plan/validation';
import { chatStoreFor, connectChat } from '../../lib/chat/client';
import { forgetSeq, openChannel, readSeq, readSide, threadOf } from '../../lib/chat/navigate';
import { useNotifications } from '../notifications/notifications-provider';
import { ChannelList } from './channel-list';
import { Conversation } from './conversation';
import type { DialogName } from './dialogs';
import type { Target } from './message-list';
import type { PanelKind } from './panels';
import { ThreadPanel } from './thread-panel';
import { ChatStoreProvider, useChannels } from './use-chat';
import './chat.css';

const Dialogs = lazy(() => import('./dialogs'));
const Panel = lazy(() => import('./panels'));

const PRESENCE_EVERY_MS = 60_000;

export interface ChatInitial {
  channels: ChatChannelDto[];
  /** The opened channel when this person has not joined it. */
  preview?: ChatChannelDto;
  page?: { id: string; page: ChatMessagePageDto; lastChange: number; seq?: number };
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
  const params = useSearchParams();
  const side = asked ? readSide(params.get('side')) : null;
  const seq = asked ? readSeq(params.get('m')) : null;
  const thread = threadOf(side);
  const toast = useToast();
  const [target, setTarget] = useState<{ root: Target; reply: Target | null } | null>(null);
  const nonce = useRef(0);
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
    if (!id) return;
    if (!seq) {
      void store.open(id);
      return;
    }
    // A link to one message, also to an answer in a thread.
    let alive = true;
    void store
      .jump(id, seq)
      .catch(() => null)
      .then((m) => {
        if (!alive) return;
        const n = (nonce.current += 1);
        if (m)
          setTarget({
            root: { id: m.parentId ?? m.id, nonce: n },
            reply: m.parentId ? { id: m.id, nonce: n } : null,
          });
        else if (store.conversation(id).status !== 'gone')
          toast(t('messageGone'), { icon: 'alert' });
        forgetSeq(m?.parentId ?? side);
      });
    return () => void (alive = false);
  }, [store, id, seq]);
  useEffect(() => {
    const ask = () => {
      if (document.visibilityState === 'visible') void store.loadPresence();
    };
    ask();
    const timer = setInterval(ask, PRESENCE_EVERY_MS);
    document.addEventListener('visibilitychange', ask);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', ask);
    };
    // Asked again with every conversation: whoever came after this page was opened is not shown as away.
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
  const closeSide = useCallback(() => {
    openChannel(id);
    document.querySelector<HTMLElement>('[data-testid="chat-composer"]')?.focus();
  }, [id]);
  return (
    <ChatStoreProvider value={store}>
      <div
        className="ch-app"
        data-pane={asked ? 'conv' : 'list'}
        data-side={side ? '' : undefined}
        data-testid="chat"
      >
        <ChannelList
          activeId={id}
          owner={{ userId: me.userId, organizationId }}
          onDialog={setDialog}
        />
        {id ? (
          <Conversation
            key={id}
            id={id}
            target={target?.root ?? null}
            side={side}
            onDialog={setDialog}
          />
        ) : (
          <section className="ch-conv ch-center">
            <EmptyState icon="message" title={t('noneTitle')} description={t('noneText')} />
          </section>
        )}
        {id && thread ? (
          <ThreadPanel
            key={thread}
            channelId={id}
            root={thread}
            target={target?.reply ?? null}
            onClose={closeSide}
          />
        ) : id && side ? (
          <Suspense fallback={<aside className="ch-side" aria-hidden="true" />}>
            <Panel key={side} kind={side as PanelKind} channelId={id} onClose={closeSide} />
          </Suspense>
        ) : null}
      </div>
      {dialog ? (
        <Suspense fallback={null}>
          <Dialogs name={dialog} channelId={id} onClose={close} onDialog={setDialog} />
        </Suspense>
      ) : null}
    </ChatStoreProvider>
  );
}
