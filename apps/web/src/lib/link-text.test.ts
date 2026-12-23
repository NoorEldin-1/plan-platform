import { describe, expect, it } from 'vitest';
import { linkParts, otherSite, shortAddress } from './link-text';

const links = (s: string) => linkParts(s).flatMap((p) => (p.href ? [p.href] : []));

describe('linkParts', () => {
  it('finds addresses and keeps every character', () => {
    for (const s of [
      'see https://example.com/a?b=1&c=2 ok',
      'https://example.com',
      'شوف https://example.com/ملف، تمام',
      'nothing here',
      '',
      'a https://a.example b www.b.example/x. c',
      'me@example.com, example.com/x and (example.org)',
    ])
      expect(
        linkParts(s)
          .map((p) => p.text)
          .join(''),
      ).toBe(s);
    expect(links('see https://example.com/a?b=1&c=2 ok')).toEqual([
      'https://example.com/a?b=1&c=2',
    ]);
    expect(links('a https://a.example b www.b.example/x. c')).toEqual([
      'https://a.example',
      'https://www.b.example/x',
    ]);
  });

  it('knows sites without https:// and e-mail addresses', () => {
    expect(links('example.com, shop.example.co.uk/a?b#c and Example.com:8080/x')).toEqual([
      'https://example.com',
      'https://shop.example.co.uk/a?b#c',
      'https://Example.com:8080/x',
    ]);
    expect(links('write to first.last+tag@mail.example.com. or mailto:a@b.example')).toEqual([
      'mailto:first.last+tag@mail.example.com',
      'mailto:a@b.example',
    ]);
  });

  it('leaves the punctuation of the sentence out', () => {
    expect(links('(https://example.com/x).')).toEqual(['https://example.com/x']);
    expect(links('https://example.com/a_(b)')).toEqual(['https://example.com/a_(b)']);
    expect(links('شوف https://example.com/x؟')).toEqual(['https://example.com/x']);
  });

  it('takes nothing that is not an address', () => {
    expect(links('javascript:alert(1) http:// www. ftp://a.example mailto:')).toEqual([]);
    expect(links('file.txt readme.md logo.ai index.js v1.2.3 a.b 10.5 https://nodot')).toEqual([]);
    expect(links('data.company x.comet @example.com')).toEqual([]);
  });

  it('stays fast on a hostile text', () => {
    const at = performance.now();
    for (const s of ['a.'.repeat(5000), 'a-'.repeat(5000), 'a@'.repeat(5000), 'www.'.repeat(2500)])
      linkParts(s);
    expect(performance.now() - at).toBeLessThan(500);
  });
});

describe('how an address is shown', () => {
  it('is short and readable', () => {
    expect(shortAddress('https://www.example.com/')).toBe('example.com');
    expect(shortAddress('mailto:a@example.com')).toBe('a@example.com');
    expect(shortAddress('https://example.com/%D9%85%D9%84%D9%81')).toBe('example.com/ملف');
    const long = shortAddress(`https://example.com/${'x'.repeat(200)}/report.pdf`);
    expect(long).toMatch(/^example\.com\/x+….*\/report\.pdf$/);
    expect(long.length).toBe(57);
  });
  it('never decodes what would disguise it', () => {
    expect(shortAddress('https://example.com/%E2%80%AEfdp.exe')).toContain('%E2%80%AE');
    expect(shortAddress('https://example.com/a%20b')).toContain('%20');
    expect(shortAddress('https://example.com/%FF')).toBe('example.com/%FF');
  });
  it('tells when the words name another site', () => {
    expect(otherSite('bank.com', 'https://evil.example/x')).toBe('evil.example');
    expect(otherSite('https://www.bank.com/login', 'https://bank.com/login')).toBeNull();
    expect(otherSite('press here', 'https://evil.example')).toBeNull();
  });
});
