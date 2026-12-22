import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadInvitationDeliveryConfig } from './config.js';
import {
  INVITATION_EVENT_TYPES,
  sendInvitationEmail,
  type OutboxEventLike,
} from './invitation-email.js';
import { createInMemoryLedger } from './ledger.js';
import { seal } from './seal.js';
import { createSmtpTransport, type EmailTransport } from './transport.js';

interface MailpitMessage {
  ID: string;
  Subject: string;
  To: { Address: string }[];
  From: { Address: string };
}
interface MailpitFull extends MailpitMessage {
  HTML: string;
  Text: string;
}

let container: StartedTestContainer;
let api: string;
let transport: EmailTransport;

const config = loadInvitationDeliveryConfig({
  APP_URL: 'http://localhost:3000',
  SESSION_SECRET: 'dev-only-session-secret-0123456789',
});
const INVITATION_ID = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'mailpit-token_AbC123-xyz0123456789ABCDEFGHIJKLMN';

function event(id: string, email: string, locale: 'en' | 'ar'): OutboxEventLike {
  return {
    id,
    organizationId: '22222222-2222-4222-8222-222222222222',
    eventType: INVITATION_EVENT_TYPES.created,
    payload: {
      invitationId: INVITATION_ID,
      email,
      locale,
      organizationName: locale === 'ar' ? 'وكالة النيل' : 'Nile Agency',
      inviterName: locale === 'ar' ? 'روجر' : 'Roger',
      roleName: locale === 'ar' ? 'موظف' : 'Employee',
      expiresAt: '2026-12-17T10:00:00.000Z',
      sealedToken: seal(config.sealKey, TOKEN, INVITATION_ID),
    },
  };
}

async function messagesTo(address: string): Promise<MailpitMessage[]> {
  const res = await fetch(`${api}/api/v1/messages`);
  const body = (await res.json()) as { messages: MailpitMessage[] };
  return body.messages.filter((m) => m.To.some((t) => t.Address === address));
}

async function waitForMessage(address: string): Promise<MailpitFull> {
  for (let i = 0; i < 50; i += 1) {
    const [found] = await messagesTo(address);
    if (found)
      return (await (await fetch(`${api}/api/v1/message/${found.ID}`)).json()) as MailpitFull;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no message arrived for ${address}`);
}

beforeAll(async () => {
  container = await new GenericContainer('axllent/mailpit:latest')
    .withExposedPorts(1025, 8025)
    .withWaitStrategy(Wait.forHttp('/livez', 8025))
    .start();
  api = `http://${container.getHost()}:${container.getMappedPort(8025)}`;
  transport = createSmtpTransport({
    host: container.getHost(),
    port: container.getMappedPort(1025),
    secure: false,
    from: 'Plane <no-reply@plan.local>',
  });
});

afterAll(async () => {
  await transport?.close?.();
  await container?.stop();
});

describe('invitation e-mail against a real Mailpit', () => {
  it('delivers the English message with the correct accept link', async () => {
    const ledger = createInMemoryLedger();
    const result = await sendInvitationEmail(event('evt-en', 'en.user@example.test', 'en'), {
      transport,
      ledger,
      config,
    });
    expect(result.status).toBe('sent');

    const mail = await waitForMessage('en.user@example.test');
    expect(mail.From.Address).toBe('no-reply@plan.local');
    expect(mail.Subject).toBe('Roger invited you to join Nile Agency on Plane');
    const link = `http://localhost:3000/invites/${TOKEN}`;
    expect(mail.Text).toContain(link);
    expect(mail.HTML).toContain(`href="${link}"`);
  });

  it('delivers the Arabic message right-to-left', async () => {
    const ledger = createInMemoryLedger();
    await sendInvitationEmail(event('evt-ar', 'ar.user@example.test', 'ar'), {
      transport,
      ledger,
      config,
    });
    const mail = await waitForMessage('ar.user@example.test');
    expect(mail.Subject).toContain('وكالة النيل');
    expect(mail.HTML).toContain('dir="rtl"');
    expect(mail.Text).toContain(`http://localhost:3000/invites/${TOKEN}`);
  });

  it('does not deliver a redelivered event twice', async () => {
    const ledger = createInMemoryLedger();
    const e = event('evt-dup', 'dup.user@example.test', 'en');
    await sendInvitationEmail(e, { transport, ledger, config });
    await waitForMessage('dup.user@example.test');
    expect((await sendInvitationEmail(e, { transport, ledger, config })).status).toBe('duplicate');
    await new Promise((r) => setTimeout(r, 300));
    expect(await messagesTo('dup.user@example.test')).toHaveLength(1);
  });
});
