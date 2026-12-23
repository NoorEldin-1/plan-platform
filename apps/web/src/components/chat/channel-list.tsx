'use client';

import { useLocale, useTranslations } from 'next-intl';
import { memo, useMemo, type MouseEvent } from 'react';
import { Avatar, Button, ErrorState, Icon, Menu, cx } from '@plan/ui';
import type { ChatChannelDto, ChatPersonDto } from '@plan/validation';
import { colorFor } from '../../lib/auth/session-mapper';
import { openChannel } from '../../lib/chat/navigate';
import { useFormat } from '../../lib/use-format';
import type { PushOwner } from '../../lib/push';
import type { DialogName } from './dialogs';
import { PushPrompt } from './push-prompt';
import { useChannelName, useChannels, useChannelsFailed, useOnline, useStore } from './use-chat';

type Group = 'projects' | 'channels' | 'direct';

const groupOf = (c: ChatChannelDto): Group =>
  c.kind === 'project' ? 'projects' : c.kind === 'dm' || c.kind === 'group' ? 'direct' : 'channels';

export function ChannelList({
  activeId,
  owner,
  onDialog,
}: {
  activeId: string | null;
  owner: PushOwner;
  onDialog(name: DialogName): void;
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const channels = useChannels(store);
  const failed = useChannelsFailed(store);
  const nameOf = useChannelName();
  const locale = useLocale();

  const groups = useMemo(() => {
    const out: Record<Group, { c: ChatChannelDto; name: string }[]> = {
      projects: [],
      channels: [],
      direct: [],
    };
    for (const c of channels ?? []) {
      // Archived conversations are read from the search, they do not fill the list.
      if (c.archived && c.id !== activeId) continue;
      out[groupOf(c)].push({ c, name: nameOf(c) });
    }
    const { compare } = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
    out.projects.sort((a, b) => compare(a.name, b.name));
    out.channels.sort(
      (a, b) => Number(b.c.kind === 'org') - Number(a.c.kind === 'org') || compare(a.name, b.name),
    );
    out.direct.sort((a, b) => (b.c.lastMessageAt ?? '').localeCompare(a.c.lastMessageAt ?? ''));
    return out;
  }, [channels, activeId, nameOf, locale]);

  return (
    <nav className="ch-list" aria-label={t('listLabel')}>
      <div className="ch-list-head">
        <h1>{t('title')}</h1>
        <Menu
          label={t('new')}
          trigger={
            <Button variant="ghost" iconOnly icon="edit" aria-label={t('new')} title={t('new')} />
          }
          items={[
            {
              id: 'message',
              icon: 'message',
              label: t('newMessage'),
              onSelect: () => onDialog('message'),
            },
            {
              id: 'channel',
              icon: 'plus',
              label: t('newChannel'),
              onSelect: () => onDialog('create'),
            },
            {
              id: 'browse',
              icon: 'search',
              label: t('browse'),
              onSelect: () => onDialog('browse'),
            },
          ]}
        />
      </div>
      <button type="button" className="ch-jump" onClick={() => onDialog('switch')}>
        <Icon name="search" size={16} />
        <span>{t('jump')}</span>
        <kbd dir="ltr">Ctrl J</kbd>
      </button>
      <div className="ch-list-scroll">
        {failed ? (
          <ErrorState
            title={t('listFailed')}
            retryLabel={t('retry')}
            onRetry={() => void store.loadChannels()}
          />
        ) : (
          (['projects', 'channels', 'direct'] as const).map((g) =>
            groups[g].length ? (
              <section key={g} aria-labelledby={`ch-g-${g}`}>
                <h2 className="ch-group" id={`ch-g-${g}`}>
                  {t(`groups.${g}`)}
                </h2>
                <ul>
                  {groups[g].map(({ c, name }) => (
                    <ChannelRow key={c.id} channel={c} name={name} active={c.id === activeId} />
                  ))}
                </ul>
              </section>
            ) : null,
          )
        )}
      </div>
      <PushPrompt owner={owner} />
    </nav>
  );
}

export function ChannelIcon({ channel, name }: { channel: ChatChannelDto; name: string }) {
  if (channel.kind === 'project')
    return (
      <span
        className="ch-square"
        style={{ background: colorFor(channel.projectId ?? channel.id) }}
        aria-hidden="true"
      >
        {[...name.trim()][0]?.toUpperCase()}
      </span>
    );
  if (channel.kind === 'dm' && channel.people[0]) return <PersonIcon person={channel.people[0]} />;
  if (channel.kind === 'group') return <Icon name="users" size={17} />;
  return channel.visibility === 'private' ? (
    <Icon name="lock" size={16} />
  ) : (
    <span className="ch-hash" aria-hidden="true">
      #
    </span>
  );
}

/** The picture of a person with a dot while they are here. */
export function PersonIcon({ person: p }: { person: ChatPersonDto }) {
  const t = useTranslations('chat');
  const online = useOnline(useStore(), p.userId);
  return (
    <span className="ch-person">
      <Avatar
        decorative
        size="sm"
        className="ch-av-s"
        name={p.displayName}
        color={colorFor(p.userId)}
      />
      {online ? (
        <i className="ch-online" data-testid="chat-online">
          <span className="sr-only">{t('online')}</span>
        </i>
      ) : null}
    </span>
  );
}

const ChannelRow = memo(function ChannelRow({
  channel: c,
  name,
  active,
}: {
  channel: ChatChannelDto;
  name: string;
  active: boolean;
}) {
  const t = useTranslations('chat');
  const f = useFormat();
  const direct = c.kind === 'dm' || c.kind === 'group';
  const strong = c.mentions > 0 || (direct && c.unread > 0 && !c.muted);
  // A muted conversation only speaks up when somebody means this person.
  const count = c.muted ? c.mentions : c.unread;
  const onClick = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openChannel(c.id);
  };
  return (
    <li>
      <a
        href={`/chat/${c.id}`}
        data-instant=""
        data-testid="chat-channel"
        className={cx('ch-row', c.muted && 'is-muted')}
        data-unread={count > 0 || undefined}
        aria-current={active ? 'page' : undefined}
        onClick={onClick}
      >
        <ChannelIcon channel={c} name={name} />
        <bdi className="ch-row-name">{name}</bdi>
        {c.muted ? <Icon name="bellOff" size={14} /> : null}
        {count > 0 ? (
          <span className={strong ? 'ch-count is-strong' : 'ch-count'}>
            <span aria-hidden="true">{count > 99 ? `${f.num(99)}+` : f.num(count)}</span>
            <span className="sr-only">
              {t('unread', { count })}
              {c.mentions > 0 ? ` ${t('mentionsYou')}` : ''}
            </span>
          </span>
        ) : null}
      </a>
    </li>
  );
});
