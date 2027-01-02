import { describe, expect, it, vi } from 'vitest';
import { callUnsubscribe } from './api';

const answer = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('callUnsubscribe', () => {
  it('sends the token as it is, without credentials', async () => {
    const f = answer(200, { category: 'mention' });
    const res = await callUnsubscribe('http://api/api/v1', 'POST', 'v1.a&b', { 'x-a': '1' }, f);
    expect(res).toEqual({ kind: 'ok', category: 'mention' });
    const [url, init] = vi.mocked(f).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api/api/v1/notifications/unsubscribe?token=v1.a%26b');
    expect(init.method).toBe('POST');
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
  });

  it('tells a bad link from a service that is down', async () => {
    const call = (f: typeof fetch) => callUnsubscribe('http://api', 'GET', 't', {}, f);
    expect(await call(answer(400, {}))).toEqual({ kind: 'invalid' });
    expect(await call(answer(429, {}))).toEqual({ kind: 'unavailable' });
    expect(await call(answer(200, { category: 'x' }))).toEqual({ kind: 'unavailable' });
    expect(
      await call((async () => {
        throw new Error('down');
      }) as unknown as typeof fetch),
    ).toEqual({ kind: 'unavailable' });
  });
});
