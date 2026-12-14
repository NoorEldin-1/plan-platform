import { describe, expect, it } from 'vitest';
import { renderRichTextHtml, safeHref, sanitizeRichText } from './rich-text.js';

/**
 * Task 4.8a input review: the rich-text sinks fed by this sanitizer (comment bodies, knowledge pages, their e-mail
 * and notification HTML). Inventory: docs/security.md, "Rich-text and HTML sinks".
 */
const PAYLOADS = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '"><svg onload=alert(1)>',
  "'><iframe src=javascript:alert(1)>",
];

const doc = (text: string, href = 'https://example.com') => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      attrs: { onclick: 'alert(1)', style: 'x' },
      content: [
        { type: 'text', text, marks: [{ type: 'link', attrs: { href, onclick: 'alert(1)' } }] },
        { type: 'mention', attrs: { id: '"><script>x</script>', label: text } },
      ],
    },
    { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
    { type: 'html', html: '<b onmouseover=alert(1)>x</b>' },
  ],
});

describe('rich-text sink (sanitizeRichText -> renderRichTextHtml)', () => {
  it.each(PAYLOADS)('never emits markup from text, mentions or attributes: %s', (payload) => {
    const html = renderRichTextHtml(sanitizeRichText(doc(payload)).doc);
    // Escaped text may contain "onerror=" as text; what matters is that no real tag or attribute carries it.
    expect(html).not.toMatch(/<(script|img|svg|iframe)|<[^>]*\s(on[a-z]+|style)=/i);
    expect(html).not.toContain(payload);
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
  ])('drops unsafe link targets: %s', (href) => {
    expect(safeHref(href)).toBeUndefined();
    const html = renderRichTextHtml(sanitizeRichText(doc('click', href)).doc);
    expect(html).not.toMatch(/href=/);
  });

  it('keeps safe links with rel=noopener', () => {
    const html = renderRichTextHtml(sanitizeRichText(doc('ok')).doc);
    expect(html).toContain('href="https://example.com/"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });
});
