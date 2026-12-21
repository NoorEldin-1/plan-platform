import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The small Markdown subset the assistant writes: paragraphs, line breaks, `- ` and `1. ` lists, **bold**,
 * `code` and [links](https://… or /path). Rendered as React elements (never HTML strings), so model text can not
 * inject markup; links only to http(s) or to an in-app path. Every block is `dir="auto"` for mixed Arabic/English.
 */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const bullet = /^\s*[-*•]\s+/;
    const numbered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line) && !bullet.test(line);
      const re = ordered ? numbered : bullet;
      const items: ReactNode[] = [];
      while (i < lines.length && re.test(lines[i]!)) {
        items.push(
          <li key={items.length} dir="auto">
            {inline(lines[i]!.replace(re, ''))}
          </li>,
        );
        i += 1;
      }
      blocks.push(ordered ? <ol key={key++}>{items}</ol> : <ul key={key++}>{items}</ul>);
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !bullet.test(lines[i]!) &&
      !numbered.test(lines[i]!)
    ) {
      para.push(lines[i]!.replace(/^#{1,6}\s+/, ''));
      i += 1;
    }
    blocks.push(
      <p key={key++} dir="auto">
        {para.flatMap((l, n) => (n === 0 ? [inline(l)] : [<br key={`b${n}`} />, inline(l)]))}
      </p>,
    );
  }
  return <div className="as-md">{blocks}</div>;
}

const TOKEN = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** A safe link target: absolute http(s) or an in-app path (never `//host`, `javascript:` or `data:`). */
export function safeHref(href: string): string | null {
  if (/^https?:\/\/[^\s]+$/i.test(href)) return href;
  if (/^\/(?!\/)[^\s]*$/.test(href)) return href;
  return null;
}

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<strong key={n++}>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<code key={n++}>{m[2]}</code>);
    else {
      const href = safeHref(m[4]!);
      if (!href) out.push(m[3]!);
      else if (href.startsWith('/'))
        out.push(
          <Link key={n++} href={href}>
            {m[3]}
          </Link>,
        );
      else
        out.push(
          <a key={n++} href={href} target="_blank" rel="noopener noreferrer nofollow">
            {m[3]}
          </a>,
        );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
