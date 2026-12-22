'use client';

import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { Badge, Button, Drawer, Icon, Menu, type BadgeTone, type MenuEntry } from '@plan/ui';
import {
  confirmActionAction,
  createConversationAction,
  getConversationAction,
  listConversationsAction,
  rejectActionAction,
} from '../../app/assistant/actions';
import {
  contextFromPath,
  createSseParser,
  resultLink,
  type AssistantAction,
  type AssistantActionStatus,
  type AssistantConversation,
  type AssistantDetail,
  type AssistantEvent,
  type AssistantLocale,
} from '../../lib/api/assistant';
import { hasPermission } from '../../lib/permissions';
import { useSession } from '../../lib/session-context';
import './assistant.css';
import { Markdown } from './markdown';

/** One row of the thread. */
export type ThreadItem =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'assistant'; id: string; text: string }
  | { kind: 'tool'; id: string; name: string; ok: boolean | null }
  | { kind: 'action'; id: string; action: AssistantAction }
  | { kind: 'error'; id: string; text: string };

const TONE: Record<AssistantActionStatus, BadgeTone> = {
  pending: 'amber',
  running: 'amber',
  confirmed: 'green',
  rejected: 'gray',
  expired: 'gray',
  failed: 'red',
};

/** The thread of a stored conversation: messages and action cards in time order (action notes live in the card). */
export function threadFrom(detail: AssistantDetail): ThreadItem[] {
  const items: { at: string; item: ThreadItem }[] = [];
  for (const m of detail.messages) {
    if (m.role === 'user')
      items.push({ at: m.createdAt, item: { kind: 'user', id: m.id, text: m.text ?? '' } });
    else if (m.role === 'assistant') {
      if (m.text)
        items.push({ at: m.createdAt, item: { kind: 'assistant', id: m.id, text: m.text } });
    } else if (!m.actionId && m.toolName) {
      const prepared = detail.actions.some(
        (a) =>
          a.tool === m.toolName &&
          Math.abs(Date.parse(a.createdAt) - Date.parse(m.createdAt)) < 5_000,
      );
      if (!prepared)
        items.push({
          at: m.createdAt,
          item: { kind: 'tool', id: m.id, name: m.toolName, ok: m.ok },
        });
    }
  }
  for (const a of detail.actions)
    items.push({ at: a.createdAt, item: { kind: 'action', id: a.id, action: a } });
  return items.sort((x, y) => x.at.localeCompare(y.at)).map((x) => x.item);
}

/** Visible when the organization has `ai` and `ai.agent` on and the person holds `ai.use`. */
export function assistantEnabled(
  flags: readonly string[],
  permissions: readonly string[],
): boolean {
  return flags.includes('ai') && flags.includes('ai.agent') && hasPermission(permissions, 'ai.use');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The tool error code of a failed action, if any. */
export function failureCode(result: unknown): string | null {
  const code = (result as { error?: unknown } | null)?.error;
  return typeof code === 'string' ? code : null;
}

let seq = 0;
const nextId = () => `local-${++seq}`;

/** Arguments people recognise, shown with a translated label; ids, lists and objects are never shown. */
export const CARD_FIELDS = [
  'title',
  'name',
  'body',
  'text',
  'description',
  'minutes',
  'date',
  'startDate',
  'dueDate',
  'priority',
  'decision',
  'note',
] as const;

export function cardRows(args: Record<string, unknown>): [string, string][] {
  return CARD_FIELDS.flatMap((k) => {
    const v = args[k];
    if (typeof v !== 'string' && typeof v !== 'number') return [];
    const text = String(v).trim();
    return text && !UUID.test(text) ? [[k, text] as [string, string]] : [];
  });
}

function ArgsPreview({ args }: { args: Record<string, unknown> }) {
  const t = useTranslations('assistant.fields');
  const rows = cardRows(args);
  if (rows.length === 0) return null;
  return (
    <dl className="as-args">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{t(k)}</dt>
          <dd dir="auto">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function ActionCard({
  action,
  busy,
  onConfirm,
  onReject,
}: {
  action: AssistantAction;
  busy: boolean;
  onConfirm: () => void;
  onReject: () => void;
}) {
  const t = useTranslations('assistant');
  const link = action.status === 'confirmed' ? resultLink(action.tool, action.result) : null;
  return (
    <div className="as-card" data-testid="assistant-action" data-status={action.status}>
      <div className="as-card-head">
        <Icon name="bolt" size={15} />
        <span className="as-card-title">
          {t(action.status === 'pending' ? 'actionTitle' : 'actionTitleDecided')}
        </span>
        <Badge tone={TONE[action.status]}>{t(`status.${action.status}`)}</Badge>
      </div>
      <p className="as-card-summary" dir="auto">
        {action.summary}
      </p>
      <ArgsPreview args={action.args} />
      {action.status === 'pending' ? (
        <div className="as-card-actions">
          <Button size="sm" variant="primary" onClick={onConfirm} disabled={busy}>
            {t('confirm')}
          </Button>
          <Button size="sm" onClick={onReject} disabled={busy}>
            {t('cancel')}
          </Button>
        </div>
      ) : null}
      {action.status === 'failed' ? (
        <p className="as-card-reason" dir="auto">
          {t(
            ['NOT_FOUND', 'FORBIDDEN'].includes(failureCode(action.result) ?? '')
              ? 'failedReason.access'
              : 'failedReason.other',
          )}
        </p>
      ) : null}
      {link ? (
        <Link className="as-link" href={link}>
          {t('openResult')}
          <Icon name="arrowRight" size={14} flip />
        </Link>
      ) : null}
    </div>
  );
}

/** "Ask Plane": the top-bar button, `Alt+J`, and the side sheet with the conversation (full screen on phones). */
export function Assistant() {
  const session = useSession();
  if (!assistantEnabled(session.featureFlags, session.permissions) || session.mock) return null;
  return <AssistantPanel csrfToken={session.csrfToken} />;
}

function AssistantPanel({ csrfToken }: { csrfToken: string | undefined }) {
  const t = useTranslations('assistant');
  const locale = useLocale() as AssistantLocale;
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<AssistantConversation[]>([]);
  const [items, setItems] = useState<ThreadItem[]>([]);
  const [text, setText] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyJ') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    threadRef.current?.lastElementChild?.scrollIntoView({ block: 'end' });
  }, [items]);

  const refreshList = useCallback(async () => {
    const res = await listConversationsAction();
    if (res.ok) setConversations(res.data);
  }, []);

  useEffect(() => {
    if (open) void refreshList();
  }, [open, refreshList]);

  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const load = async (id: string) => {
    const res = await getConversationAction(id);
    if (!res.ok) return;
    setConversationId(id);
    setItems(threadFrom(res.data));
  };

  const newChat = () => {
    setConversationId(null);
    setItems([]);
    inputRef.current?.focus();
  };

  const push = (item: ThreadItem) => setItems((prev) => [...prev, item]);
  const patch = (fn: (prev: ThreadItem[]) => ThreadItem[]) => setItems(fn);

  const apply = (e: AssistantEvent) => {
    if (e.type === 'token') push({ kind: 'assistant', id: nextId(), text: e.text });
    else if (e.type === 'tool_call') push({ kind: 'tool', id: nextId(), name: e.name, ok: null });
    else if (e.type === 'tool_result')
      patch((prev) => {
        const i = prev.findLastIndex(
          (x) => x.kind === 'tool' && x.name === e.name && x.ok === null,
        );
        if (i === -1) return prev;
        const next = [...prev];
        next[i] = { ...(prev[i] as Extract<ThreadItem, { kind: 'tool' }>), ok: e.ok };
        return next;
      });
    else if (e.type === 'action_pending')
      patch((prev) => [
        ...prev.filter((x) => !(x.kind === 'tool' && x.name === e.action.tool && x.ok === null)),
        { kind: 'action', id: e.action.id, action: e.action },
      ]);
    else if (e.type === 'error') push({ kind: 'error', id: nextId(), text: e.message });
  };

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const message = text.trim();
    if (!message || streaming) return;
    setStreaming(true);
    setText('');
    push({ kind: 'user', id: nextId(), text: message });
    try {
      let id = conversationId;
      if (!id) {
        const created = await createConversationAction();
        if (!created.ok) throw new Error(created.error.code);
        id = created.data.id;
        setConversationId(id);
      }
      const res = await fetch('/assistant/stream', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
        },
        body: JSON.stringify({
          conversationId: id,
          text: message,
          locale,
          context: contextFromPath(pathname),
        }),
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
        const code = body?.error?.code;
        push({
          kind: 'error',
          id: nextId(),
          text: code === 'AI_AGENT_DAILY_CAP' ? t('dailyCap') : t('error'),
        });
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parse = createSseParser();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const ev of parse(decoder.decode(value, { stream: true }))) apply(ev);
      }
      void refreshList();
    } catch {
      push({ kind: 'error', id: nextId(), text: t('error') });
    } finally {
      setStreaming(false);
      inputRef.current?.focus();
    }
  };

  const decide = async (action: AssistantAction, confirm: boolean) => {
    setBusyAction(action.id);
    const res = confirm
      ? await confirmActionAction(action.id, locale)
      : await rejectActionAction(action.id, locale);
    setBusyAction(null);
    if (!res.ok) {
      const code = res.error.code;
      push({
        kind: 'error',
        id: nextId(),
        text:
          code === 'AI_ACTION_EXPIRED'
            ? t('expired')
            : code === 'AI_ACTION_NOT_PENDING'
              ? t('decided')
              : t('error'),
      });
      if (conversationId) void load(conversationId);
      return;
    }
    const decided = res.data.action;
    patch((prev) =>
      prev.map((x) => (x.kind === 'action' && x.id === decided.id ? { ...x, action: decided } : x)),
    );
    if (res.data.followUp) push({ kind: 'assistant', id: nextId(), text: res.data.followUp });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  const history: MenuEntry[] = conversations.length
    ? conversations.map<MenuEntry>((c) => ({
        id: c.id,
        label: c.title,
        checked: c.id === conversationId,
        onSelect: () => void load(c.id),
      }))
    : [{ type: 'label', id: 'none', label: t('noHistory') }];

  return (
    <>
      <Button
        ref={triggerRef}
        variant="ghost"
        id="assistant-open"
        title={`${t('open')} (Alt+J)`}
        aria-keyshortcuts="Alt+J"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Icon name="sparkles" size={16} />
        <span className="tb-collapse">{t('open')}</span>
      </Button>
      <Drawer
        open={open}
        onClose={close}
        title={t('title')}
        closeLabel={t('close')}
        className="as-drawer"
        initialFocus={inputRef}
        footer={
          <form className="as-composer" onSubmit={send}>
            <label htmlFor="assistant-input" className="sr-only">
              {t('placeholder')}
            </label>
            <textarea
              id="assistant-input"
              ref={inputRef}
              rows={2}
              dir="auto"
              maxLength={4000}
              value={text}
              placeholder={t('placeholder')}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
            />
            <Button
              type="submit"
              variant="primary"
              iconOnly
              aria-label={t('send')}
              disabled={streaming || !text.trim()}
            >
              <Icon name="send" size={16} flip />
            </Button>
          </form>
        }
      >
        <div className="as-panel">
          <div className="as-bar">
            <Button size="sm" onClick={newChat} disabled={streaming}>
              <Icon name="plus" size={14} />
              {t('newChat')}
            </Button>
            <Menu
              label={t('history')}
              trigger={
                <Button size="sm" variant="ghost">
                  <Icon name="history" size={14} />
                  {t('history')}
                </Button>
              }
              items={history}
            />
          </div>
          <div className="as-thread" ref={threadRef} aria-live="polite" aria-busy={streaming}>
            {items.length === 0 ? (
              <div className="as-empty">
                <Icon name="sparkles" size={20} />
                <p>{t('emptyTitle')}</p>
                <ul>
                  {(['example1', 'example2', 'example3'] as const).map((k) => (
                    <li key={k}>
                      <button type="button" className="as-example" onClick={() => setText(t(k))}>
                        {t(k)}
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="as-note">{t('note')}</p>
              </div>
            ) : null}
            {items.map((item) =>
              item.kind === 'user' ? (
                <div key={item.id} className="as-msg as-user" dir="auto">
                  {item.text}
                </div>
              ) : item.kind === 'assistant' ? (
                <div key={item.id} className="as-msg as-bot" dir="auto">
                  <Markdown text={item.text} />
                </div>
              ) : item.kind === 'tool' ? (
                <div
                  key={item.id}
                  className="as-chip"
                  data-ok={item.ok === null ? 'pending' : String(item.ok)}
                >
                  <Icon name={item.ok === false ? 'alert' : 'check'} size={12} />
                  {t('used', { name: item.name })}
                </div>
              ) : item.kind === 'action' ? (
                <ActionCard
                  key={item.id}
                  action={item.action}
                  busy={busyAction === item.id}
                  onConfirm={() => void decide(item.action, true)}
                  onReject={() => void decide(item.action, false)}
                />
              ) : (
                <div key={item.id} className="as-error" role="alert">
                  {item.text}
                </div>
              ),
            )}
            {streaming ? (
              <div className="as-thinking" aria-label={t('thinking')}>
                <span />
                <span />
                <span />
              </div>
            ) : null}
          </div>
        </div>
      </Drawer>
    </>
  );
}
