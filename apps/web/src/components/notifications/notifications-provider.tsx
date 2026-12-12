'use client';

import { useLocale } from 'next-intl';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useToast } from '@plan/ui';
import type { NotificationItem } from '../../lib/notifications/model';
import { textOf } from '../../lib/notifications/model';
import {
  connectRealtime,
  type RealtimeTicket,
  type SocketFactory,
} from '../../lib/notifications/realtime';

type CreatedListener = (item: NotificationItem) => void;
type ReadListener = (change: { id?: string; all?: boolean; readAt?: string | null }) => void;

interface NotificationsContextValue {
  unread: number;
  setUnread(count: number): void;
  live: boolean;
  onCreated(listener: CreatedListener): () => void;
  onRead(listener: ReadListener): () => void;
}

const NotificationsContext = createContext<NotificationsContextValue | null>(null);

const FALLBACK: NotificationsContextValue = {
  unread: 0,
  setUnread: () => undefined,
  live: false,
  onCreated: () => () => undefined,
  onRead: () => () => undefined,
};

export const useNotifications = (): NotificationsContextValue =>
  useContext(NotificationsContext) ?? FALLBACK;

async function defaultFetchTicket(): Promise<RealtimeTicket | null> {
  const res = await fetch('/realtime/ticket', { cache: 'no-store', credentials: 'same-origin' });
  if (res.status === 401 || res.status === 404) return null; // signed out / no realtime for this session
  if (!res.ok) throw new Error(`ticket: HTTP ${res.status}`);
  return (await res.json()) as RealtimeTicket;
}

async function defaultSocketFactory(): Promise<SocketFactory> {
  const { io } = await import('socket.io-client');
  return (url, options) => io(url, options) as unknown as ReturnType<SocketFactory>;
}

/**
 * Unread count for the bell plus the live channel. The server renders the initial count; while the socket is
 * open, pushes keep it current (and a toast announces a new notification). Without realtime (mock session, API
 * unreachable) everything still works from the REST data; the bell just refreshes on navigation.
 */
export function NotificationsProvider({
  initialUnread,
  realtime,
  children,
}: {
  initialUnread: number;
  /** False for sessions that have no API behind them (dev-tools mock). */
  realtime: boolean;
  children: ReactNode;
}) {
  const locale = useLocale();
  const toast = useToast();
  const [unread, setUnread] = useState(initialUnread);
  const [live, setLive] = useState(false);
  const created = useRef(new Set<CreatedListener>());
  const read = useRef(new Set<ReadListener>());

  // A navigation re-renders the layout with a fresh server count.
  useEffect(() => setUnread(initialUnread), [initialUnread]);

  useEffect(() => {
    if (!realtime) return;
    let connection: { close(): void } | undefined;
    let cancelled = false;
    void defaultSocketFactory().then((createSocket) => {
      if (cancelled) return;
      connection = connectRealtime({
        fetchTicket: defaultFetchTicket,
        createSocket,
        onStatus: setLive,
        handlers: {
          'notification.created': (data) => {
            const d = data as { notification?: NotificationItem; unreadCount?: number };
            if (!d.notification) return;
            if (typeof d.unreadCount === 'number') setUnread(d.unreadCount);
            created.current.forEach((l) => l(d.notification!));
            toast(textOf(d.notification.title, locale), { icon: 'bell', tone: 'blue' });
          },
          'notification.read': (data) => {
            const d = data as {
              id?: string;
              all?: boolean;
              readAt?: string | null;
              unreadCount?: number;
            };
            if (typeof d.unreadCount === 'number') setUnread(d.unreadCount);
            read.current.forEach((l) => l(d));
          },
        },
      });
    });
    return () => {
      cancelled = true;
      connection?.close();
    };
  }, [realtime, locale, toast]);

  const onCreated = useCallback((l: CreatedListener) => {
    created.current.add(l);
    return () => void created.current.delete(l);
  }, []);
  const onRead = useCallback((l: ReadListener) => {
    read.current.add(l);
    return () => void read.current.delete(l);
  }, []);

  const value = useMemo(
    () => ({ unread, setUnread, live, onCreated, onRead }),
    [unread, live, onCreated, onRead],
  );
  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}
