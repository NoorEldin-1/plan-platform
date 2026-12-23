import { describe, expect, it } from 'vitest';
import {
  RichTextError,
  renderRichTextHtml,
  richTextToPlain,
  safeHref,
  sanitizeRichText,
} from './rich-text.js';

const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const doc = (...content: unknown[]) => ({ type: 'doc', content });
const t = (text: string, marks?: unknown[]) => ({
  type: 'text',
  text,
  ...(marks ? { marks } : {}),
});
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

describe('sanitizeRichText structure', () => {
  it('keeps allowed nodes and marks', () => {
    const r = sanitizeRichText(
      doc(
        p(
          t('Hello ', [{ type: 'bold' }, { type: 'italic' }]),
          t('x', [{ type: 'link', attrs: { href: 'https://a.example/p?q=1' } }]),
        ),
        { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('one'))] }] },
        {
          type: 'orderedList',
          attrs: { start: 3 },
          content: [{ type: 'listItem', content: [p(t('two'))] }],
        },
        { type: 'blockquote', content: [p(t('q'))] },
        { type: 'codeBlock', content: [t('a < b')] },
      ),
    );
    expect(r.text).toContain('Hello x');
    expect(renderRichTextHtml(r.doc)).toBe(
      '<p><strong><em>Hello </em></strong><a href="https://a.example/p?q=1" rel="noopener noreferrer nofollow" target="_blank">x</a></p>'.replace(
        '<strong><em>Hello </em></strong>',
        '<em><strong>Hello </strong></em>',
      ) +
        '<ul><li><p>one</p></li></ul><ol start="3"><li><p>two</p></li></ol><blockquote><p>q</p></blockquote><pre><code>a &lt; b</code></pre>',
    );
  });

  it('collects distinct mentions and renders them as text', () => {
    const m = (id: string, label: string) => ({ type: 'mention', attrs: { id, label } });
    const r = sanitizeRichText(
      doc(p(m(U1, 'Ann'), t(' '), m(U1, 'Ann'), m(U2.toUpperCase(), '<b>'))),
    );
    expect(r.mentions).toEqual([U1, U2]);
    expect(renderRichTextHtml(r.doc)).toContain('@&lt;b&gt;');
    expect(richTextToPlain(r.doc)).toBe('@Ann @Ann@<b>');
  });

  it('drops mentions with a malformed id', () => {
    const r = sanitizeRichText(
      doc(p(t('hi'), { type: 'mention', attrs: { id: "1' OR 1=1", label: 'x' } })),
    );
    expect(r.mentions).toEqual([]);
  });
});

describe('sanitizeRichText XSS corpus', () => {
  const payloads = [
    '<script>alert(1)</script>',
    '"><img src=x onerror=alert(1)>',
    "'><svg/onload=alert(1)>",
    '<iframe src="javascript:alert(1)"></iframe>',
    '</p><script>alert(1)</script><p>',
  ];
  it.each(payloads)('escapes %s as text', (payload) => {
    const html = renderRichTextHtml(sanitizeRichText(doc(p(t(payload)))).doc);
    expect(html).not.toMatch(/<(script|img|svg|iframe)/i);
    expect(html).toContain('&lt;');
  });

  const hrefs = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//evil.example',
    '/relative',
    'https://user:pw@evil.example',
    'https://a.example/ onclick=alert(1)',
  ];
  it.each(hrefs)('drops link %s', (href) => {
    expect(safeHref(href) === undefined || !/\s|"/.test(safeHref(href)!)).toBe(true);
    const r = sanitizeRichText(doc(p(t('click', [{ type: 'link', attrs: { href } }]))));
    const html = renderRichTextHtml(r.doc);
    expect(html).not.toMatch(/javascript:|data:|vbscript:|file:|onclick|onmouseover=/i);
    expect(html).not.toContain('href="//');
    expect(html).not.toContain('user:pw');
  });

  it('quotes in a valid url cannot break out of the attribute', () => {
    const r = sanitizeRichText(
      doc(p(t('x', [{ type: 'link', attrs: { href: 'https://a.example/?q="><script>' } }]))),
    );
    const html = renderRichTextHtml(r.doc);
    expect(html).not.toContain('<script>');
    expect(html).not.toMatch(/href="[^"]*"[^>]*>[^<]*"/);
  });

  it('drops unknown nodes, marks, attributes and event handlers', () => {
    const r = sanitizeRichText(
      doc(
        { type: 'script', content: [t('alert(1)')] },
        { type: 'image', attrs: { src: 'x', onerror: 'alert(1)' } },
        {
          type: 'paragraph',
          attrs: { class: 'x', style: 'color:red', onclick: 'alert(1)' },
          content: [
            t('ok', [
              { type: 'highlight', attrs: { color: 'red' } },
              { type: 'bold', attrs: { onclick: 'x' } },
            ]),
            { type: 'iframe' },
          ],
        },
      ),
    );
    expect(r.doc).toEqual({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'ok', marks: [{ type: 'bold' }] }] },
      ],
    });
  });

  it('strips control and bidi override characters', () => {
    const r = sanitizeRichText(doc(p(t('a\u0000b\u202ec\u200fd'))));
    expect(r.text).toBe('abcd');
  });

  it('ignores prototype pollution keys', () => {
    const evil = JSON.parse(
      '{"type":"doc","__proto__":{"polluted":true},"content":[{"type":"paragraph","__proto__":{"x":1},"content":[{"type":"text","text":"a"}]}]}',
    );
    sanitizeRichText(evil);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('sanitizeRichText limits and errors', () => {
  const code = (fn: () => unknown): string | undefined => {
    try {
      fn();
    } catch (e) {
      return e instanceof RichTextError ? e.code : 'OTHER';
    }
    return undefined;
  };
  it.each([
    null,
    'x',
    5,
    [],
    {},
    { type: 'paragraph' },
    { type: 'doc' },
    { type: 'doc', content: 'x' },
  ])('rejects non-document %j', (v) =>
    expect(code(() => sanitizeRichText(v))).toBe('NOT_A_DOCUMENT'),
  );
  it('rejects empty content', () => {
    expect(code(() => sanitizeRichText(doc()))).toBe('EMPTY');
    expect(code(() => sanitizeRichText(doc(p(t('   ')))))).toBe('EMPTY');
    expect(code(() => sanitizeRichText(doc(p(t('\u200b\u2060 \u202e')))))).toBe('EMPTY');
    expect(code(() => sanitizeRichText(doc({ type: 'script' })))).toBe('EMPTY');
  });
  it('rejects deep nesting', () => {
    let node: unknown = p(t('x'));
    for (let i = 0; i < 12; i += 1) node = { type: 'blockquote', content: [node] };
    expect(code(() => sanitizeRichText(doc(node)))).toBe('TOO_DEEP');
  });
  it('rejects too many nodes and too much text', () => {
    expect(
      code(() => sanitizeRichText(doc(...Array.from({ length: 2100 }, () => p(t('x')))))),
    ).toBe('TOO_LARGE');
    expect(code(() => sanitizeRichText(doc(p(t('x'.repeat(10_001))))))).toBe('TOO_LARGE');
  });
  it('rejects too many mentions', () => {
    const ms = Array.from({ length: 51 }, () => ({
      type: 'mention',
      attrs: { id: U1, label: 'a' },
    }));
    expect(code(() => sanitizeRichText(doc(p(...ms))))).toBe('TOO_MANY_MENTIONS');
  });
  it('is idempotent', () => {
    const once = sanitizeRichText(doc(p(t('a', [{ type: 'bold' }]))));
    expect(sanitizeRichText(once.doc).doc).toEqual(once.doc);
  });
});
