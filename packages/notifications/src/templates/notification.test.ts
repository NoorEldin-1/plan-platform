import { describe, expect, it } from 'vitest';
import { renderNotificationEmail } from '../index.js';

describe('renderNotificationEmail', () => {
  it('renders English LTR with the link', () => {
    const r = renderNotificationEmail({
      locale: 'en',
      organizationName: 'Acme',
      title: 'Approve X',
      body: 'Please',
      url: 'https://app.test/approvals/1',
    });
    expect(r.dir).toBe('ltr');
    expect(r.subject).toBe('Approve X - Acme');
    expect(r.text).toContain('https://app.test/approvals/1');
    expect(r.html).toContain('lang="en"');
  });

  it('renders Arabic RTL', () => {
    const r = renderNotificationEmail({
      locale: 'ar',
      organizationName: 'أكمي',
      title: 'وافق على X',
    });
    expect(r.dir).toBe('rtl');
    expect(r.html).toContain('dir="rtl"');
    expect(r.text).toContain('أكمي');
  });

  it('escapes HTML and keeps the subject single-line', () => {
    const r = renderNotificationEmail({
      locale: 'en',
      organizationName: 'A\r\nBcc: x',
      title: '<script>alert(1)</script>\nSecond',
      body: '<b>x</b>',
      url: 'https://a.test/?a="b"',
    });
    expect(r.html).not.toContain('<script>');
    expect(r.html).not.toContain('<b>x</b>');
    expect(r.html).toContain('&quot;');
    expect(r.subject).not.toMatch(/[\r\n]/);
  });
});
