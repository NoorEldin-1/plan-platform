import { describe, expect, it } from 'vitest';
import { renderInvitationEmail } from './invitation.js';
import { renderNotificationEmail } from './notification.js';
import { unsubscribeLinks } from '../unsubscribe.js';

// Task 4.8a input review: e-mail HTML sinks. Every user-controlled value must come out escaped.
const XSS = '<script>alert(1)</script><img src=x onerror=alert(1)>"\'';
const TAGS = /<(script|img)|<[^>]*\son[a-z]+=/i;

describe('e-mail HTML sinks', () => {
  it.each(['en', 'ar'] as const)(
    'notification e-mail escapes org, title and body (%s)',
    (locale) => {
      const out = renderNotificationEmail({
        locale,
        organizationName: XSS,
        title: XSS,
        body: XSS,
        url: 'https://app.example.com/x',
      });
      expect(out.html).not.toMatch(TAGS);
      expect(out.html).toContain('&lt;script&gt;');
    },
  );

  it.each(['en', 'ar'] as const)(
    'notification email carries List-Unsubscribe headers and an escaped link (%s)',
    (locale) => {
      const { page, headers } = unsubscribeLinks('https://app.example.com', 'v1.a&"><script>.b.c');
      expect(headers).toEqual({
        'List-Unsubscribe':
          '<https://app.example.com/api/v1/notifications/unsubscribe?token=v1.a%26%22%3E%3Cscript%3E.b.c>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      });
      const input = { locale, organizationName: 'Acme', title: 'Hello' };
      const out = renderNotificationEmail({ ...input, unsubscribeUrl: page });
      expect(out.html).toContain(`<a href="${page}"`);
      expect(out.text).toContain(page);
      // whatever reaches the template is escaped there as well
      const raw = renderNotificationEmail({ ...input, unsubscribeUrl: `https://x/?a=1&b="${XSS}` });
      expect(raw.html).not.toMatch(/<(script|img)/i);
      expect(raw.html).toContain('?a=1&amp;b=&quot;');
      expect(renderNotificationEmail(input).html).not.toContain('/unsubscribe');
    },
  );

  it.each(['en', 'ar'] as const)(
    'invitation e-mail escapes org, inviter and role (%s)',
    (locale) => {
      const out = renderInvitationEmail({
        locale,
        organizationName: XSS,
        inviterName: XSS,
        roleName: XSS,
        acceptUrl: 'https://app.example.com/invites/abc',
        expiresAt: new Date('2027-01-01T00:00:00Z'),
      });
      expect(out.html).not.toMatch(TAGS);
      expect(out.html).toContain('&lt;script&gt;');
    },
  );
});
