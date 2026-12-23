'use client';

import { useLocale, useTranslations } from 'next-intl';
import { memo, useCallback, useState } from 'react';
import { Avatar, Icon, Popover, cx, type IconName } from '@plan/ui';
import type { ChatMessageDto, ChatPersonDto, RichDoc, RichNode } from '@plan/validation';
import { colorFor } from '../../lib/auth/session-mapper';
import type { PendingMessage } from '../../lib/chat/store';
import { useFormat } from '../../lib/use-format';
import { RichView } from '../comments/rich-view';
import { Attachments } from './attachments';
import { ChatEditor } from './chat-editor';
import { EmojiPicker } from './emoji-picker';
import { TaskCards, UpdateLine } from './task-card';
import { useChatError, useStore, type useChatTime } from './use-chat';

export type MessageAction =
  'react' | 'reply' | 'pin' | 'task' | 'copy' | 'link' | 'edit' | 'delete';
type Time = ReturnType<typeof useChatTime>;

export interface MessageRowProps {
  message: ChatMessageDto;
  continued: boolean;
  me: string;
  /** Pointed at or focused: the action buttons are drawn for this row only. */
  active: boolean;
  tabbable: boolean;
  editing: boolean;
  /** React, pin, answer. */
  canWrite: boolean;
  canDelete: boolean;
  /** Drawn in the thread, which has no threads of its own. */
  inThread: boolean;
  /** Somebody just came here through a link or a search. */
  found?: boolean;
  time: Time;
  onAction(action: MessageAction, m: ChatMessageDto, emoji?: string): void;
  onHold(m: ChatMessageDto, on: boolean): void;
  onEditEnd(): void;
}

/** A pasted log or document: only its beginning is shown until somebody wants the rest. */
const isLong = (text: string | null): boolean =>
  text !== null && (text.length > 2500 || text.split('\n', 25).length === 25);

/** Drawn again only when its own message or state changes, however long the conversation is. */
export const MessageRow = memo(function MessageRow({
  message: m,
  continued,
  me,
  active,
  tabbable,
  editing,
  canWrite,
  canDelete,
  inThread,
  found = false,
  time,
  onAction,
  onHold,
  onEditEnd,
}: MessageRowProps) {
  const t = useTranslations('chat');
  const [whole, setWhole] = useState(false);
  const deleted = m.deletedAt !== null || m.body === null;
  const mine = m.author.userId === me;
  // A line about the project is nobody's own words, whoever caused it.
  const own = mine && !m.update;
  return (
    <div
      role="article"
      className={cx(
        'ch-m',
        own && 'is-mine',
        continued && 'is-continued',
        active && 'is-active',
        m.pinned && !deleted && 'is-pinned',
        found && 'is-found',
        m.update && !deleted && 'is-update',
      )}
      data-key={m.clientId}
      data-seq={m.seq}
      data-testid="chat-message"
      tabIndex={tabbable ? 0 : -1}
      aria-label={t('messageLabel', { name: m.author.displayName, time: time.time(m.createdAt) })}
    >
      {own ? null : m.update && !deleted ? (
        <span />
      ) : (
        <Gutter author={m.author} at={m.createdAt} continued={continued} time={time} />
      )}
      <div className="ch-m-main">
        {m.pinned && !deleted ? (
          <p className="ch-pinned">
            <Icon name="pin" size={13} />
            {t('pinnedBy', { name: m.pinned.by.displayName })}
          </p>
        ) : null}
        {continued || (m.update && !deleted) ? null : (
          <Who author={own ? null : m.author} at={m.createdAt} time={time} />
        )}
        {editing && m.body ? (
          <EditBox message={m} onEnd={onEditEnd} />
        ) : deleted ? (
          <p className="ch-deleted">{t('deleted')}</p>
        ) : m.update ? (
          <UpdateLine message={m} time={time} />
        ) : m.text || m.editedAt ? (
          <>
            <div
              className={cx('ch-text', isLong(m.text) && !whole && 'is-cut')}
              dir="auto"
              title={own && continued ? time.full(m.createdAt) || undefined : undefined}
            >
              <RichView doc={m.body as unknown as RichNode} />
              {m.editedAt ? (
                <span className="ch-edited" title={time.full(m.editedAt)}>
                  {t('edited')}
                </span>
              ) : null}
            </div>
            {isLong(m.text) ? (
              <button
                type="button"
                className="ch-whole"
                aria-expanded={whole}
                onClick={() => setWhole((v) => !v)}
              >
                {whole ? t('showLess') : t('showMore')}
              </button>
            ) : null}
          </>
        ) : null}
        {deleted ? null : <Attachments files={m.attachments} message={m} />}
        {deleted ? null : <TaskCards message={m} />}
        {deleted || !m.reactions.length ? null : (
          <Reactions
            message={m}
            me={me}
            disabled={!canWrite}
            onToggle={(emoji) => onAction('react', m, emoji)}
          />
        )}
        {inThread || m.replyCount === 0 ? null : (
          <ThreadLine message={m} time={time} onOpen={() => onAction('reply', m)} />
        )}
      </div>
      {active && !editing && !deleted ? (
        <div className="ch-acts" role="toolbar" aria-label={t('actions.label')}>
          {canWrite ? (
            <>
              {(inThread ? ['👍'] : ['👍', '✅']).map((e) => (
                <button
                  key={e}
                  type="button"
                  className="ch-act"
                  aria-label={t('actions.reactWith', { emoji: e })}
                  title={t('actions.reactWith', { emoji: e })}
                  onClick={() => onAction('react', m, e)}
                >
                  <span aria-hidden="true">{e}</span>
                </button>
              ))}
              <MoreEmoji message={m} onAction={onAction} onHold={onHold} />
              {inThread ? null : (
                <Act
                  icon="message"
                  label={t('actions.reply')}
                  onClick={() => onAction('reply', m)}
                />
              )}
              <Act
                icon="pin"
                label={m.pinned ? t('actions.unpin') : t('actions.pin')}
                pressed={m.pinned !== null}
                onClick={() => onAction('pin', m)}
              />
              {m.update ? null : (
                <Act
                  icon="checkSquare"
                  label={t('actions.task')}
                  onClick={() => onAction('task', m)}
                />
              )}
            </>
          ) : null}
          {m.text ? (
            <Act icon="copy" label={t('actions.copy')} onClick={() => onAction('copy', m)} />
          ) : null}
          <Act icon="link" label={t('actions.link')} onClick={() => onAction('link', m)} />
          {mine && canWrite && !m.update ? (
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

function MoreEmoji({
  message: m,
  onAction,
  onHold,
}: Pick<MessageRowProps, 'message' | 'onAction' | 'onHold'>) {
  const t = useTranslations('chat');
  const [open, setOpen] = useState(false);
  const change = (on: boolean) => {
    setOpen(on);
    onHold(m, on);
  };
  return (
    <Popover
      open={open}
      onOpenChange={change}
      label={t('actions.react')}
      className="ch-emoji-pop"
      trigger={
        <button
          type="button"
          className="ch-act"
          aria-label={t('actions.react')}
          title={t('actions.react')}
        >
          <Icon name="smile" size={17} />
        </button>
      }
    >
      <EmojiPicker
        onPick={(e) => {
          change(false);
          onAction('react', m, e);
        }}
      />
    </Popover>
  );
}

function Reactions({
  message: m,
  me,
  disabled,
  onToggle,
}: {
  message: ChatMessageDto;
  me: string;
  disabled: boolean;
  onToggle(emoji: string): void;
}) {
  const t = useTranslations('chat');
  const f = useFormat();
  const locale = useLocale();
  return (
    <div className="ch-reactions">
      {m.reactions.map((r) => {
        const names = new Intl.ListFormat(locale).format(r.users.map((u) => u.displayName));
        return (
          <button
            key={r.emoji}
            type="button"
            className="ch-reaction"
            data-testid="chat-reaction"
            aria-pressed={r.users.some((u) => u.userId === me)}
            title={names}
            disabled={disabled}
            onClick={() => onToggle(r.emoji)}
          >
            <span>{r.emoji}</span>
            <span>{f.num(r.users.length)}</span>
            <span className="sr-only">{t('reacted', { names })}</span>
          </button>
        );
      })}
    </div>
  );
}

function ThreadLine({
  message: m,
  time,
  onOpen,
}: {
  message: ChatMessageDto;
  time: Time;
  onOpen(): void;
}) {
  const t = useTranslations('chat');
  return (
    <button
      type="button"
      className="ch-thread-line"
      data-testid="chat-thread-line"
      onClick={onOpen}
    >
      <span className="ch-stack">
        {m.replyUsers.map((u) => (
          <Avatar
            key={u.userId}
            decorative
            size="sm"
            className="ch-av-s"
            name={u.displayName}
            color={colorFor(u.userId)}
          />
        ))}
      </span>
      <b>{t('replies', { count: m.replyCount })}</b>
      {m.lastReplyAt ? (
        <span>
          {t('lastReply', { when: `${time.day(m.lastReplyAt)} ${time.time(m.lastReplyAt)}` })}
        </span>
      ) : null}
    </button>
  );
}

function Act({
  icon,
  label,
  pressed,
  onClick,
}: {
  icon: IconName;
  label: string;
  pressed?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      className="ch-act"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={onClick}
    >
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

/** Own messages show only the time: their side and colour say whose they are. */
function Who({ author, at, time }: { author: ChatPersonDto | null; at: string; time: Time }) {
  return (
    <div className="ch-who">
      {author ? (
        <b>
          <bdi>{author.displayName}</bdi>
        </b>
      ) : null}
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
  const errors = useChatError();
  return (
    <div
      role="article"
      className={cx(
        'ch-m is-mine is-pending',
        continued && 'is-continued',
        p.failed && 'is-failed',
      )}
      data-key={p.clientId}
      data-testid="chat-message"
      aria-label={t('messageLabel', { name: me.displayName, time: time.time(p.createdAt) })}
    >
      <div className="ch-m-main">
        {continued ? null : <Who author={null} at={p.createdAt} time={time} />}
        {p.body.content?.length ? (
          <div className="ch-text" dir="auto">
            <RichView doc={p.body as unknown as RichNode} />
          </div>
        ) : null}
        <Attachments files={p.files} />
        {p.failed ? (
          <div className="ch-fail" role="alert">
            <span>
              {t('notSent')}
              {p.refusal ? ` ${errors.text(p.refusal)}` : null}
            </span>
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
