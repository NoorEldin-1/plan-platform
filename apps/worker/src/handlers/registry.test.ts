import { describe, expect, it } from 'vitest';
import { INVITATION_EVENT_TYPES } from '@plan/notifications';
import { createInvitationEmailHandler } from './invitation-email.js';
import { HandlerRegistry } from './registry.js';
import { PermanentDeliveryError } from '../errors.js';
import { createInMemoryLedger } from '@plan/notifications';
import { handlerFor, record } from '../testing/fakes.js';

describe('HandlerRegistry', () => {
  it('routes by event type', () => {
    const a = handlerFor(['a.created', 'a.updated']);
    const b = handlerFor(['b.created']);
    const r = new HandlerRegistry().register(a).register(b);
    expect(r.get('a.updated')).toBe(a);
    expect(r.get('b.created')).toBe(b);
    expect(r.get('c.created')).toBeUndefined();
    expect(r.has('a.created')).toBe(true);
    expect(r.has('nope')).toBe(false);
    expect(r.eventTypes()).toEqual(['a.created', 'a.updated', 'b.created']);
  });

  it('refuses the same handler registered twice for one event type', () => {
    const r = new HandlerRegistry().register(handlerFor(['x']));
    expect(() => r.register(handlerFor(['x']))).toThrowError(/already registered/);
  });
});

describe('HandlerRegistry fan-out', () => {
  const named = (name: string, types: string[], handle: () => Promise<void>) => ({
    name,
    eventTypes: types,
    handle,
  });

  it('runs every handler of a shared event type', async () => {
    const calls: string[] = [];
    const r = new HandlerRegistry()
      .register(named('a', ['x'], async () => void calls.push('a')))
      .register(named('b', ['x'], async () => void calls.push('b')));
    await r.get('x')!.handle(record({ eventType: 'x' }));
    expect(calls).toEqual(['a', 'b']);
    expect(r.eventTypes()).toEqual(['x']);
  });

  it('one failure does not block the others and a retry does not re-run the ones that finished', async () => {
    const calls: string[] = [];
    let bFails = true;
    const r = new HandlerRegistry({ ledger: () => ledger }).register(
      named('a', ['x'], async () => void calls.push('a')),
    );
    const ledger = createInMemoryLedger();
    r.register(
      named('b', ['x'], async () => {
        calls.push('b');
        if (bFails) throw new Error('boom');
      }),
    ).register(named('c', ['x'], async () => void calls.push('c')));
    const ev = record({ eventType: 'x' });
    await expect(r.get('x')!.handle(ev)).rejects.toThrow(/b: boom/);
    expect(calls).toEqual(['a', 'b', 'c']);
    bFails = false;
    await r.get('x')!.handle(ev);
    expect(calls).toEqual(['a', 'b', 'c', 'b']);
  });

  it('is permanent only when every failure is permanent, and settles permanent ones', async () => {
    const calls: string[] = [];
    const ledger = createInMemoryLedger();
    const r = new HandlerRegistry({ ledger: () => ledger })
      .register(
        named('p', ['x'], async () => {
          calls.push('p');
          throw new PermanentDeliveryError('bad payload');
        }),
      )
      .register(named('q', ['x'], async () => void calls.push('q')));
    const ev = record({ eventType: 'x' });
    await expect(r.get('x')!.handle(ev)).rejects.toBeInstanceOf(PermanentDeliveryError);
    await r.get('x')!.handle(ev);
    expect(calls).toEqual(['p', 'q']);
  });
});

describe('invitation e-mail handler routing', () => {
  it('handles exactly invitation.created and invitation.resent', () => {
    const handler = createInvitationEmailHandler({
      db: {} as never,
      transport: { send: async () => ({ messageId: 'x' }) },
      config: { appUrl: 'http://x', sealKey: Buffer.alloc(32), unsubscribeKey: Buffer.alloc(32) },
    });
    expect([...handler.eventTypes].sort()).toEqual(
      [INVITATION_EVENT_TYPES.created, INVITATION_EVENT_TYPES.resent].sort(),
    );
    expect(INVITATION_EVENT_TYPES).toEqual({
      created: 'invitation.created',
      resent: 'invitation.resent',
    });
  });
});
