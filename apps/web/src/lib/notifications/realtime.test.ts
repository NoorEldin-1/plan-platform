import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectRealtime, type RealtimeSocket, type RealtimeTicket } from './realtime';
import { realtimeOrigin } from './realtime-origin';

class FakeSocket implements RealtimeSocket {
  listeners = new Map<string, (...a: unknown[]) => void>();
  disconnected = false;
  constructor(
    readonly url: string,
    readonly options: { auth: { token: string; orgId: string } },
  ) {}
  on(event: string, l: (...a: unknown[]) => void) {
    this.listeners.set(event, l);
  }
  disconnect() {
    this.disconnected = true;
  }
  fire(event: string, ...args: unknown[]) {
    this.listeners.get(event)?.(...args);
  }
}

const ticket = (token: string): RealtimeTicket => ({
  token,
  orgId: 'org-1',
  url: 'http://api.test',
  path: '/realtime',
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('connectRealtime', () => {
  it('connects with a fresh ticket each time and reconnects with backoff after the server ends the socket', async () => {
    const sockets: FakeSocket[] = [];
    let n = 0;
    const fetchTicket = vi.fn(async () => ticket(`tok-${++n}`));
    const status: boolean[] = [];
    const conn = connectRealtime({
      fetchTicket,
      createSocket: (url, options) => (sockets.push(new FakeSocket(url, options)), sockets.at(-1)!),
      handlers: {},
      onStatus: (c) => status.push(c),
      backoff: { minMs: 100, maxMs: 400 },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.options.auth).toEqual({ token: 'tok-1', orgId: 'org-1' });
    sockets[0]!.fire('connect');
    expect(status.at(-1)).toBe(true);

    sockets[0]!.fire('disconnect', 'io server disconnect'); // token expired
    expect(status.at(-1)).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.options.auth.token).toBe('tok-2'); // not the stale one

    sockets[1]!.fire('connect_error', new Error('FORBIDDEN')); // no connect in between: backoff doubles
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets).toHaveLength(3);
    conn.close();
  });

  it('retries when the ticket cannot be fetched and stops quietly when there is none (mock/signed out)', async () => {
    let calls = 0;
    const sockets: FakeSocket[] = [];
    const conn = connectRealtime({
      fetchTicket: async () => {
        calls += 1;
        if (calls === 1) throw new Error('offline');
        return calls === 2 ? ticket('t') : null;
      },
      createSocket: (u, o) => (sockets.push(new FakeSocket(u, o)), sockets.at(-1)!),
      handlers: {},
      backoff: { minMs: 50, maxMs: 50 },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(50);
    expect(sockets).toHaveLength(1);
    sockets[0]!.fire('disconnect');
    await vi.advanceTimersByTimeAsync(50);
    expect(sockets).toHaveLength(1); // ticket was null: no socket, no more retries
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets).toHaveLength(1);
    conn.close();
  });

  it('routes server events to handlers and survives a throwing handler; close() stops reconnecting', async () => {
    const sockets: FakeSocket[] = [];
    const seen: unknown[] = [];
    const conn = connectRealtime({
      fetchTicket: async () => ticket('t'),
      createSocket: (u, o) => (sockets.push(new FakeSocket(u, o)), sockets.at(-1)!),
      handlers: {
        'notification.created': (d) => seen.push(d),
        boom: () => {
          throw new Error('x');
        },
      },
      backoff: { minMs: 10, maxMs: 10 },
    });
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.fire('boom', {});
    sockets[0]!.fire('notification.created', { id: 1 });
    expect(seen).toEqual([{ id: 1 }]);
    conn.close();
    expect(sockets[0]!.disconnected).toBe(true);
    sockets[0]!.fire('disconnect');
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(1);
  });
});

describe('realtimeOrigin', () => {
  it('defaults to the API origin and honours REALTIME_URL', () => {
    expect(realtimeOrigin('http://localhost:4000/api/v1', undefined)).toBe('http://localhost:4000');
    expect(realtimeOrigin('http://localhost:4000/api/v1', ' https://rt.example.com/x ')).toBe(
      'https://rt.example.com',
    );
    expect(realtimeOrigin('http://localhost:4000/api/v1', '')).toBe('http://localhost:4000');
  });
});
