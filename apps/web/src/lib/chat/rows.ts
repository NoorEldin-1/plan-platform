import type { ChatMessageDto, RichDoc } from '@plan/validation';

/** Which part of a conversation is in the page. `null` = from the newest messages / up to the newest one. */
export interface Window {
  from: number | null;
  to: number | null;
}

export const NEWEST: Window = { from: null, to: null };
/** Messages in the page at first, added per step while scrolling, and at most. */
export const START = 80;
export const STEP = 40;
export const MAX = 160;

/** First index whose seq is at least `seq`. */
function lowerBound(items: readonly ChatMessageDto[], seq: number): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid]!.seq < seq) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The [start, end) range to draw. Never more than {@link MAX}, whatever the window says. */
export function visibleRange(
  items: readonly ChatMessageDto[],
  win: Window,
  follow: boolean,
): [start: number, end: number] {
  let end = win.to === null ? items.length : lowerBound(items, win.to + 1);
  let start = win.from === null ? Math.max(0, end - START) : lowerBound(items, win.from);
  if (end - start > MAX) {
    if (follow) start = end - START;
    else end = start + MAX;
  }
  return [start, end];
}

/** The window after moving up (older) or down (newer) by one step, or null when there is nothing more to show. */
export function moveWindow(
  items: readonly ChatMessageDto[],
  [start, end]: [number, number],
  direction: 'up' | 'down',
): Window | null {
  if (direction === 'up') {
    if (start === 0) return null;
    const s = Math.max(0, start - STEP);
    const e = Math.min(end, s + MAX);
    return { from: items[s]!.seq, to: e < items.length ? items[e - 1]!.seq : null };
  }
  if (end >= items.length) return null;
  const e = Math.min(items.length, end + STEP);
  const s = Math.max(start, e - MAX);
  return { from: items[s]!.seq, to: e < items.length ? items[e - 1]!.seq : null };
}

export interface Row {
  message: ChatMessageDto;
  /** Same author shortly after: drawn without the name and picture. */
  continued: boolean;
  /** This message starts a new day. */
  newDay: boolean;
  /** The first message the person has not read. */
  firstNew: boolean;
}

const GROUP_MS = 5 * 60_000;

/** Day of a moment as a number, in the browser's time zone (or UTC while the server draws the page). */
export function dayOf(iso: string, utc: boolean): number {
  const d = new Date(iso);
  return utc
    ? d.getUTCFullYear() * 10_000 + d.getUTCMonth() * 100 + d.getUTCDate()
    : d.getFullYear() * 10_000 + d.getMonth() * 100 + d.getDate();
}

/** Id of the first message of somebody else after the reading position, when that position is loaded. */
function firstUnread(
  items: readonly ChatMessageDto[],
  opts: { newAfter: number | null; me: string; hasOlder: boolean },
): string | null {
  if (opts.newAfter === null) return null;
  const at = lowerBound(items, opts.newAfter + 1);
  if (at === 0 && opts.hasOlder) return null;
  for (let i = at; i < items.length; i++) {
    const m = items[i]!;
    if (m.update) continue; // what happens in the project is never unread
    if (m.author.userId !== opts.me && !(m.deletedAt && m.replyCount === 0)) return m.id;
  }
  return null;
}

export function buildRows(
  items: readonly ChatMessageDto[],
  [start, end]: [number, number],
  opts: { utc: boolean; newAfter: number | null; me: string; hasOlder: boolean },
): Row[] {
  const firstNewId = firstUnread(items, opts);
  const rows: Row[] = [];
  let prev: ChatMessageDto | null = null;
  for (let i = start; i < end; i++) {
    const m = items[i]!;
    // A deleted message only stays when people answered it.
    if (m.deletedAt && m.replyCount === 0) continue;
    const newDay = !prev || dayOf(prev.createdAt, opts.utc) !== dayOf(m.createdAt, opts.utc);
    const firstNew = m.id === firstNewId;
    rows.push({
      message: m,
      newDay,
      firstNew,
      continued:
        !newDay &&
        !firstNew &&
        !!prev &&
        !prev.deletedAt &&
        !prev.update &&
        !m.update &&
        prev.author.userId === m.author.userId &&
        Date.parse(m.createdAt) - Date.parse(prev.createdAt) < GROUP_MS,
    });
    prev = m;
  }
  return rows;
}

/** Plain text (typed before the editor is there) as a document: one paragraph, line breaks kept. */
export function textToDoc(text: string): RichDoc {
  const content = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .flatMap((line, i) => [
      ...(i > 0 ? [{ type: 'hardBreak' }] : []),
      ...(line ? [{ type: 'text', text: line }] : []),
    ]);
  return { type: 'doc', content: [{ type: 'paragraph', content }] } as unknown as RichDoc;
}

interface Node {
  type?: string;
  text?: string;
  attrs?: { label?: unknown };
  content?: Node[];
}
const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock']);

/** The words of a document, for copying and for the plain field. */
export function docToText(doc: RichDoc | null): string {
  if (!doc) return '';
  let out = '';
  const walk = (n: Node): void => {
    if (n.type === 'text') out += n.text ?? '';
    else if (n.type === 'mention') out += `@${String(n.attrs?.label ?? '')}`;
    else if (n.type === 'hardBreak') out += '\n';
    if (BLOCKS.has(n.type ?? '') && out && !out.endsWith('\n')) out += '\n';
    n.content?.forEach(walk);
  };
  walk(doc as unknown as Node);
  return out.trim();
}

type AnyNode = {
  type?: string;
  text?: string;
  attrs?: { id?: unknown };
  marks?: { type: string; attrs?: { href?: string } }[];
  content?: AnyNode[];
};

/** Tasks of this site that are linked in the text of a message, as a link or as a pasted address. */
export function taskIdsIn(m: Pick<ChatMessageDto, 'body' | 'update'>, host: string): string[] {
  if (!m.body || m.update) return [];
  const found = new Set<string>();
  const read = (s: string | undefined) => {
    for (const hit of s?.matchAll(TASK_LINK) ?? [])
      if (hit[1]!.toLowerCase() === host.toLowerCase()) found.add(hit[2]!.toLowerCase());
  };
  const walk = (n: AnyNode): void => {
    read(n.text);
    n.marks?.forEach((x) => read(x.attrs?.href));
    n.content?.forEach(walk);
  };
  walk(m.body as unknown as AnyNode);
  return [...found].slice(0, 5);
}
const TASK_LINK =
  /https?:\/\/([^/\s]+)\/tasks\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

/** User ids of the people a message mentions, first one first. */
export function mentionedIn(doc: RichDoc | null): string[] {
  const out: string[] = [];
  const walk = (n: AnyNode): void => {
    if (n.type === 'mention' && typeof n.attrs?.id === 'string') out.push(n.attrs.id);
    n.content?.forEach(walk);
  };
  if (doc) walk(doc as unknown as AnyNode);
  return out;
}

/** Around the first hit, so a long message shows why it was found. */
const LEAD = 60;
const EXCERPT = 240;

/** The search does not tell these apart (nor vowel marks and tatweel), so the marking does not either. */
const SAME = ['اأإآٱ', 'هة', 'يى'];
const MARKS = '[\u064B-\u065F\u0670\u0640]';
const loosely = (word: string): string =>
  [...word.normalize('NFC').replace(new RegExp(MARKS, 'g'), '')]
    .map((c) => {
      const same = SAME.find((s) => s.includes(c));
      return same ? `[${same}]` : c;
    })
    .join(`${MARKS}*`);

/** The part of a text a search found, cut into pieces: the words that matched and what is between them. */
export function foundIn(text: string, q: string): { text: string; hit: boolean }[] {
  const terms = (q.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [])
    .sort((a, b) => b.length - a.length)
    .map(loosely)
    .filter(Boolean);
  if (!terms.length) return [{ text: text.slice(0, EXCERPT), hit: false }];
  // The search matches the beginning of words.
  const re = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])(?:${terms.join('|')})`, 'giu');
  const first = text.search(re);
  let from = first > LEAD ? first - LEAD : 0;
  if (from) from = text.indexOf(' ', from) + 1 || from;
  const part = text.slice(from, from + EXCERPT);
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const m of part.matchAll(re)) {
    if (m.index > at) out.push({ text: part.slice(at, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    at = m.index + m[0].length;
  }
  if (at < part.length) out.push({ text: part.slice(at), hit: false });
  if (from && out.length) out.unshift({ text: '…', hit: false });
  if (from + EXCERPT < text.length) out.push({ text: '…', hit: false });
  return out;
}
