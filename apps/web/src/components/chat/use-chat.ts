'use client';

import { useLocale, useTranslations } from 'next-intl';
import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import type { ChatChannelDto, ChatPersonDto, ChatTaskCardDto } from '@plan/validation';
import { useToast } from '@plan/ui';
import { intlLocaleOf, type Locale } from '../../i18n/config';
import { ChatError } from '../../lib/chat/api';
import type { ChatStore, Conversation, DraftFile, Thread } from '../../lib/chat/store';

const StoreContext = createContext<ChatStore | null>(null);
export const ChatStoreProvider = StoreContext.Provider;

export function useStore(): ChatStore {
  const s = useContext(StoreContext);
  if (!s) throw new Error('chat components need <ChatStoreProvider>');
  return s;
}

/** Reads one thing of the store and renders again only when that thing changed. */
function useChat<T>(store: ChatStore, key: string, read: () => T): T {
  const subscribe = useCallback((l: () => void) => store.subscribe(key, l), [store, key]);
  return useSyncExternalStore(subscribe, read, read);
}

export const useChannels = (store: ChatStore): readonly ChatChannelDto[] | null =>
  useChat(store, 'list', () => store.channels);
export const useChannelsFailed = (store: ChatStore): boolean =>
  useChat(store, 'list', () => store.channelsFailed);
export const useChannel = (store: ChatStore, id: string): ChatChannelDto | undefined =>
  useChat(store, 'list', () => store.channel(id));
export const useConversation = (store: ChatStore, id: string): Conversation =>
  useChat(store, id, () => store.conversation(id));
export const useThread = (store: ChatStore, root: string): Thread =>
  useChat(store, `thread:${root}`, () => store.thread(root));
export const useTaskCard = (store: ChatStore, id: string): ChatTaskCardDto | null | undefined =>
  useChat(store, `task:${id}`, () => store.taskCard(id));
export const useDraftFiles = (store: ChatStore, draft: string): readonly DraftFile[] =>
  useChat(store, `files:${draft}`, () => store.files(draft));
export const useTyping = (store: ChatStore, draft: string): readonly ChatPersonDto[] =>
  useChat(store, `typing:${draft}`, () => store.typing(draft));
/** A green dot: this person has Plane open somewhere now. */
export const useOnline = (store: ChatStore, userId: string | undefined): boolean =>
  useChat(store, 'online', () => userId !== undefined && store.online.has(userId));
export const useLive = (store: ChatStore): boolean => useChat(store, 'live', () => store.live);

const never = () => () => undefined;
/** True while the page is drawn on the server and until the browser took over: the time zone is not known yet. */
export const useIsServer = (): boolean =>
  useSyncExternalStore(
    never,
    () => false,
    () => true,
  );

/** Times in the person's own time zone. The formatters are made once: one costs more than a hundred messages. */
export function useChatTime(): {
  utc: boolean;
  time(iso: string): string;
  day(iso: string): string;
  full(iso: string): string;
} {
  const utc = useIsServer();
  const loc = intlLocaleOf(useLocale() as Locale);
  const t = useTranslations('chat');
  return useMemo(() => {
    const zone = utc ? { timeZone: 'UTC' } : {};
    const time = new Intl.DateTimeFormat(loc, { hour: 'numeric', minute: '2-digit', ...zone });
    const day = new Intl.DateTimeFormat(loc, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      ...zone,
    });
    const old = new Intl.DateTimeFormat(loc, { dateStyle: 'long', ...zone });
    const full = new Intl.DateTimeFormat(loc, { dateStyle: 'full', timeStyle: 'short', ...zone });
    const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    return {
      utc,
      // The server cannot know the local time, and a wrong one that changes is worse than none for a moment.
      time: (iso) => (utc ? '\u00a0' : time.format(new Date(iso))),
      full: (iso) => (utc ? '' : full.format(new Date(iso))),
      day: (iso) => {
        const d = new Date(iso);
        if (utc) return day.format(d);
        const now = new Date();
        const ago = Math.round((midnight(now) - midnight(d)) / 86_400_000);
        if (ago === 0) return t('today');
        if (ago === 1) return t('yesterday');
        return (d.getFullYear() === now.getFullYear() ? day : old).format(d);
      },
    };
  }, [utc, loc, t]);
}

/** Name of a conversation as the person sees it. */
export function useChannelName(): (c: ChatChannelDto) => string {
  const t = useTranslations('chat');
  const loc = useLocale();
  return useCallback(
    (c) => {
      if (c.kind === 'org') return t('everyone');
      if (c.name) return c.name;
      const names = c.people.map((p) => p.displayName);
      return names.length
        ? new Intl.ListFormat(loc, { style: 'narrow', type: 'unit' }).format(names)
        : t('unnamed');
    },
    [t, loc],
  );
}

const KNOWN = [
  'OFFLINE',
  'CHAT_READ_ONLY',
  'CHAT_NAME_TAKEN',
  'CHAT_MESSAGE_DELETED',
  'CHAT_INVALID_BODY',
  'CHAT_INVALID_PEOPLE',
  'CHAT_LAST_ADMIN',
  'CHAT_INVALID_FILES',
  'CHAT_TOO_MANY_REACTIONS',
  'CHAT_TOO_MANY_PINS',
  'CHAT_TOO_MANY_TASKS',
  'STALE_VERSION',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
] as const;

export function useChatError(): { text(e: unknown): string; toast(e: unknown): void } {
  const t = useTranslations('chat.errors');
  const toast = useToast();
  return useMemo(() => {
    const text = (e: unknown) => {
      const code = e instanceof ChatError ? KNOWN.find((k) => k === e.code) : undefined;
      return t(code ?? 'generic');
    };
    return { text, toast: (e) => void toast(text(e), { icon: 'alert', tone: 'red' }) };
  }, [t, toast]);
}
