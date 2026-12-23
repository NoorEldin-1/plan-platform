/**
 * Comment rich text (task 2.8). The editor is Tiptap, which stores a ProseMirror JSON document. Clients are
 * untrusted: the server never stores what it receives, it REBUILDS the document from a strict allow-list
 * (node types, marks, attributes, depth, size) and drops everything else. HTML is only ever produced from the
 * sanitized tree, with every text and attribute value escaped.
 */

export const RICH_TEXT_LIMITS = {
  maxDepth: 8,
  maxNodes: 2000,
  maxTextLength: 10_000,
  maxMentions: 50,
  maxLinkLength: 2000,
  maxLabelLength: 120,
} as const;

export type RichMark =
  { type: 'bold' | 'italic' | 'strike' | 'code' } | { type: 'link'; attrs: { href: string } };

export interface RichNode {
  type: string;
  attrs?: Record<string, string | number>;
  content?: RichNode[];
  text?: string;
  marks?: RichMark[];
}

export interface RichDoc extends RichNode {
  type: 'doc';
  content: RichNode[];
}

export class RichTextError extends Error {
  constructor(
    readonly code: 'NOT_A_DOCUMENT' | 'TOO_LARGE' | 'TOO_DEEP' | 'EMPTY' | 'TOO_MANY_MENTIONS',
    message: string,
  ) {
    super(message);
    this.name = 'RichTextError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BLOCKS = new Set([
  'paragraph',
  'bulletList',
  'orderedList',
  'blockquote',
  'codeBlock',
  'heading',
]);
const LIST_ITEM_CHILDREN = new Set(['paragraph', 'bulletList', 'orderedList']);
const INLINE_MARKS = new Set(['bold', 'italic', 'strike', 'code']);
const CONTROL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Only http(s) and mailto links survive; scripts, data: and relative URLs are dropped. */
export function safeHref(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (value.length === 0 || value.length > RICH_TEXT_LIMITS.maxLinkLength) return undefined;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s]/.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return undefined;
  if (url.protocol !== 'mailto:' && (url.username || url.password)) return undefined;
  return url.href;
}

interface Budget {
  nodes: number;
  mentions: number;
}

function cleanText(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(CONTROL, '') : '';
}

function cleanMarks(raw: unknown): RichMark[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const marks: RichMark[] = [];
  for (const m of raw.slice(0, 8)) {
    if (!isObject(m) || typeof m.type !== 'string' || seen.has(m.type)) continue;
    if (INLINE_MARKS.has(m.type)) {
      seen.add(m.type);
      marks.push({ type: m.type as 'bold' | 'italic' | 'strike' | 'code' });
    } else if (m.type === 'link') {
      const href = isObject(m.attrs) ? safeHref(m.attrs.href) : undefined;
      if (href) {
        seen.add('link');
        marks.push({ type: 'link', attrs: { href } });
      }
    }
  }
  return marks.length ? marks : undefined;
}

function cleanInline(raw: unknown, budget: Budget): RichNode | undefined {
  if (!isObject(raw)) return undefined;
  if (raw.type === 'text') {
    const text = cleanText(raw.text);
    if (!text) return undefined;
    const marks = cleanMarks(raw.marks);
    return { type: 'text', text, ...(marks ? { marks } : {}) };
  }
  if (raw.type === 'hardBreak') return { type: 'hardBreak' };
  if (raw.type === 'mention') {
    const attrs = isObject(raw.attrs) ? raw.attrs : {};
    const id = typeof attrs.id === 'string' && UUID.test(attrs.id) ? attrs.id.toLowerCase() : null;
    if (!id) return undefined;
    budget.mentions += 1;
    if (budget.mentions > RICH_TEXT_LIMITS.maxMentions)
      throw new RichTextError('TOO_MANY_MENTIONS', 'Too many mentions');
    const label = cleanText(attrs.label).trim().slice(0, RICH_TEXT_LIMITS.maxLabelLength) || 'user';
    return { type: 'mention', attrs: { id, label } };
  }
  return undefined;
}

function cleanBlock(raw: unknown, depth: number, budget: Budget): RichNode | undefined {
  if (!isObject(raw) || typeof raw.type !== 'string') return undefined;
  if (depth > RICH_TEXT_LIMITS.maxDepth)
    throw new RichTextError('TOO_DEEP', 'The document is nested too deeply');
  if (++budget.nodes > RICH_TEXT_LIMITS.maxNodes)
    throw new RichTextError('TOO_LARGE', 'The document is too large');
  const children = Array.isArray(raw.content) ? raw.content : [];
  if (children.length > RICH_TEXT_LIMITS.maxNodes)
    throw new RichTextError('TOO_LARGE', 'The document is too large');
  const type = raw.type;
  if (!BLOCKS.has(type) && type !== 'listItem') return undefined;

  if (type === 'paragraph' || type === 'heading' || type === 'codeBlock') {
    const inline: RichNode[] = [];
    for (const c of children) {
      if (++budget.nodes > RICH_TEXT_LIMITS.maxNodes)
        throw new RichTextError('TOO_LARGE', 'The document is too large');
      const n = cleanInline(c, budget);
      if (!n) continue;
      // code blocks hold plain text only
      if (type === 'codeBlock') {
        if (n.type === 'text') inline.push({ type: 'text', text: n.text! });
      } else {
        inline.push(n);
      }
    }
    const node: RichNode = { type };
    if (type === 'heading') {
      const attrs = isObject(raw.attrs) ? raw.attrs : {};
      node.attrs = { level: attrs.level === 3 ? 3 : 2 };
    }
    if (inline.length) node.content = inline;
    return node;
  }

  const wanted =
    type === 'listItem'
      ? LIST_ITEM_CHILDREN
      : type === 'blockquote'
        ? BLOCKS
        : new Set(['listItem']);
  const out: RichNode[] = [];
  for (const c of children) {
    if (!isObject(c) || typeof c.type !== 'string' || !wanted.has(c.type)) continue;
    const n = cleanBlock(c, depth + 1, budget);
    if (n) out.push(n);
  }
  if (out.length === 0) return undefined;
  const node: RichNode = { type, content: out };
  if (type === 'orderedList') {
    const attrs = isObject(raw.attrs) ? raw.attrs : {};
    const start =
      typeof attrs.start === 'number' && Number.isInteger(attrs.start) ? attrs.start : 1;
    node.attrs = { start: Math.min(Math.max(start, 1), 9999) };
  }
  return node;
}

export interface SanitizedRichText {
  doc: RichDoc;
  /** Plain text of the document (search, notification excerpts). */
  text: string;
  /** Distinct mentioned user ids in document order. */
  mentions: string[];
}

/**
 * Rebuilds `input` from the allow-list. Throws {@link RichTextError} for something that is not a Tiptap
 * document at all, too large / too deep, or that has no visible content after sanitizing.
 */
/** Characters nobody sees: a text of nothing else is empty. */
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

export function sanitizeRichText(input: unknown): SanitizedRichText {
  if (!isObject(input) || input.type !== 'doc' || !Array.isArray(input.content))
    throw new RichTextError('NOT_A_DOCUMENT', 'Expected a Tiptap document');
  if (JSON.stringify(input).length > 200_000)
    throw new RichTextError('TOO_LARGE', 'The document is too large');
  const budget: Budget = { nodes: 0, mentions: 0 };
  const content: RichNode[] = [];
  for (const c of input.content) {
    const n = cleanBlock(c, 1, budget);
    if (n) content.push(n);
  }
  const doc: RichDoc = { type: 'doc', content };
  const text = richTextToPlain(doc);
  if (text.replace(INVISIBLE, '').trim().length === 0)
    throw new RichTextError('EMPTY', 'The comment is empty');
  if (text.length > RICH_TEXT_LIMITS.maxTextLength)
    throw new RichTextError('TOO_LARGE', 'The comment is too long');
  return { doc, text, mentions: extractMentions(doc) };
}

export function extractMentions(doc: RichNode): string[] {
  const ids: string[] = [];
  const walk = (n: RichNode): void => {
    if (n.type === 'mention' && typeof n.attrs?.id === 'string' && !ids.includes(n.attrs.id))
      ids.push(n.attrs.id);
    n.content?.forEach(walk);
  };
  walk(doc);
  return ids;
}

/** Plain text, blocks separated by newlines, mentions as `@label`. */
export function richTextToPlain(doc: RichNode): string {
  const parts: string[] = [];
  const walk = (n: RichNode): void => {
    if (n.type === 'text') parts.push(n.text ?? '');
    else if (n.type === 'hardBreak') parts.push('\n');
    else if (n.type === 'mention') parts.push(`@${String(n.attrs?.label ?? '')}`);
    else {
      n.content?.forEach(walk);
      if (n.type !== 'doc') parts.push('\n');
    }
  };
  walk(doc);
  return parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const TAG: Record<string, string> = {
  paragraph: 'p',
  bulletList: 'ul',
  orderedList: 'ol',
  listItem: 'li',
  blockquote: 'blockquote',
  codeBlock: 'pre',
};

/**
 * HTML for a document. Input MUST be a sanitized document; the renderer is still defensive: unknown node types
 * render their children only, and every value is escaped.
 */
export function renderRichTextHtml(node: RichNode): string {
  const inner = (n: RichNode): string => (n.content ?? []).map(renderRichTextHtml).join('');
  switch (node.type) {
    case 'doc':
      return inner(node);
    case 'text': {
      let html = escapeHtml(node.text ?? '');
      for (const m of node.marks ?? []) {
        if (m.type === 'bold') html = `<strong>${html}</strong>`;
        else if (m.type === 'italic') html = `<em>${html}</em>`;
        else if (m.type === 'strike') html = `<s>${html}</s>`;
        else if (m.type === 'code') html = `<code>${html}</code>`;
        else if (m.type === 'link') {
          const href = safeHref(m.attrs.href);
          if (href)
            html = `<a href="${escapeHtml(href)}" rel="noopener noreferrer nofollow" target="_blank">${html}</a>`;
        }
      }
      return html;
    }
    case 'hardBreak':
      return '<br>';
    case 'mention':
      return `<span class="mention" data-mention-id="${escapeHtml(String(node.attrs?.id ?? ''))}">@${escapeHtml(String(node.attrs?.label ?? ''))}</span>`;
    case 'heading': {
      const level = node.attrs?.level === 3 ? 3 : 2;
      return `<h${level}>${inner(node)}</h${level}>`;
    }
    case 'orderedList': {
      const start = Number(node.attrs?.start ?? 1);
      return `<ol${start !== 1 && Number.isInteger(start) ? ` start="${start}"` : ''}>${inner(node)}</ol>`;
    }
    case 'codeBlock':
      return `<pre><code>${inner(node)}</code></pre>`;
    default: {
      const tag = TAG[node.type];
      return tag ? `<${tag}>${inner(node)}</${tag}>` : inner(node);
    }
  }
}
