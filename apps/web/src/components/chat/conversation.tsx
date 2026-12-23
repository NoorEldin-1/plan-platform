'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, EmptyState, ErrorState, Icon, Menu, useConfirm, type MenuEntry } from '@plan/ui';
import type { ChatChannelDto, RichDoc } from '@plan/validation';
import { openChannel } from '../../lib/chat/navigate';
import { ChatEditor, type ChatEditorHandle } from './chat-editor';
import { ChannelIcon } from './channel-list';
import type { DialogName } from './dialogs';
import { MessageList, type MessageListHandle } from './message-list';
import {
  useChannel,
  useChannelName,
  useChannels,
  useChatError,
  useConversation,
  useLive,
  useStore,
} from './use-chat';

/** How often an open channel the person has not joined is refreshed (it is not pushed to them). */
const PREVIEW_REFRESH_MS = 15_000;

export function Conversation({ id, onDialog }: { id: string; onDialog(name: DialogName): void }) {
  const t = useTranslations('chat');
  const store = useStore();
  const channel = useChannel(store, id);
  const { status } = useConversation(store, id);
  const nameOf = useChannelName();
  const listed = useChannels(store)?.some((c) => c.id === id) ?? false;
  const list = useRef<MessageListHandle | null>(null);
  const editor = useRef<ChatEditorHandle | null>(null);

  useEffect(() => {
    if (listed || !channel) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void store.open(id);
    }, PREVIEW_REFRESH_MS);
    return () => clearInterval(timer);
  }, [listed, channel, store, id]);

  const send = useCallback(
    (body: RichDoc) => {
      store.setDraft(id, null);
      store.send(id, body);
      list.current?.toBottom();
    },
    [store, id],
  );

  if (status === 'gone')
    return (
      <section className="ch-conv ch-center">
        <EmptyState
          icon="lock"
          title={t('goneTitle')}
          description={t('goneText')}
          action={
            <Button size="sm" onClick={() => openChannel(null)}>
              {t('backToChat')}
            </Button>
          }
        />
      </section>
    );

  const name = channel ? nameOf(channel) : '';
  return (
    <section className="ch-conv" aria-label={name} data-testid="chat-conversation">
      <Header channel={channel} name={name} onDialog={onDialog} />
      <OfflineBar />
      {status === 'error' ? (
        <div className="ch-center">
          <ErrorState
            title={t('loadFailed')}
            retryLabel={t('retry')}
            onRetry={() => void store.open(id)}
          />
        </div>
      ) : (
        <MessageList
          channelId={id}
          channel={channel}
          name={name}
          handle={list}
          onWrite={() => editor.current?.focus()}
        />
      )}
      <Composer
        channel={channel}
        id={id}
        name={name}
        handle={editor}
        onSend={send}
        onEditLast={() => list.current?.editLast()}
      />
    </section>
  );
}

function Header({
  channel: c,
  name,
  onDialog,
}: {
  channel: ChatChannelDto | undefined;
  name: string;
  onDialog(name: DialogName): void;
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const confirm = useConfirm();
  const errors = useChatError();

  const leave = async () => {
    if (!c) return;
    const secret = c.visibility === 'private';
    if (
      secret &&
      !(await confirm({
        title: t('leave.title', { name }),
        text: t('leave.text'),
        confirmLabel: t('leave.action'),
        cancelLabel: t('cancel'),
        danger: true,
      }))
    )
      return;
    try {
      await store.api.leave(c.id);
      openChannel(null);
      await store.loadChannels();
    } catch (e) {
      errors.toast(e);
    }
  };
  const archive = async () => {
    if (!c) return;
    if (
      !c.archived &&
      !(await confirm({
        title: t('archive.title', { name }),
        text: t('archive.text'),
        confirmLabel: t('archive.action'),
        cancelLabel: t('cancel'),
      }))
    )
      return;
    try {
      await store.api.update(c.id, { archived: !c.archived, expectedVersion: c.version });
      await store.loadChannels();
    } catch (e) {
      errors.toast(e);
    }
  };

  const items: MenuEntry[] = !c
    ? []
    : [
        ...(c.projectId
          ? [
              {
                id: 'project',
                icon: 'folder' as const,
                label: t('openProject'),
                href: `/projects/${c.projectId}/overview`,
              },
            ]
          : []),
        ...(c.capabilities.manage && !c.archived
          ? [
              {
                id: 'edit',
                icon: 'edit' as const,
                label: t('editChannel'),
                onSelect: () => onDialog('edit'),
              },
            ]
          : []),
        ...(c.capabilities.manage
          ? [
              {
                id: 'archive',
                icon: 'layers' as const,
                label: c.archived ? t('archive.undo') : t('archive.action'),
                onSelect: () => void archive(),
              },
            ]
          : []),
        ...(c.capabilities.leave
          ? [
              {
                id: 'leave',
                icon: 'logout' as const,
                label: t('leave.action'),
                onSelect: () => void leave(),
              },
            ]
          : []),
      ];
  return (
    <header className="ch-head">
      <Button
        variant="ghost"
        iconOnly
        className="ch-back"
        aria-label={t('back')}
        onClick={() => openChannel(null)}
      >
        <Icon name="chevLeft" size={20} flip />
      </Button>
      {c ? <ChannelIcon channel={c} name={name} /> : null}
      <div className="ch-head-text">
        <h2>
          <bdi>{name}</bdi>
        </h2>
        {c?.topic ? (
          <p dir="auto" title={c.topic}>
            {c.topic}
          </p>
        ) : null}
      </div>
      <Button
        variant="ghost"
        icon="users"
        className="ch-members-btn"
        aria-label={t('members')}
        onClick={() => onDialog('members')}
      >
        {t('members')}
      </Button>
      {items.length ? (
        <Menu
          label={t('more')}
          trigger={
            <Button variant="ghost" iconOnly icon="more" aria-label={t('more')} title={t('more')} />
          }
          items={items}
        />
      ) : null}
    </header>
  );
}

/** Appears after a short while only: a reconnect of a second is not worth a warning. */
function OfflineBar() {
  const t = useTranslations('chat');
  const live = useLive(useStore());
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (live) {
      setLate(false);
      return;
    }
    const timer = setTimeout(() => setLate(true), 5000);
    return () => clearTimeout(timer);
  }, [live]);
  if (live || !late) return null;
  return (
    <div className="ch-offline" role="status" data-testid="chat-offline">
      <Icon name="wifiOff" size={16} />
      <span>{t('offline')}</span>
    </div>
  );
}

function Composer({
  channel: c,
  id,
  name,
  handle,
  onSend,
  onEditLast,
}: {
  channel: ChatChannelDto | undefined;
  id: string;
  name: string;
  handle: { current: ChatEditorHandle | null };
  onSend(body: RichDoc): void;
  onEditLast(): void;
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const errors = useChatError();
  const [joining, setJoining] = useState(false);
  const searchPeople = useCallback((q: string) => store.api.people(q, id), [store, id]);
  const onChange = useCallback(
    (s: { doc: RichDoc; empty: boolean }) => store.setDraft(id, s.empty ? null : s.doc),
    [store, id],
  );

  if (c?.archived)
    return (
      <div className="ch-composer">
        <p className="ch-notice">{t('archivedNotice')}</p>
      </div>
    );
  if (c && !c.joined && c.kind === 'channel')
    return (
      <div className="ch-composer">
        <div className="ch-notice">
          <span>{t('joinNotice', { name })}</span>
          <Button
            variant="dark"
            size="sm"
            loading={joining}
            onClick={async () => {
              setJoining(true);
              try {
                store.putChannel(await store.api.join(c.id));
              } catch (e) {
                errors.toast(e);
              } finally {
                setJoining(false);
              }
            }}
          >
            {t('join')}
          </Button>
        </div>
      </div>
    );
  if (c && !c.capabilities.post)
    return (
      <div className="ch-composer">
        <p className="ch-notice">{t('readOnlyNotice')}</p>
      </div>
    );
  return (
    <div className="ch-composer">
      <ChatEditor
        handleRef={handle}
        label={t('composerLabel', { name })}
        placeholder={t('composerLabel', { name })}
        initial={store.draft(id) ?? null}
        searchPeople={searchPeople}
        onChange={onChange}
        onSubmit={onSend}
        onArrowUpEmpty={onEditLast}
        submitLabel={t('send')}
        autoFocus
        testId="chat-composer"
      />
    </div>
  );
}
