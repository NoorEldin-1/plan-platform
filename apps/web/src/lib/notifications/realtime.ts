/** What `GET /rt/ticket` returns: a short-lived access token and where to connect. */
export interface RealtimeTicket {
  token: string;
  orgId: string;
  /** Origin of the API, e.g. http://localhost:4000 */
  url: string;
  /** Socket.IO path on that origin. */
  path: string;
}

export interface RealtimeSocket {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  emit?(event: string, ...args: unknown[]): unknown;
  disconnect(): unknown;
}

export type SocketFactory = (
  url: string,
  options: {
    path: string;
    transports: string[];
    reconnection: false;
    auth: { token: string; orgId: string };
  },
) => RealtimeSocket;

export interface ConnectOptions {
  /** `null` = no realtime for this session (signed out, mock). Throwing = retry later. */
  fetchTicket(): Promise<RealtimeTicket | null>;
  createSocket: SocketFactory;
  /** Server events by name (`notification.created`, ...). */
  handlers: Record<string, (data: unknown) => void>;
  onStatus?(connected: boolean): void;
  /** Every new connection, before anything arrives: the place to subscribe to rooms. */
  onConnect?(socket: RealtimeSocket): void;
  /** Reconnect backoff bounds (ms). */
  backoff?: { minMs: number; maxMs: number };
}

/**
 * Keeps one authenticated socket open: fetches a fresh ticket for every connection (the API ends a socket when
 * its token expires or the membership is suspended, and never accepts a stale token), and reconnects with
 * exponential backoff. `close()` stops everything. It never throws into the caller.
 */
export function connectRealtime(options: ConnectOptions): { close(): void } {
  const { minMs, maxMs } = options.backoff ?? { minMs: 1000, maxMs: 30_000 };
  let closed = false;
  let socket: RealtimeSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = minMs;

  const schedule = (): void => {
    if (closed) return;
    timer = setTimeout(() => void open(), delay);
    delay = Math.min(delay * 2, maxMs);
  };

  async function open(): Promise<void> {
    if (closed) return;
    let ticket: RealtimeTicket | null;
    try {
      ticket = await options.fetchTicket();
    } catch {
      schedule();
      return;
    }
    if (closed || !ticket) return;
    const current = options.createSocket(ticket.url, {
      path: ticket.path,
      transports: ['websocket'],
      reconnection: false,
      auth: { token: ticket.token, orgId: ticket.orgId },
    });
    socket = current;
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      options.onStatus?.(false);
      current.disconnect();
      schedule();
    };
    current.on('connect', () => {
      delay = minMs;
      options.onConnect?.(current);
      options.onStatus?.(true);
    });
    current.on('disconnect', end);
    current.on('connect_error', end);
    for (const [event, handler] of Object.entries(options.handlers)) {
      current.on(event, (data) => {
        try {
          handler(data);
        } catch {
          // A broken handler must not kill the connection.
        }
      });
    }
  }

  void open();
  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      socket?.disconnect();
      options.onStatus?.(false);
    },
  };
}
