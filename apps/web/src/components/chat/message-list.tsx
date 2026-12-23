'use client';

import { useTranslations } from 'next-intl';
import {
  Fragment,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { Button, Icon, Modal, cx, useConfirm, useToast } from '@plan/ui';
import type { ChatChannelDto, ChatMessageDto } from '@plan/validation';
import {
  NEWEST,
  buildRows,
  dayOf,
  docToText,
  moveWindow,
  visibleRange,
  type Window,
} from '../../lib/chat/rows';
import { MessageRow, PendingRow, type MessageAction } from './message-row';
import { useChatError, useChatTime, useConversation, useStore } from './use-chat';

export interface MessageListHandle {
  toBottom(): void;
  editLast(): void;
}

/** Closer to the end than this counts as reading the newest message. */
const BOTTOM_PX = 48;
/** More of the conversation is prepared this far before the edge is reached. */
const aheadPx = (range: number) => Math.min(900, Math.max(120, range / 4));
const LONG_PRESS_MS = 450;

/**
 * The messages. The scroll box is a reversed column: the browser itself keeps the newest message in view, also in the
 * server's first paint, and older messages added at the top never move what is being read. Only a part of a long
 * conversation is in the page (see lib/chat/rows), so a year of messages scrolls like a day.
 */
export function MessageList({
  channelId: id,
  channel,
  name,
  handle,
  onWrite,
}: {
  channelId: string;
  channel: ChatChannelDto | undefined;
  name: string;
  handle: { current: MessageListHandle | null };
  onWrite(): void;
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const conv = useConversation(store, id);
  const time = useChatTime();
  const confirm = useConfirm();
  const toast = useToast();
  const errors = useChatError();
  const me = store.me;

  const box = useRef<HTMLDivElement>(null);
  const [win, setWin] = useState<Window>(NEWEST);
  const [follow, setFollow] = useState(true);
  const [far, setFar] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [tabKey, setTabKey] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [sheet, setSheet] = useState<ChatMessageDto | null>(null);
  // Where "new messages" starts. Kept while reading, although the badge is cleared at once.
  const [newAfter, setNewAfter] = useState<number | null>(() =>
    channel && channel.unread > 0 ? channel.lastReadSeq : null,
  );

  const { items, pending, status } = conv;
  const [start, end] = visibleRange(items, win, follow);
  const rows = useMemo(
    () =>
      buildRows(items, [start, end], {
        utc: time.utc,
        newAfter,
        me: me.userId,
        hasOlder: conv.hasOlder,
      }),
    [items, start, end, time.utc, newAfter, me.userId, conv.hasOlder],
  );
  const atEnd = end === items.length;

  // What the event handlers need, without making them new on every message.
  const now = useRef({ items, range: [start, end] as [number, number], follow, win, conv });
  now.current = { items, range: [start, end], follow, win, conv };

  // ---- scrolling -------------------------------------------------------------------------------

  /** The message at the top of the view and where it is, to hold it there when something changes below it. */
  const anchor = useRef<{ key: string; top: number } | null>(null);
  const scrolledAt = useRef(0);
  const frame = useRef(0);

  const holdPlace = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const line = r.top + 24;
    const at = document
      .elementFromPoint?.(r.left + r.width / 2, line)
      ?.closest<HTMLElement>('[data-key]');
    // A day line or the spinner may be there: then the first message below it. Without a message to hold, the view
    // would stay at the very top when older messages are added, and nothing would ask for the next ones.
    const hit =
      at && el.contains(at)
        ? at
        : [...el.querySelectorAll<HTMLElement>('[data-key]')].find(
            (row) => row.getBoundingClientRect().bottom > line,
          );
    anchor.current = hit
      ? { key: hit.dataset.key!, top: hit.getBoundingClientRect().top - r.top }
      : null;
  }, []);

  /** Adds messages to the page (or asks the server for older ones) before the edge comes into view. */
  const fill = useCallback(() => {
    const el = box.current;
    if (!el || el.clientHeight === 0) return;
    const { items: all, range, conv: c } = now.current;
    const fromEnd = Math.abs(el.scrollTop);
    const scrollable = el.scrollHeight - el.clientHeight;
    const ahead = aheadPx(scrollable);
    if (scrollable - fromEnd < ahead) {
      const next = moveWindow(all, range, 'up');
      if (next) setWin(next);
      else if (c.hasOlder) void store.loadOlder(id);
    } else if (fromEnd < ahead && range[1] < all.length) {
      const next = moveWindow(all, range, 'down');
      if (next) setWin(next);
    }
  }, [store, id]);

  const onScroll = useCallback(() => {
    scrolledAt.current = performance.now();
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const el = box.current;
      if (!el) return;
      const { items: all, range, follow: was, win: w } = now.current;
      const fromEnd = Math.abs(el.scrollTop);
      const bottom = fromEnd < BOTTOM_PX && range[1] === all.length;
      if (bottom !== was) {
        setFollow(bottom);
        // Leaving the end: the first message in the page stays the first one while new ones arrive.
        if (!bottom && w.from === null && all[range[0]])
          setWin({ from: all[range[0]]!.seq, to: w.to });
      }
      setFar(fromEnd > el.clientHeight * 1.5);
      holdPlace();
      fill();
    });
  }, [fill, holdPlace]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const lastKey = pending.at(-1)?.clientId ?? items.at(-1)?.clientId;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (follow) {
      if (el.scrollTop !== 0) el.scrollTop = 0;
      return;
    }
    const a = anchor.current;
    if (!a) return;
    const row = el.querySelector<HTMLElement>(`[data-key="${CSS.escape(a.key)}"]`);
    if (!row) return;
    const moved = row.getBoundingClientRect().top - el.getBoundingClientRect().top - a.top;
    if (Math.abs(moved) > 0.5) el.scrollTop += moved;
  }, [follow, rows, pending, lastKey]);

  // After more messages arrived the view may still be near the edge (short messages, tall screen).
  useEffect(fill, [fill, start, end, conv.loadingOlder, status]);

  // Opening with more unread messages than fit: start reading at the first one.
  const placed = useRef(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (placed.current || !el || status !== 'ready' || el.clientHeight === 0) return;
    placed.current = true;
    const mark = el.querySelector<HTMLElement>('[data-new]');
    if (!mark) return;
    const above = mark.getBoundingClientRect().top - el.getBoundingClientRect().top;
    if (above < 0) {
      el.scrollTop += above - 56;
      setFollow(false);
      holdPlace();
    }
  }, [status, holdPlace]);

  const toBottom = useCallback(() => {
    setWin(NEWEST);
    setFollow(true);
    setFar(false);
    if (box.current) box.current.scrollTop = 0;
  }, []);

  // ---- reading ---------------------------------------------------------------------------------

  const unread = channel?.unread ?? 0;
  const lastSeq = channel?.lastSeq ?? 0;
  const lastRead = channel?.lastReadSeq ?? 0;
  /** The newest message is in front of the person (and not behind the list on a phone, or in another tab). */
  const reading = useCallback(
    () =>
      now.current.follow &&
      now.current.conv.status === 'ready' &&
      (box.current?.clientHeight ?? 0) > 0 &&
      document.visibilityState === 'visible' &&
      document.hasFocus(),
    [],
  );
  const readNow = useCallback(() => {
    if (reading()) store.markRead(id);
  }, [reading, store, id]);
  useEffect(readNow, [readNow, follow, status, lastSeq, unread]);
  useEffect(() => {
    window.addEventListener('focus', readNow);
    document.addEventListener('visibilitychange', readNow);
    window.addEventListener('resize', readNow);
    return () => {
      window.removeEventListener('focus', readNow);
      document.removeEventListener('visibilitychange', readNow);
      window.removeEventListener('resize', readNow);
    };
  }, [readNow]);
  // Messages that arrive while the person looks elsewhere get their own "new" line.
  const seen = useRef(unread);
  useEffect(() => {
    if (seen.current === 0 && unread > 0 && !reading()) setNewAfter(lastRead);
    seen.current = unread;
  }, [unread, lastRead, reading]);

  // Screen readers hear a message of somebody else once, not the whole list when it changes.
  const [spoken, setSpoken] = useState('');
  const announced = useRef<number | null>(null);
  useEffect(() => {
    const m = items.at(-1);
    if (!m || status !== 'ready') return;
    const before = announced.current;
    announced.current = m.seq;
    if (before === null || m.seq <= before || m.author.userId === me.userId || !m.body) return;
    setSpoken(`${m.author.displayName}: ${docToText(m.body).slice(0, 200)}`);
  }, [items, status, me.userId]);

  // ---- actions ---------------------------------------------------------------------------------

  const endEdit = useCallback(() => {
    setEditing(null);
    onWrite();
  }, [onWrite]);
  const onAction = useCallback(
    (action: MessageAction, m: ChatMessageDto) => {
      setSheet(null);
      if (action === 'edit') return setEditing(m.clientId);
      if (action === 'copy') {
        navigator.clipboard.writeText(docToText(m.body)).then(
          () => toast(t('copied')),
          () => toast(t('copyFailed'), { icon: 'alert', tone: 'red' }),
        );
        return;
      }
      void confirm({
        title: t('delete.title'),
        text: t('delete.text'),
        confirmLabel: t('delete.confirm'),
        cancelLabel: t('cancel'),
        danger: true,
      }).then(async (ok) => {
        if (!ok) return;
        try {
          await store.remove(m);
        } catch (e) {
          errors.toast(e);
        }
      });
    },
    [confirm, errors, store, t, toast],
  );
  const onRetry = useCallback((c: string) => store.retry(id, c), [store, id]);
  const onDiscard = useCallback((c: string) => store.discard(id, c), [store, id]);

  useImperativeHandle(
    handle,
    () => ({
      toBottom: () => {
        setNewAfter(null);
        toBottom();
      },
      editLast: () => {
        const mine = [...now.current.items]
          .reverse()
          .find((m) => m.author.userId === me.userId && !m.deletedAt);
        if (!mine) return;
        // Only a message that is in the page can be edited in place.
        const [s] = now.current.range;
        if (mine.seq >= (now.current.items[s]?.seq ?? 0)) setEditing(mine.clientId);
      },
    }),
    [toBottom, me.userId],
  );

  const keyAt = (target: EventTarget): string | null =>
    (target as Element).closest?.<HTMLElement>('[data-seq]')?.dataset.key ?? null;

  const onPointerOver = (e: PointerEvent) => {
    // Rows that pass under a still pointer while scrolling are not being pointed at.
    if (e.pointerType !== 'mouse' || performance.now() - scrolledAt.current < 120) return;
    const key = keyAt(e.target);
    if (key !== active) setActive(key);
  };

  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopPress = () => clearTimeout(press.current);
  useEffect(() => () => clearTimeout(press.current), []);
  const onPointerDown = (e: PointerEvent) => {
    stopPress();
    if (e.pointerType === 'mouse' || (e.target as Element).closest('a,button,.ch-editor')) return;
    const key = keyAt(e.target);
    const m = items.find((x) => x.clientId === key);
    if (!m || m.deletedAt) return;
    press.current = setTimeout(() => setSheet(m), LONG_PRESS_MS);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const row = e.target as HTMLElement;
    if (!row.matches('[data-seq]') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const all = [...(box.current?.querySelectorAll<HTMLElement>('[data-seq]') ?? [])];
      const next = all[all.indexOf(row) + (e.key === 'ArrowUp' ? -1 : 1)];
      if (next) next.focus();
      else if (e.key === 'ArrowDown') onWrite();
    }
  };

  const canManage = channel?.capabilities.manage ?? false;
  const writable = channel ? !channel.archived : true;
  const firstTab = tabKey && rows.some((r) => r.message.clientId === tabKey) ? tabKey : null;
  const lastRow = rows.at(-1);
  const nothing = status === 'ready' && items.length === 0 && pending.length === 0;

  const pill = (!follow && unread > 0) || far;

  return (
    <div className="ch-body">
      <div
        ref={box}
        className="ch-scroll"
        onScroll={onScroll}
        onPointerOver={onPointerOver}
        onPointerLeave={() => setActive(null)}
        onPointerDown={onPointerDown}
        onPointerUp={stopPress}
        onPointerCancel={stopPress}
        onPointerMove={(e) => {
          if (e.pointerType !== 'mouse' && Math.abs(e.movementX) + Math.abs(e.movementY) > 4)
            stopPress();
        }}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          const key = keyAt(e.target);
          if (!key) return;
          setTabKey(key);
          if (e.target.matches(':focus-visible')) setActive(key);
        }}
        data-testid="chat-scroll"
      >
        <div className="ch-msgs" role="log" aria-live="off" aria-label={t('messagesIn', { name })}>
          {status === 'idle' || status === 'loading' ? (
            <Placeholder />
          ) : start === 0 && !conv.hasOlder ? (
            <div className={cx('ch-intro', nothing && 'is-empty')}>
              <h3>{t('introTitle', { name })}</h3>
              <p>{t(introKey(channel))}</p>
              {nothing && writable ? (
                <Button variant="dark" size="sm" onClick={onWrite}>
                  {t('writeFirst')}
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="ch-older" aria-hidden="true">
              <span className="spin" />
            </div>
          )}
          {rows.map((r) => {
            const m = r.message;
            const mine = m.author.userId === me.userId;
            return (
              <Fragment key={m.clientId}>
                {r.newDay ? (
                  <div className="ch-day">
                    <span>{time.day(m.createdAt)}</span>
                  </div>
                ) : null}
                {r.firstNew ? (
                  <div className="ch-day is-new" data-new="" data-testid="chat-new-line">
                    <span>{t('newMessages')}</span>
                  </div>
                ) : null}
                <MessageRow
                  message={m}
                  continued={r.continued}
                  active={active === m.clientId}
                  tabbable={firstTab ? firstTab === m.clientId : r === lastRow}
                  editing={editing === m.clientId}
                  mine={mine && writable}
                  canDelete={writable && (mine || canManage)}
                  time={time}
                  onAction={onAction}
                  onEditEnd={endEdit}
                />
              </Fragment>
            );
          })}
          {atEnd
            ? pending.map((p, i) => {
                const last = i === 0 ? lastRow?.message : undefined;
                const same = i > 0 || last?.author.userId === me.userId;
                const before = i > 0 ? pending[i - 1]!.createdAt : last?.createdAt;
                const newDay = !before || dayOf(before, time.utc) !== dayOf(p.createdAt, time.utc);
                return (
                  <Fragment key={p.clientId}>
                    {newDay ? (
                      <div className="ch-day">
                        <span>{time.day(p.createdAt)}</span>
                      </div>
                    ) : null}
                    <PendingRow
                      pending={p}
                      me={me}
                      time={time}
                      continued={
                        same && !newDay && Date.parse(p.createdAt) - Date.parse(before) < 5 * 60_000
                      }
                      onRetry={onRetry}
                      onDiscard={onDiscard}
                    />
                  </Fragment>
                );
              })
            : null}
        </div>
      </div>
      <button
        type="button"
        className={cx('ch-pill', !pill && 'is-off')}
        tabIndex={pill ? 0 : -1}
        aria-hidden={!pill}
        onClick={toBottom}
        data-testid="chat-to-bottom"
      >
        <Icon name="arrowDown" size={15} />
        {unread > 0 ? t('newCount', { count: unread }) : t('toNewest')}
      </button>
      <div className="sr-only" role="status" aria-live="polite">
        {spoken}
      </div>
      {sheet ? (
        <Modal
          open
          title={sheet.author.displayName}
          closeLabel={t('close')}
          className="ch-sheet"
          onClose={() => setSheet(null)}
        >
          <div className="ch-sheet-items">
            <Button variant="ghost" icon="copy" onClick={() => onAction('copy', sheet)}>
              {t('actions.copy')}
            </Button>
            {writable && sheet.author.userId === me.userId ? (
              <Button variant="ghost" icon="edit" onClick={() => onAction('edit', sheet)}>
                {t('actions.edit')}
              </Button>
            ) : null}
            {writable && (sheet.author.userId === me.userId || canManage) ? (
              <Button variant="ghost" icon="trash" onClick={() => onAction('delete', sheet)}>
                {t('actions.delete')}
              </Button>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function introKey(c: ChatChannelDto | undefined) {
  if (c?.kind === 'org') return 'intro.org' as const;
  if (c?.kind === 'project') return 'intro.project' as const;
  if (c?.kind === 'dm' || c?.kind === 'group') return 'intro.direct' as const;
  return c?.visibility === 'private' ? ('intro.private' as const) : ('intro.public' as const);
}

const WIDTHS = [70, 45, 85, 60, 40, 75, 52];
function Placeholder() {
  return (
    <div aria-hidden="true" data-testid="chat-loading">
      {WIDTHS.map((w) => (
        <div key={w} className="ch-sk">
          <i className="skeleton" />
          <div>
            <i className="skeleton" style={{ width: 120 }} />
            <i className="skeleton" style={{ width: `${w}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
