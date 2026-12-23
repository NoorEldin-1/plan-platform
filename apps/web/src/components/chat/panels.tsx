'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Avatar, Button, EmptyState, ErrorState, Icon, Input, cx } from '@plan/ui';
import type { ChatFileDto, ChatMessageDto } from '@plan/validation';
import { colorFor } from '../../lib/auth/session-mapper';
import { openChannel } from '../../lib/chat/navigate';
import { docToText, foundIn } from '../../lib/chat/rows';
import { FileCard } from './attachments';
import { SidePanel } from './side-panel';
import { Summary } from './summary-panel';
import {
  useChannel,
  useChannelName,
  useChannels,
  useChatError,
  useChatTime,
  useConversation,
  useStore,
} from './use-chat';

/** Where there is no room for both, the panel covers the messages, so going to one closes it. */
const covers = () => {
  const conversation = document.querySelector('.ch-conv');
  return conversation !== null && getComputedStyle(conversation).display === 'none';
};

export type PanelKind = 'pins' | 'files' | 'search' | 'summary';

/** Pins, files, search and summary of a conversation. Loaded with the first one that is opened. */
export default function Panel({
  kind,
  channelId,
  onClose,
}: {
  kind: PanelKind;
  channelId: string;
  onClose(): void;
}) {
  const go = useCallback(
    (m: { channelId: string; seq: number }) =>
      openChannel(m.channelId, { seq: m.seq, side: covers() ? null : kind }),
    [kind],
  );
  if (kind === 'pins') return <Pins channelId={channelId} go={go} onClose={onClose} />;
  if (kind === 'files') return <Files channelId={channelId} go={go} onClose={onClose} />;
  if (kind === 'summary') return <Summary channelId={channelId} go={go} onClose={onClose} />;
  return <Search channelId={channelId} go={go} onClose={onClose} />;
}

interface PanelProps {
  channelId: string;
  go(m: { channelId: string; seq: number }): void;
  onClose(): void;
}

/** One loaded list; `again` loads it anew without emptying what is shown. */
function useLoaded<T>(load: () => Promise<T>): { data: T | null; failed: boolean; again(): void } {
  const [state, setState] = useState<{ data: T | null; failed: boolean }>({
    data: null,
    failed: false,
  });
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    load().then(
      (data) => alive && setState({ data, failed: false }),
      () => alive && setState((s) => ({ data: s.data, failed: s.data === null })),
    );
    return () => void (alive = false);
  }, [load, n]);
  return { ...state, again: useCallback(() => setN((x) => x + 1), []) };
}

function Waiting() {
  return (
    <div className="ch-older" aria-hidden="true">
      <span className="spin" />
    </div>
  );
}

/** One message in a list of messages: who, when, the words, and a press leads to it. */
function Hit({
  message: m,
  where,
  children,
  go,
}: {
  message: ChatMessageDto;
  where?: string | undefined;
  children: ReactNode;
  go: PanelProps['go'];
}) {
  const time = useChatTime();
  return (
    <button type="button" className="ch-hit" data-testid="chat-hit" onClick={() => go(m)}>
      <Avatar
        decorative
        className="ch-av"
        name={m.author.displayName}
        color={colorFor(m.author.userId)}
      />
      <span className="ch-hit-main">
        <span className="ch-who">
          <b>
            <bdi>{m.author.displayName}</bdi>
          </b>
          <time dateTime={m.createdAt} title={time.full(m.createdAt) || undefined}>
            {time.day(m.createdAt)} {time.time(m.createdAt)}
          </time>
        </span>
        {where ? (
          <small>
            <bdi>{where}</bdi>
          </small>
        ) : null}
        <span className="ch-hit-text" dir="auto">
          {children}
        </span>
      </span>
    </button>
  );
}

const words = (m: ChatMessageDto): string =>
  docToText(m.body) || m.attachments.map((a) => a.name).join(', ');

function Pins({ channelId, go, onClose }: PanelProps) {
  const t = useTranslations('chat');
  const store = useStore();
  const errors = useChatError();
  const channel = useChannel(store, channelId);
  const { data, failed, again } = useLoaded(
    useCallback(() => store.api.pins(channelId), [store, channelId]),
  );
  // Pinned or unpinned while this is open, here or by somebody else.
  const { items } = useConversation(store, channelId);
  const pinned = useMemo(
    () => items.reduce((s, m) => (m.pinned && !m.deletedAt ? `${s} ${m.id}` : s), ''),
    [items],
  );
  const before = useRef(pinned);
  useEffect(() => {
    if (before.current === pinned) return;
    before.current = pinned;
    again();
  }, [pinned, again]);
  const canWrite = !!channel?.capabilities.post && !channel.archived;
  return (
    <SidePanel title={t('pins.title')} onClose={onClose} testId="chat-pins">
      <div className="ch-side-body">
        {failed ? (
          <ErrorState title={t('loadFailed')} retryLabel={t('retry')} onRetry={again} />
        ) : !data ? (
          <Waiting />
        ) : data.length === 0 ? (
          <EmptyState icon="pin" title={t('pins.none')} description={t('pins.hint')} />
        ) : (
          <ul className="ch-hits">
            {data.map((m) => (
              <li key={m.id}>
                <Hit message={m} go={go}>
                  {words(m)}
                </Hit>
                {canWrite ? (
                  <button
                    type="button"
                    className="ch-act"
                    aria-label={t('actions.unpin')}
                    title={t('actions.unpin')}
                    onClick={() =>
                      void store
                        .pin(m, false)
                        .then(again)
                        .catch((e: unknown) => errors.toast(e))
                    }
                  >
                    <Icon name="x" size={16} />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </SidePanel>
  );
}

function Files({ channelId, go, onClose }: PanelProps) {
  const t = useTranslations('chat');
  const store = useStore();
  const time = useChatTime();
  const [older, setOlder] = useState<{ items: ChatFileDto[]; hasMore: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const { data, failed, again } = useLoaded(
    useCallback(() => store.api.files(channelId), [store, channelId]),
  );
  // A file that was sent or scanned while this is open.
  const { items } = useConversation(store, channelId);
  const sent = useMemo(
    () => items.flatMap((m) => m.attachments.map((a) => a.id + a.status)).join(),
    [items],
  );
  const before = useRef(sent);
  useEffect(() => {
    if (before.current === sent) return;
    before.current = sent;
    again();
  }, [sent, again]);
  const all = useMemo(() => {
    const seen = new Set<string>();
    return [...(data?.items ?? []), ...(older?.items ?? [])].filter(
      (f) => !seen.has(f.id) && seen.add(f.id),
    );
  }, [data, older]);
  const hasMore = older ? older.hasMore : (data?.hasMore ?? false);
  const more = async () => {
    setBusy(true);
    try {
      // The files of one message may be cut in two: ask from that message on, what is known is left out.
      const next = await store.api.files(channelId, all.at(-1)!.seq + 1);
      setOlder((o) => ({ items: [...(o?.items ?? []), ...next.items], hasMore: next.hasMore }));
    } catch {
      // The button stays.
    } finally {
      setBusy(false);
    }
  };
  return (
    <SidePanel title={t('files.title')} onClose={onClose} testId="chat-files">
      <div className="ch-side-body">
        {failed ? (
          <ErrorState title={t('loadFailed')} retryLabel={t('retry')} onRetry={again} />
        ) : !data ? (
          <Waiting />
        ) : all.length === 0 ? (
          <EmptyState icon="paperclip" title={t('files.none')} description={t('files.hint')} />
        ) : (
          <ul className="ch-hits is-files">
            {all.map((f) => (
              <li key={f.id}>
                <FileCard
                  file={f}
                  note={f.status === 'ready' ? undefined : t(`file.${f.status}`)}
                />
                <button
                  type="button"
                  className="ch-link"
                  onClick={() => go({ channelId, seq: f.seq })}
                >
                  {t('files.from', { name: f.author.displayName, when: time.day(f.createdAt) })}
                </button>
              </li>
            ))}
          </ul>
        )}
        {hasMore ? (
          <div className="ch-older">
            <Button variant="ghost" size="sm" loading={busy} onClick={() => void more()}>
              {t('showMore')}
            </Button>
          </div>
        ) : null}
      </div>
    </SidePanel>
  );
}

const WAIT_MS = 250;

function Search({ channelId, go, onClose }: PanelProps) {
  const t = useTranslations('chat');
  const store = useStore();
  const nameOf = useChannelName();
  const channels = useChannels(store);
  const [text, setText] = useState(store.lookedFor.q);
  const [everywhere, setEverywhere] = useState(store.lookedFor.everywhere);
  const [state, setState] = useState<{
    q: string;
    items: ChatMessageDto[];
    hasMore: boolean;
    failed: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [n, setN] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const q = text.trim();
  const scope = everywhere ? undefined : channelId;
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    store.lookedFor = { q: text, everywhere };
    if (q.length < 2) {
      setState(null);
      setBusy(false);
      return;
    }
    let alive = true;
    setBusy(true);
    const timer = setTimeout(() => {
      store.api
        .search({ q, ...(scope ? { channelId: scope } : {}) })
        .then(
          (r) => alive && setState({ q, ...r, failed: false }),
          () => alive && setState({ q, items: [], hasMore: false, failed: true }),
        )
        .finally(() => alive && setBusy(false));
    }, WAIT_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [store, text, q, everywhere, scope, n]);
  const more = async () => {
    if (!state?.items.length) return;
    setBusy(true);
    try {
      const r = await store.api.search({
        q: state.q,
        ...(scope ? { channelId: scope } : {}),
        before: state.items.at(-1)!.createdAt,
      });
      // Other words or another place meanwhile: these belong to the old list.
      setState((s) =>
        s === state ? { ...s, items: [...s.items, ...r.items], hasMore: r.hasMore } : s,
      );
    } catch {
      // The button stays.
    } finally {
      setBusy(false);
    }
  };
  const names = useMemo(
    () => new Map((channels ?? []).map((c) => [c.id, nameOf(c)])),
    [channels, nameOf],
  );
  return (
    <SidePanel title={t('search.title')} onClose={onClose} testId="chat-search">
      <div className="ch-search">
        <Input
          ref={input}
          type="search"
          value={text}
          maxLength={200}
          aria-label={t('search.label')}
          placeholder={t('search.placeholder')}
          onChange={(e) => setText(e.currentTarget.value)}
        />
        <div className="ch-scope" role="group" aria-label={t('search.where')}>
          {[false, true].map((all) => (
            <button
              key={String(all)}
              type="button"
              className="chip"
              aria-pressed={everywhere === all}
              onClick={() => setEverywhere(all)}
            >
              {all ? t('search.everywhere') : t('search.here')}
            </button>
          ))}
        </div>
      </div>
      <div className={cx('ch-side-body', busy && state && 'is-busy')} aria-busy={busy}>
        <p className="sr-only" role="status">
          {state && !busy && !state.failed ? t('search.count', { count: state.items.length }) : ''}
        </p>
        {!state ? (
          busy ? (
            <Waiting />
          ) : (
            <EmptyState icon="search" title={t('search.start')} description={t('search.hint')} />
          )
        ) : state.failed ? (
          <ErrorState
            title={t('searchFailed')}
            retryLabel={t('retry')}
            onRetry={() => setN((x) => x + 1)}
          />
        ) : state.items.length === 0 ? (
          <EmptyState icon="search" title={t('search.none')} description={t('search.noneHint')} />
        ) : (
          <ul className="ch-hits">
            {state.items.map((m) => (
              <li key={m.id}>
                <Hit message={m} go={go} where={everywhere ? names.get(m.channelId) : undefined}>
                  {foundIn(words(m), state.q).map((p, i) =>
                    p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>,
                  )}
                </Hit>
              </li>
            ))}
          </ul>
        )}
        {state?.hasMore ? (
          <div className="ch-older">
            <Button variant="ghost" size="sm" loading={busy} onClick={() => void more()}>
              {t('showMore')}
            </Button>
          </div>
        ) : null}
      </div>
    </SidePanel>
  );
}
