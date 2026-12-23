import { describe, expect, it } from 'vitest';
import { linkParts } from './link-text';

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

  it('leaves the punctuation of the sentence out', () => {
    expect(links('(https://example.com/x).')).toEqual(['https://example.com/x']);
    expect(links('https://example.com/a_(b)')).toEqual(['https://example.com/a_(b)']);
    expect(links('شوف https://example.com/x؟')).toEqual(['https://example.com/x']);
  });

  it('takes nothing that is not a web address', () => {
    expect(links('javascript:alert(1) http:// www. ftp://a.example me@www.example')).toEqual([]);
    expect(links('file.txt example.com https://nodot')).toEqual([]);
  });
});
