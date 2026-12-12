'use client';

import { useEffect, useRef } from 'react';
import {
  connectRealtime,
  type RealtimeSocket,
  type RealtimeTicket,
} from '../../lib/notifications/realtime';

type EmittingSocket = RealtimeSocket & {
  emit(event: string, ...args: unknown[]): unknown;
};

async function fetchTicket(): Promise<RealtimeTicket | null> {
  const res = await fetch('/realtime/ticket', { cache: 'no-store', credentials: 'same-origin' });
  if (res.status === 401 || res.status === 404) return null;
  if (!res.ok) throw new Error(`ticket: HTTP ${res.status}`);
  return (await res.json()) as RealtimeTicket;
}

/**
 * Subscribes to one resource's room and calls `onEvent` for each `comment.*` push (ids only: the caller
 * refetches through the authorized REST read). Without realtime (signed out, API down) it silently does nothing.
 */
export function useResourceLive(
  type: string,
  id: string,
  onEvent: (event: string) => void,
  enabled = true,
): void {
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    if (!enabled) return;
    let connection: { close(): void } | undefined;
    let cancelled = false;
    void import('socket.io-client').then(({ io }) => {
      if (cancelled) return;
      connection = connectRealtime({
        fetchTicket,
        createSocket: (url, options) => {
          const socket = io(url, options) as unknown as EmittingSocket;
          socket.on('connect', () => {
            socket.emit('subscribe', { type, id });
          });
          return socket;
        },
        handlers: Object.fromEntries(
          ['comment.created', 'comment.updated', 'comment.deleted'].map((event) => [
            event,
            (data: unknown) => {
              const d = data as { resourceType?: string; resourceId?: string } | null;
              if (d?.resourceType === type && d.resourceId === id) handler.current(event);
            },
          ]),
        ),
      });
    });
    return () => {
      cancelled = true;
      connection?.close();
    };
  }, [type, id, enabled]);
}
