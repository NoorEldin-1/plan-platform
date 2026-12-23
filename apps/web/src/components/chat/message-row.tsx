'use client';

import { useTranslations } from 'next-intl';
import { memo, useCallback, useState } from 'react';
import { Avatar, Icon, cx } from '@plan/ui';
import type { ChatMessageDto, ChatPersonDto, RichDoc, RichNode } from '@plan/validation';
import { colorFor } from '../../lib/auth/session-mapper';
import type { PendingMessage } from '../../lib/chat/store';
import { RichView } from '../comments/rich-view';
import { ChatEditor } from './chat-editor';
import { useChatError, useStore, type useChatTime } from './use-chat';

export type MessageAction = 'copy' | 'edit' | 'delete';
type Time = ReturnType<typeof useChatTime>;

export interface MessageRowProps {
  message: ChatMessageDto;
  continued: boolean;
  /** Pointed at or focused: the action buttons are drawn for this row only. */
  active: boolean;
  tabbable: boolean;
  editing: boolean;
  mine: boolean;
  canDelete: boolean;
  time: Time;
  onAction(action: MessageAction, m: ChatMessageDto): void;
  onEditEnd(): void;
}

/** Drawn again only when its own message or state changes, however long the conversation is. */
export const MessageRow = memo(function MessageRow({
  message: m,
  continued,
  active,
  tabbable,
  editing,
  mine,
  canDelete,
  time,
  onAction,
  onEditEnd,
}: MessageRowProps) {
  const t = useTranslations('chat');
  const deleted = m.deletedAt !== null || m.body === null;
  return (
    <div
      role="article"
      className={cx('ch-m', continued && 'is-continued', active && 'is-active')}
      data-key={m.clientId}
      data-seq={m.seq}
      data-testid="chat-message"
      tabIndex={tabbable ? 0 : -1}
      aria-label={t('messageLabel', { name: m.author.displayName, time: time.time(m.createdAt) })}
    >
      <Gutter author={m.author} at={m.createdAt} continued={continued} time={time} />
      <div className="ch-m-main">
        {continued ? null : <Who author={m.author} at={m.createdAt} time={time} />}
        {editing && m.body ? (
          <EditBox message={m} onEnd={onEditEnd} />
        ) : deleted ? (
          <p className="ch-deleted">{t('deleted')}</p>
        ) : (
          <div className="ch-text" dir="auto">
            <RichView doc={m.body as unknown as RichNode} />
            {m.editedAt ? (
              <span className="ch-edited" title={time.full(m.editedAt)}>
                {t('edited')}
              </span>
            ) : null}
          </div>
        )}
      </div>
      {active && !editing && !deleted ? (
        <div className="ch-acts" role="toolbar" aria-label={t('actions.label')}>
          <Act icon="copy" label={t('actions.copy')} onClick={() => onAction('copy', m)} />
          {mine ? (
            <Act icon="edit" label={t('actions.edit')} onClick={() => onAction('edit', m)} />
          ) : null}
          {canDelete ? (
            <Act icon="trash" label={t('actions.delete')} onClick={() => onAction('delete', m)} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

function Act({
  icon,
  label,
  onClick,
}: {
  icon: 'copy' | 'edit' | 'trash';
  label: string;
  onClick(): void;
}) {
  return (
    <button type="button" className="ch-act" aria-label={label} title={label} onClick={onClick}>
      <Icon name={icon} size={17} />
    </button>
  );
}

function Gutter({
  author,
  at,
  continued,
  time,
}: {
  author: ChatPersonDto;
  at: string;
  continued: boolean;
  time: Time;
}) {
  return continued ? (
    <time className="ch-m-time2" dateTime={at}>
      {time.time(at)}
    </time>
  ) : (
    <Avatar
      decorative
      className="ch-av"
      name={author.displayName}
      color={colorFor(author.userId)}
    />
  );
}

function Who({ author, at, time }: { author: ChatPersonDto; at: string; time: Time }) {
  return (
    <div className="ch-who">
      <b>
        <bdi>{author.displayName}</bdi>
      </b>
      <time dateTime={at} title={time.full(at) || undefined}>
        {time.time(at)}
      </time>
    </div>
  );
}

function EditBox({ message: m, onEnd }: { message: ChatMessageDto; onEnd(): void }) {
  const t = useTranslations('chat');
  const store = useStore();
  const errors = useChatError();
  const [busy, setBusy] = useState(false);
  const search = useCallback((q: string) => store.api.people(q, m.channelId), [store, m.channelId]);
  const save = async (body: RichDoc) => {
    if (JSON.stringify(body) === JSON.stringify(m.body)) return onEnd();
    setBusy(true);
    try {
      await store.edit(m, body);
      onEnd();
    } catch (e) {
      errors.toast(e);
      setBusy(false);
    }
  };
  return (
    <ChatEditor
      label={t('actions.edit')}
      placeholder=""
      initial={m.body}
      searchPeople={search}
      onSubmit={(d) => void save(d)}
      onCancel={onEnd}
      submitLabel={t('save')}
      autoFocus
      keepAfterSubmit
      busy={busy}
      testId="chat-edit"
    />
  );
}

/** A message on its way. It keeps the key of the stored one, so nothing moves when the server confirms it. */
export const PendingRow = memo(function PendingRow({
  pending: p,
  me,
  continued,
  time,
  onRetry,
  onDiscard,
}: {
  pending: PendingMessage;
  me: ChatPersonDto;
  continued: boolean;
  time: Time;
  onRetry(clientId: string): void;
  onDiscard(clientId: string): void;
}) {
  const t = useTranslations('chat');
  return (
    <div
      role="article"
      className={cx('ch-m is-pending', continued && 'is-continued', p.failed && 'is-failed')}
      data-key={p.clientId}
      data-testid="chat-message"
      aria-label={t('messageLabel', { name: me.displayName, time: time.time(p.createdAt) })}
    >
      <Gutter author={me} at={p.createdAt} continued={continued} time={time} />
      <div className="ch-m-main">
        {continued ? null : <Who author={me} at={p.createdAt} time={time} />}
        <div className="ch-text" dir="auto">
          <RichView doc={p.body as unknown as RichNode} />
        </div>
        {p.failed ? (
          <div className="ch-fail" role="alert">
            <span>{t('notSent')}</span>
            <button type="button" onClick={() => onRetry(p.clientId)}>
              {t('sendAgain')}
            </button>
            <button type="button" onClick={() => onDiscard(p.clientId)}>
              {t('discard')}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
});
