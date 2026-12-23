'use client';

import { useTranslations } from 'next-intl';
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Button, Modal, useConfirm, useToast } from '@plan/ui';
import type { ChatChannelDto, ChatMessageDto } from '@plan/validation';
import { openChannel } from '../../lib/chat/navigate';
import { docToText } from '../../lib/chat/rows';
import type { MessageAction } from './message-row';
import { EmojiPicker } from './emoji-picker';
import { useChatError, useStore } from './use-chat';

const TaskDialog = lazy(() => import('./task-dialog'));
const LONG_PRESS_MS = 450;
export const QUICK = ['👍', '✅', '❤️', '😂', '👀', '🎉'];

/**
 * Everything a person does with a message in a list of messages: pointing at it, the keyboard, a long press on a phone,
 * and the actions themselves. The conversation and the thread beside it share it.
 */
export function useMessageActions({
  box,
  items,
  channel,
  thread,
  onWrite,
}: {
  box: RefObject<HTMLElement | null>;
  items: readonly ChatMessageDto[];
  channel: ChatChannelDto | undefined;
  /** The thread these messages are in. */
  thread: string | null;
  onWrite(): void;
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const confirm = useConfirm();
  const toast = useToast();
  const errors = useChatError();
  const [pointed, setPointed] = useState<string | null>(null);
  /** The row whose emoji picker is open keeps its buttons although the pointer left it. */
  const [held, setHeld] = useState<string | null>(null);
  const [tabKey, setTabKey] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [sheet, setSheet] = useState<ChatMessageDto | null>(null);
  const [asking, setAsking] = useState<ChatMessageDto | null>(null);
  const scrolledAt = useRef(0);

  const me = store.me.userId;
  const canWrite = channel ? channel.capabilities.post && !channel.archived : true;
  const canManage = channel?.capabilities.manage ?? false;

  const onEditEnd = useCallback(() => {
    setEditing(null);
    onWrite();
  }, [onWrite]);

  const onAction = useCallback(
    (action: MessageAction, m: ChatMessageDto, emoji?: string) => {
      setSheet(null);
      const attempt = (p: Promise<unknown>) => void p.catch((e: unknown) => errors.toast(e));
      switch (action) {
        case 'react':
          if (emoji) attempt(store.react(m, emoji));
          return;
        case 'reply':
          openChannel(m.channelId, { side: m.id });
          return;
        case 'pin':
          attempt(
            store.pin(m, !m.pinned).then(() => toast(m.pinned ? t('unpinned') : t('pinned'))),
          );
          return;
        case 'edit':
          setEditing(m.clientId);
          return;
        case 'task':
          setAsking(m);
          return;
        case 'copy':
        case 'link': {
          const at = m.parentId ? `side=${m.parentId}` : `m=${m.seq}`;
          const text =
            action === 'copy'
              ? docToText(m.body)
              : `${window.location.origin}/chat/${m.channelId}?${at}`;
          const write = navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('none'));
          write.then(
            () => toast(action === 'copy' ? t('copied') : t('linkCopied')),
            () => toast(t('copyFailed'), { icon: 'alert', tone: 'red' }),
          );
          return;
        }
        case 'delete':
          void confirm({
            title: t('delete.title'),
            text: t('delete.text'),
            confirmLabel: t('delete.confirm'),
            cancelLabel: t('cancel'),
            danger: true,
          }).then((ok) => ok && attempt(store.remove(m)));
      }
    },
    [confirm, errors, store, t, toast],
  );
  const onHold = useCallback(
    (m: ChatMessageDto, on: boolean) =>
      setHeld((h) => (on ? m.clientId : h === m.clientId ? null : h)),
    [],
  );

  const keyAt = (target: EventTarget): string | null =>
    (target as Element).closest?.<HTMLElement>('[data-seq]')?.dataset.key ?? null;

  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopPress = () => clearTimeout(press.current);
  useEffect(() => () => clearTimeout(press.current), []);

  const handlers = {
    onPointerOver: (e: PointerEvent) => {
      // Rows that pass under a still pointer while scrolling are not being pointed at.
      if (e.pointerType !== 'mouse' || performance.now() - scrolledAt.current < 120) return;
      const key = keyAt(e.target);
      if (key !== pointed) setPointed(key);
    },
    onPointerLeave: () => setPointed(null),
    onPointerDown: (e: PointerEvent) => {
      stopPress();
      if (e.pointerType === 'mouse' || (e.target as Element).closest('a,button,.ch-editor')) return;
      const key = keyAt(e.target);
      const m = items.find((x) => x.clientId === key);
      if (!m || m.deletedAt) return;
      press.current = setTimeout(() => setSheet(m), LONG_PRESS_MS);
    },
    onPointerUp: stopPress,
    onPointerCancel: stopPress,
    onPointerMove: (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' && Math.abs(e.movementX) + Math.abs(e.movementY) > 4)
        stopPress();
    },
    onKeyDown: (e: KeyboardEvent) => {
      const row = e.target as HTMLElement;
      if (!row.matches('[data-seq]') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const all = [...(box.current?.querySelectorAll<HTMLElement>('[data-seq]') ?? [])];
      const next = all[all.indexOf(row) + (e.key === 'ArrowUp' ? -1 : 1)];
      if (next) next.focus();
      else if (e.key === 'ArrowDown') onWrite();
    },
    onFocus: (e: FocusEvent) => {
      const key = keyAt(e.target);
      if (!key) return;
      setTabKey(key);
      if (e.target.matches(':focus-visible')) setPointed(key);
    },
  };

  const tabbed = tabKey !== null && items.some((m) => m.clientId === tabKey) ? tabKey : null;
  /** What one row needs to know; `last` is the row Tab reaches first. */
  const rowProps = (m: ChatMessageDto, last: boolean) => ({
    me,
    active: (held ?? pointed) === m.clientId,
    tabbable: tabbed ? tabbed === m.clientId : last,
    editing: editing === m.clientId,
    canWrite,
    canDelete: canWrite && (m.author.userId === me || canManage),
    inThread: thread !== null,
    onAction,
    onHold,
    onEditEnd,
  });

  const act = (
    action: MessageAction,
    icon: Parameters<typeof Button>[0]['icon'],
    label: string,
  ) => (
    <Button variant="ghost" icon={icon} onClick={() => sheet && onAction(action, sheet)}>
      {label}
    </Button>
  );
  const element: ReactNode = sheet ? (
    <Modal
      open
      title={sheet.author.displayName}
      closeLabel={t('close')}
      className="ch-sheet"
      onClose={() => setSheet(null)}
    >
      <div className="ch-sheet-items">
        {canWrite ? (
          <>
            <div className="ch-sheet-quick">
              {QUICK.map((e) => (
                <button key={e} type="button" onClick={() => onAction('react', sheet, e)}>
                  {e}
                </button>
              ))}
            </div>
            <details className="ch-sheet-more">
              <summary>{t('emoji.all')}</summary>
              <EmojiPicker onPick={(e) => onAction('react', sheet, e)} />
            </details>
            {thread === null ? act('reply', 'message', t('actions.reply')) : null}
            {act('pin', 'pin', sheet.pinned ? t('actions.unpin') : t('actions.pin'))}
            {sheet.update ? null : act('task', 'checkSquare', t('actions.task'))}
          </>
        ) : null}
        {sheet.text ? act('copy', 'copy', t('actions.copy')) : null}
        {act('link', 'link', t('actions.link'))}
        {canWrite && sheet.author.userId === me && !sheet.update
          ? act('edit', 'edit', t('actions.edit'))
          : null}
        {canWrite && (sheet.author.userId === me || canManage)
          ? act('delete', 'trash', t('actions.delete'))
          : null}
      </div>
    </Modal>
  ) : null;

  return {
    handlers,
    rowProps,
    sheet: (
      <>
        {element}
        {asking ? (
          <Suspense fallback={null}>
            <TaskDialog message={asking} onClose={() => setAsking(null)} />
          </Suspense>
        ) : null}
      </>
    ),
    setEditing,
    scrolled: () => (scrolledAt.current = performance.now()),
  };
}
