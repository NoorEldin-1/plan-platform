import { describe, expect, it } from 'vitest';
import { renderInvitationEmail } from './invitation.js';
import { renderNotificationEmail } from './notification.js';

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
