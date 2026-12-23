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
  type RealtimeSocket,
  type RealtimeTicket,
  type SocketFactory,
} from '../../lib/notifications/realtime';

type CreatedListener = (item: NotificationItem) => void;
/** A feature that shares this tab's single socket instead of opening its own (chat). */
export interface LiveFeature {
  /** Subscribed on every (re)connection. */
  room: { type: string; id: string };
  /** `rejoin` subscribes again (the set of rooms behind `room` changed) and ends when the server confirmed. */
  handlers: Record<string, (data: unknown, rejoin: () => Promise<void>) => void>;
  /** True (with a way to send) once the room is joined, false when the connection ends. */
  onStatus(live: boolean, emit?: (event: string, data: unknown) => void): void;
}

/** Events passed on to the feature that listens for them. */
const FEATURE_EVENTS = [
  'chat.message',
  'chat.message_changed',
  'chat.read',
  'chat.channels',
  'chat.file',
  'resource.typing',
];

type ReadListener = (change: { id?: string; all?: boolean; readAt?: string | null }) => void;

interface NotificationsContextValue {
  unread: number;
  setUnread(count: number): void;
  live: boolean;
  onCreated(listener: CreatedListener): () => void;
  onRead(listener: ReadListener): () => void;
  /** Uses the tab's socket for one more feature; returns how to stop. */
  attach(feature: LiveFeature): () => void;
}

const NotificationsContext = createContext<NotificationsContextValue | null>(null);

const FALLBACK: NotificationsContextValue = {
  unread: 0,
  setUnread: () => undefined,
  live: false,
  onCreated: () => () => undefined,
  onRead: () => () => undefined,
  attach: () => () => undefined,
};

export const useNotifications = (): NotificationsContextValue =>
  useContext(NotificationsContext) ?? FALLBACK;

async function defaultFetchTicket(): Promise<RealtimeTicket | null> {
  const res = await fetch('/rt/ticket', { cache: 'no-store', credentials: 'same-origin' });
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
  const features = useRef(new Set<LiveFeature>());
  const socket = useRef<RealtimeSocket | null>(null);

  const join = useCallback(
    (feature: LiveFeature, on: RealtimeSocket) =>
      new Promise<void>((resolve) => {
        on.emit?.('subscribe', feature.room, (ack: { ok?: boolean } | undefined) => {
          if (socket.current === on && features.current.has(feature))
            feature.onStatus(ack?.ok === true, (event, data) => void on.emit?.(event, data));
          resolve();
        });
      }),
    [],
  );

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
        onConnect: (s) => {
          socket.current = s;
          features.current.forEach((f) => void join(f, s));
        },
        onStatus: (connected) => {
          setLive(connected);
          if (connected) return;
          socket.current = null;
          features.current.forEach((f) => f.onStatus(false));
        },
        handlers: {
          ...Object.fromEntries(
            FEATURE_EVENTS.map((event) => [
              event,
              (data: unknown) =>
                features.current.forEach((f) =>
                  f.handlers[event]?.(data, async () => {
                    if (socket.current) await join(f, socket.current);
                  }),
                ),
            ]),
          ),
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
  }, [realtime, locale, toast, join]);

  const onCreated = useCallback((l: CreatedListener) => {
    created.current.add(l);
    return () => void created.current.delete(l);
  }, []);
  const onRead = useCallback((l: ReadListener) => {
    read.current.add(l);
    return () => void read.current.delete(l);
  }, []);

  const attach = useCallback(
    (feature: LiveFeature) => {
      features.current.add(feature);
      if (socket.current) void join(feature, socket.current);
      return () => void features.current.delete(feature);
    },
    [join],
  );

  const value = useMemo(
    () => ({ unread, setUnread, live, onCreated, onRead, attach }),
    [unread, live, onCreated, onRead, attach],
  );
  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}
