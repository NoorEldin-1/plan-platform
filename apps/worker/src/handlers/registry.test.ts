import { describe, expect, it } from 'vitest';
import { INVITATION_EVENT_TYPES } from '@plan/notifications';
import { createInvitationEmailHandler } from './invitation-email.js';
import { HandlerRegistry } from './registry.js';
import { handlerFor } from '../testing/fakes.js';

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

  it('refuses two handlers for one event type (a duplicate consumer would double-deliver)', () => {
    const r = new HandlerRegistry().register(handlerFor(['x']));
    expect(() => r.register(handlerFor(['x']))).toThrowError(/already handled/);
  });
});

describe('invitation e-mail handler routing', () => {
  it('handles exactly invitation.created and invitation.resent', () => {
    const handler = createInvitationEmailHandler({
      db: {} as never,
      transport: { send: async () => ({ messageId: 'x' }) },
      config: { appUrl: 'http://x', sealKey: Buffer.alloc(32) },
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
