'use client';

import { useTranslations } from 'next-intl';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, EmptyState, ErrorState } from '@plan/ui';
import { buildRows } from '../../lib/chat/rows';
import type { ChatEditorHandle } from './chat-editor';
import { Composer } from './composer';
import { MessageRow, PendingRow } from './message-row';
import type { Target } from './message-list';
import { SidePanel } from './side-panel';
import { useChannel, useChatTime, useConversation, useStore, useThread } from './use-chat';
import { useMessageActions } from './use-message-actions';

/** Answers in the page at first and per step; a thread is rarely longer. */
const PART = 100;

/** The answers to one message, beside the conversation (over it on a small screen). */
export function ThreadPanel({
  channelId,
  root,
  target,
  onClose,
}: {
  channelId: string;
  root: string;
  target: Target | null;
  onClose(): void;
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const thread = useThread(store, root);
  const channel = useChannel(store, channelId);
  const { pending: waiting, status: conversation } = useConversation(store, channelId);
  const time = useChatTime();
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<ChatEditorHandle | null>(null);
  const [shown, setShown] = useState(PART);
  const [found, setFound] = useState<string | null>(null);

  // Also when the conversation was read again from the start: its threads were dropped with it.
  useEffect(() => void store.openThread(channelId, root), [store, channelId, root, conversation]);

  const all = useMemo(
    () => (thread.root ? [thread.root, ...thread.items] : thread.items),
    [thread.root, thread.items],
  );
  const start = Math.max(0, thread.items.length - shown);
  const rows = useMemo(
    () =>
      buildRows(thread.items, [start, thread.items.length], {
        utc: time.utc,
        newAfter: null,
        me: store.me.userId,
        hasOlder: false,
      }),
    [thread.items, start, time.utc, store.me.userId],
  );
  const pending = useMemo(() => waiting.filter((p) => p.parentId === root), [waiting, root]);
  const write = useCallback(() => editor.current?.focus(), []);
  const acts = useMessageActions({ box, items: all, channel, thread: root, onWrite: write });

  useEffect(() => {
    if (!target || thread.status !== 'ready') return;
    const i = thread.items.findIndex((m) => m.id === target.id);
    if (i < 0) return;
    if (i < start) {
      setShown(thread.items.length - i + 10);
      return;
    }
    const key = thread.items[i]!.clientId;
    box.current
      ?.querySelector(`[data-key="${CSS.escape(key)}"]`)
      ?.scrollIntoView({ block: 'center' });
    setFound(key);
    const timer = setTimeout(() => setFound(null), 2400);
    return () => clearTimeout(timer);
  }, [target, thread.status]);

  const first = thread.root;
  const canWrite =
    !!channel &&
    channel.capabilities.post &&
    !channel.archived &&
    (channel.joined || channel.kind !== 'channel') &&
    !first?.deletedAt;
  const last = rows.at(-1)?.message;
  return (
    <SidePanel title={t('thread')} onClose={onClose} testId="chat-thread">
      {thread.status === 'gone' ? (
        <div className="ch-center">
          <EmptyState icon="message" title={t('messageGone')} />
        </div>
      ) : thread.status === 'error' ? (
        <div className="ch-center">
          <ErrorState
            title={t('loadFailed')}
            retryLabel={t('retry')}
            onRetry={() => void store.openThread(channelId, root)}
          />
        </div>
      ) : (
        <div ref={box} className="ch-scroll" onScroll={acts.scrolled} {...acts.handlers}>
          <div className="ch-msgs" role="log" aria-live="polite" aria-label={t('thread')}>
            {first ? (
              <>
                <MessageRow
                  message={first}
                  continued={false}
                  time={time}
                  {...acts.rowProps(first, rows.length === 0)}
                />
                <div className="ch-day is-start">
                  <span>
                    {first.replyCount
                      ? t('replies', {
                          count:
                            thread.status === 'ready' ? rowCount(thread.items) : first.replyCount,
                        })
                      : t('noReplies')}
                  </span>
                </div>
              </>
            ) : null}
            {thread.status === 'loading' || thread.status === 'idle' ? (
              <div className="ch-older" aria-hidden="true">
                <span className="spin" />
              </div>
            ) : null}
            {start > 0 ? (
              <div className="ch-older">
                <Button variant="ghost" size="sm" onClick={() => setShown((n) => n + PART)}>
                  {t('earlierReplies')}
                </Button>
              </div>
            ) : null}
            {rows.map((r, i) => (
              <Fragment key={r.message.clientId}>
                {r.newDay && i > 0 ? (
                  <div className="ch-day">
                    <span>{time.day(r.message.createdAt)}</span>
                  </div>
                ) : null}
                <MessageRow
                  message={r.message}
                  continued={r.continued}
                  found={found === r.message.clientId}
                  time={time}
                  {...acts.rowProps(r.message, i === rows.length - 1)}
                />
              </Fragment>
            ))}
            {pending.map((p, i) => (
              <PendingRow
                key={p.clientId}
                pending={p}
                me={store.me}
                time={time}
                continued={i > 0 || last?.author.userId === store.me.userId}
                onRetry={(c) => store.retry(channelId, c)}
                onDiscard={(c) => store.discard(channelId, c)}
              />
            ))}
          </div>
        </div>
      )}
      {thread.status === 'ready' && !canWrite ? (
        <div className="ch-composer">
          <p className="ch-notice">{t('readOnlyNotice')}</p>
        </div>
      ) : thread.status === 'gone' ? null : (
        <Composer
          key={root}
          channelId={channelId}
          thread={root}
          label={t('replyLabel')}
          handle={editor}
          onSent={() => box.current && (box.current.scrollTop = 0)}
          onEditLast={() => {
            const mine = [...thread.items]
              .reverse()
              .find((m) => m.author.userId === store.me.userId && !m.deletedAt);
            if (mine) acts.setEditing(mine.clientId);
          }}
        />
      )}
      {acts.sheet}
    </SidePanel>
  );
}

const rowCount = (items: readonly { deletedAt: string | null }[]): number =>
  items.reduce((n, m) => n + (m.deletedAt ? 0 : 1), 0);
