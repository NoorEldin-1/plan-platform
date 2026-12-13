// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RichNode } from '@plan/validation';
import { RichView } from '../../components/comments/rich-view';

/**
 * Task 4.8a input review, web side. The only rich-text renderer is RichView (React elements, no raw HTML), and no
 * other component may inject HTML. Inventory: docs/security.md, "Rich-text and HTML sinks".
 */
const SRC = join(__dirname, '..', '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('web HTML sinks', () => {
  it('no component injects raw HTML', () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      /dangerouslySetInnerHTML\s*=|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML\(|document\.write\(/.test(
        readFileSync(file, 'utf8'),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it('RichView renders hostile text as text and drops unsafe links, even if the API let them through', () => {
    const doc: RichNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: '<img src=x onerror=alert(1)>',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
            { type: 'mention', attrs: { id: '"><script>x</script>', label: '<b>x</b>' } },
          ],
        },
        { type: 'script', content: [{ type: 'text', text: 'payload' }] },
      ],
    };
    const { container } = render(<RichView doc={doc} />);
    expect(container.querySelector('img, script, b, [onerror]')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.textContent).toContain('payload');
  });
});
