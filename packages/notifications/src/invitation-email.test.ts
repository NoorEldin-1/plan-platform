import { describe, expect, it } from 'vitest';
import { loadInvitationDeliveryConfig } from './config.js';
import {
  INVITATION_EVENT_TYPES,
  InvalidInvitationEventError,
  isInvitationEmailEvent,
  sendInvitationEmail,
  type InvitationEmailPayload,
  type OutboxEventLike,
} from './invitation-email.js';
import { createInMemoryLedger } from './ledger.js';
import { seal } from './seal.js';
import { createMemoryTransport } from './testing.js';

const config = loadInvitationDeliveryConfig({
  APP_URL: 'http://localhost:3000',
  SESSION_SECRET: 'dev-only-session-secret-0123456789',
});
const TOKEN = 'T0ken_value-abcDEF0123456789abcDEF0123456789abc';

function event(overrides: Partial<InvitationEmailPayload> = {}, id = 'evt-1'): OutboxEventLike {
  const invitationId = '11111111-1111-4111-8111-111111111111';
  return {
    id,
    organizationId: '22222222-2222-4222-8222-222222222222',
    eventType: INVITATION_EVENT_TYPES.created,
    payload: {
      invitationId,
      email: 'new.hire@example.test',
      locale: 'en',
      organizationName: 'Org A',
      inviterName: 'Owner A',
      roleName: 'Employee',
      expiresAt: '2026-12-17T10:00:00.000Z',
      sealedToken: seal(config.sealKey, TOKEN, invitationId),
      ...overrides,
    },
  };
}

function setup() {
  const transport = createMemoryTransport({});
  const ledger = createInMemoryLedger();
  return { transport, ledger, deps: { transport, ledger, config } };
}

describe('sendInvitationEmail', () => {
  it('sends the localized e-mail with the opened token in the link', async () => {
    const { transport, deps } = setup();
    const result = await sendInvitationEmail(event(), deps);
    expect(result.status).toBe('sent');
    expect(transport.sent).toHaveLength(1);
    const mail = transport.sent[0]!;
    expect(mail.to).toBe('new.hire@example.test');
    expect(mail.html).toContain(`http://localhost:3000/invites/${TOKEN}`);
    expect(mail.text).toContain(`http://localhost:3000/invites/${TOKEN}`);
    expect(mail.headers?.['X-PLAN-Event-Id']).toBe('evt-1');
  });

  it('renders Arabic for locale ar', async () => {
    const { transport, deps } = setup();
    await sendInvitationEmail(event({ locale: 'ar', organizationName: 'مؤسسة أ' }), deps);
    expect(transport.sent[0]!.html).toContain('dir="rtl"');
  });

  it('is idempotent on the event id', async () => {
    const { transport, deps } = setup();
    expect((await sendInvitationEmail(event(), deps)).status).toBe('sent');
    expect((await sendInvitationEmail(event(), deps)).status).toBe('duplicate');
    expect(transport.sent).toHaveLength(1);
    // A different event (resend) is a different e-mail.
    expect((await sendInvitationEmail(event({}, 'evt-2'), deps)).status).toBe('sent');
    expect(transport.sent).toHaveLength(2);
  });

  it('sends once when the same event is delivered concurrently', async () => {
    const { transport, deps } = setup();
    const results = await Promise.all([
      sendInvitationEmail(event(), deps),
      sendInvitationEmail(event(), deps),
      sendInvitationEmail(event(), deps),
    ]);
    expect(results.filter((r) => r.status === 'sent')).toHaveLength(1);
    expect(transport.sent).toHaveLength(1);
  });

  it('releases the claim on a transport failure so the retry sends', async () => {
    const { transport, deps } = setup();
    transport.failNext(new Error('smtp down'));
    await expect(sendInvitationEmail(event(), deps)).rejects.toThrow('smtp down');
    expect(transport.sent).toHaveLength(0);
    expect((await sendInvitationEmail(event(), deps)).status).toBe('sent');
  });

  it('rejects malformed payloads and unsupported types as non-retryable', async () => {
    const { transport, deps } = setup();
    await expect(
      sendInvitationEmail({ ...event(), eventType: 'task.created' }, deps),
    ).rejects.toBeInstanceOf(InvalidInvitationEventError);
    await expect(
      sendInvitationEmail(event({ email: 'not-an-email' }), deps),
    ).rejects.toBeInstanceOf(InvalidInvitationEventError);
    await expect(
      sendInvitationEmail(event({ locale: 'fr' as never }), deps),
    ).rejects.toBeInstanceOf(InvalidInvitationEventError);
    await expect(sendInvitationEmail({ ...event(), payload: null }, deps)).rejects.toBeInstanceOf(
      InvalidInvitationEventError,
    );
    expect(transport.sent).toHaveLength(0);
  });

  it('rejects a sealed token that belongs to another invitation', async () => {
    const { transport, deps } = setup();
    const foreign = seal(config.sealKey, TOKEN, '99999999-9999-4999-8999-999999999999');
    await expect(sendInvitationEmail(event({ sealedToken: foreign }), deps)).rejects.toBeInstanceOf(
      InvalidInvitationEventError,
    );
    expect(transport.sent).toHaveLength(0);
  });

  it('recognizes its event types', () => {
    expect(isInvitationEmailEvent('invitation.created')).toBe(true);
    expect(isInvitationEmailEvent('invitation.resent')).toBe(true);
    expect(isInvitationEmailEvent('invitation.accepted')).toBe(false);
  });
});
