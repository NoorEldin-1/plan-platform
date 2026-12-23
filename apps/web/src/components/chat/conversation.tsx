'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  Button,
  EmptyState,
  ErrorState,
  Icon,
  Menu,
  useConfirm,
  useToast,
  type MenuEntry,
} from '@plan/ui';
import type { ChatChannelDto } from '@plan/validation';
import { openChannel, type Side } from '../../lib/chat/navigate';
import type { ChatEditorHandle } from './chat-editor';
import { ChannelIcon } from './channel-list';
import { Composer, useAttach } from './composer';
import type { DialogName } from './dialogs';
import { MessageList, type MessageListHandle, type Target } from './message-list';
import {
  useChannel,
  useChannelName,
  useChannels,
  useChatError,
  useConversation,
  useLive,
  useOnline,
  useStore,
} from './use-chat';

/** How often an open channel the person has not joined is refreshed (it is not pushed to them). */
const PREVIEW_REFRESH_MS = 15_000;

export function Conversation({
  id,
  target,
  side,
  onDialog,
}: {
  id: string;
  target: Target | null;
  side: Side | null;
  onDialog(name: DialogName): void;
}) {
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

  const canWrite =
    !!channel &&
    channel.capabilities.post &&
    !channel.archived &&
    (channel.joined || channel.kind !== 'channel');
  const attach = useAttach(id, null);
  const drop = useFileDrop(canWrite ? attach : null);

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
    <section
      className="ch-conv"
      aria-label={name}
      data-testid="chat-conversation"
      {...drop.handlers}
    >
      {drop.over ? (
        <div className="ch-drop" aria-hidden="true">
          <Icon name="paperclip" size={22} />
          {t('dropFiles')}
        </div>
      ) : null}
      <Header channel={channel} name={name} side={side} onDialog={onDialog} />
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
          target={target}
          onWrite={() => editor.current?.focus()}
        />
      )}
      {!channel || canWrite ? (
        <Composer
          channelId={id}
          label={t('composerLabel', { name })}
          handle={editor}
          onSent={() => list.current?.toBottom()}
          onEditLast={() => list.current?.editLast()}
        />
      ) : (
        <Notice channel={channel} name={name} />
      )}
    </section>
  );
}

/** Files dragged over the conversation. Caught before the editor, which would paste them as text. */
function useFileDrop(attach: ((files: Iterable<File>) => void) | null) {
  const [over, setOver] = useState(false);
  // Entering a child also leaves the parent; the count is zero only outside.
  const depth = useRef(0);
  const hasFiles = (e: DragEvent) => attach !== null && e.dataTransfer.types.includes('Files');
  return {
    over,
    handlers: {
      onDragEnterCapture: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        depth.current += 1;
        setOver(true);
      },
      onDragLeaveCapture: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      },
      onDragOverCapture: (e: DragEvent) => {
        if (hasFiles(e)) e.preventDefault();
      },
      onDropCapture: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        depth.current = 0;
        setOver(false);
        attach!(e.dataTransfer.files);
      },
    },
  };
}

function Header({
  channel: c,
  name,
  side,
  onDialog,
}: {
  channel: ChatChannelDto | undefined;
  name: string;
  side: Side | null;
  onDialog(name: DialogName): void;
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const confirm = useConfirm();
  const errors = useChatError();
  const toast = useToast();
  const online = useOnline(store, c?.kind === 'dm' ? c.people[0]?.userId : undefined);
  const show = (s: Side) => c && openChannel(c.id, { side: side === s ? null : s });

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
        {
          id: 'summary',
          icon: 'sparkles' as const,
          label: t('summary.title'),
          onSelect: () => show('summary'),
        },
        {
          id: 'pins',
          icon: 'pin' as const,
          label: t('pins.title'),
          onSelect: () => show('pins'),
        },
        {
          id: 'files',
          icon: 'paperclip' as const,
          label: t('files.title'),
          onSelect: () => show('files'),
        },
        {
          id: 'mute',
          icon: c.muted ? ('bell' as const) : ('bellOff' as const),
          label: c.muted ? t('unmute') : t('mute'),
          onSelect: () => void store.mute(c.id, !c.muted).catch((e: unknown) => errors.toast(e)),
        },
        ...(c.capabilities.projectUpdates
          ? [
              {
                id: 'updates',
                icon: 'flag' as const,
                label: c.projectUpdates ? t('updatesOff') : t('updatesOn'),
                onSelect: () =>
                  void store
                    .setProjectUpdates(c.id, !c.projectUpdates)
                    .then(() => toast(c.projectUpdates ? t('updatesAreOff') : t('updatesAreOn')))
                    .catch((e: unknown) => errors.toast(e)),
              },
            ]
          : []),
        { type: 'separator' as const, id: 'sep' },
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
          {c?.muted ? <Icon name="bellOff" size={14} /> : null}
        </h2>
        {c?.topic ? (
          <p dir="auto" title={c.topic}>
            {c.topic}
          </p>
        ) : online ? (
          <p>{t('online')}</p>
        ) : null}
      </div>
      <Button
        variant="ghost"
        iconOnly
        icon="search"
        aria-label={t('search.title')}
        aria-pressed={side === 'search'}
        title={t('search.title')}
        onClick={() => show('search')}
      />
      <Button
        variant="ghost"
        icon="users"
        className="ch-members-btn"
        aria-label={t('members')}
        title={t('members')}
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

/** Instead of the text field, for somebody who can only read. */
function Notice({ channel: c, name }: { channel: ChatChannelDto; name: string }) {
  const t = useTranslations('chat');
  const store = useStore();
  const errors = useChatError();
  const [joining, setJoining] = useState(false);
  const join = async () => {
    setJoining(true);
    try {
      store.putChannel(await store.api.join(c.id));
    } catch (e) {
      errors.toast(e);
    } finally {
      setJoining(false);
    }
  };
  const joinable = !c.archived && !c.joined && c.kind === 'channel';
  return (
    <div className="ch-composer">
      <div className="ch-notice">
        <span>
          {c.archived
            ? t('archivedNotice')
            : joinable
              ? t('joinNotice', { name })
              : t('readOnlyNotice')}
        </span>
        {joinable ? (
          <Button variant="dark" size="sm" loading={joining} onClick={() => void join()}>
            {t('join')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
