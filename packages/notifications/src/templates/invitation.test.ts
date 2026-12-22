import { describe, expect, it } from 'vitest';
import {
  escapeHtml,
  renderInvitationEmail,
  singleLine,
  type InvitationEmailInput,
} from './invitation.js';

const input: InvitationEmailInput = {
  locale: 'en',
  organizationName: 'Nile Digital Agency',
  inviterName: 'Roger Hummer',
  roleName: 'Employee',
  acceptUrl: 'http://localhost:3000/invites/abc_DEF-123',
  expiresAt: new Date('2026-12-17T10:30:00Z'),
};

describe('renderInvitationEmail (EN)', () => {
  const mail = renderInvitationEmail(input);

  it('names the inviter and organization in the subject', () => {
    expect(mail.subject).toBe('Roger Hummer invited you to join Nile Digital Agency on Plane');
  });

  it('contains the link, role and expiry in both HTML and text', () => {
    for (const body of [mail.html, mail.text]) {
      expect(body).toContain('http://localhost:3000/invites/abc_DEF-123');
      expect(body).toContain('Employee');
      expect(body).toContain('17 December 2026');
    }
    expect(mail.html).toContain('lang="en"');
    expect(mail.html).toContain('dir="ltr"');
    expect(mail.dir).toBe('ltr');
  });

  it('falls back gracefully without an inviter', () => {
    const m = renderInvitationEmail({ ...input, inviterName: null });
    expect(m.subject).toBe('You are invited to join Nile Digital Agency on Plane');
    expect(m.text).toContain('An administrator invited you');
  });
});

describe('renderInvitationEmail (AR)', () => {
  const mail = renderInvitationEmail({
    ...input,
    locale: 'ar',
    organizationName: 'وكالة النيل الرقمية',
    inviterName: 'روجر هامر',
    roleName: 'موظف',
  });

  it('is Arabic and right-to-left', () => {
    expect(mail.subject).toBe('دعاك روجر هامر للانضمام إلى وكالة النيل الرقمية على Plane');
    expect(mail.html).toContain('lang="ar"');
    expect(mail.html).toContain('dir="rtl"');
    expect(mail.dir).toBe('rtl');
    expect(mail.text).toContain('قبول الدعوة');
    expect(mail.text).toContain('موظف');
  });

  it('keeps the link in the body, unchanged', () => {
    expect(mail.html).toContain('http://localhost:3000/invites/abc_DEF-123');
    expect(mail.text).toContain('http://localhost:3000/invites/abc_DEF-123');
  });

  it('formats the date in Arabic', () => {
    expect(mail.text).toMatch(/[٠-٩]/);
  });
});

describe('hostile input', () => {
  it('escapes HTML in names and the url', () => {
    const m = renderInvitationEmail({
      ...input,
      organizationName: '<script>alert(1)</script>',
      inviterName: '"><img src=x onerror=alert(1)>',
      roleName: '<b>Admin</b>',
      acceptUrl: 'http://x.test/invites/a"onmouseover="alert(1)',
    });
    expect(m.html).not.toContain('<script>');
    expect(m.html).not.toContain('<img');
    expect(m.html).not.toContain('<b>Admin');
    expect(m.html).not.toContain('"onmouseover="');
    expect(m.html).toContain('&lt;script&gt;');
  });

  it('keeps the subject on one line (no header injection)', () => {
    const m = renderInvitationEmail({
      ...input,
      organizationName: 'Acme\r\nBcc: attacker@evil.test',
      inviterName: 'Eve\nX: y',
    });
    expect(m.subject).not.toMatch(/[\r\n]/);
  });

  it('singleLine strips control and bidi override characters', () => {
    expect(singleLine('a‮b\u0000c\n d')).toBe('a b c d');
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });

  it('treats an unknown locale as English', () => {
    expect(renderInvitationEmail({ ...input, locale: 'fr' as never }).html).toContain('lang="en"');
  });
});
