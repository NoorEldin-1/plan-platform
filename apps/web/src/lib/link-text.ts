export interface TextPart {
  text: string;
  /** Set when the part is an address somebody wrote as plain text. */
  href?: string;
}

const REST = `[^\\s<>"«»“”]`;
/** Endings that people write without https://. Not those that are file endings too (.md, .sh, .ai). */
const ENDINGS =
  'com|net|org|edu|gov|info|biz|io|dev|app|co|me|tech|online|store|shop|site|cloud|agency|studio|media|eg|sa|ae|kw|qa|bh|om|jo|lb|ma|tn|dz|ly|iq|uk|us|eu|de|fr|it|es|nl|tr|in|ca|au';
const ADDRESS = new RegExp(
  [
    `(?:https?://|www\\.|mailto:)${REST}+`,
    `(?<![\\w.+-])[\\w.+-]{1,64}@(?:[a-z0-9-]{1,63}\\.){1,8}[a-z]{2,24}`,
    `(?<![\\w.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.){1,8}(?:${ENDINGS})(?![\\w-]|\\.[a-z0-9])(?::\\d{2,5})?(?:[/?#]${REST}*)?`,
  ].join('|'),
  'giu',
);
/** Punctuation that closes the sentence, not the address. */
const TAIL = /[.,;:!?'*_~،؛؟…]$/u;
const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** Finds the end of an address: a closing bracket belongs to it only when it was opened inside it. */
function trim(address: string): string {
  let s = address;
  for (;;) {
    const last = s.at(-1) ?? '';
    const open = PAIRS[last];
    if (TAIL.test(s) || (open && s.split(last).length > s.split(open).length)) s = s.slice(0, -1);
    else return s;
  }
}

function hrefOf(found: string): string | undefined {
  if (/^mailto:/i.test(found)) return found.includes('@') ? found : undefined;
  if (/^https?:/i.test(found)) {
    if (!URL.canParse(found)) return undefined;
    return /\.|^localhost$/.test(new URL(found).hostname) ? found : undefined;
  }
  if (/^[^/?#]+@/.test(found)) return `mailto:${found}`;
  const href = `https://${found}`;
  return URL.canParse(href) && new URL(href).hostname.replace(/^www\./, '').includes('.')
    ? href
    : undefined;
}

/** Splits plain text into words and addresses (web and e-mail), in order and without losing a character. */
export function linkParts(text: string): TextPart[] {
  const out: TextPart[] = [];
  let from = 0;
  for (const m of text.matchAll(ADDRESS)) {
    const before = text[m.index - 1];
    if (before && /[\p{L}\p{N}@/.:_-]/u.test(before)) continue;
    const found = trim(m[0]);
    const href = hrefOf(found);
    if (!href) continue;
    if (m.index > from) out.push({ text: text.slice(from, m.index) });
    out.push({ text: found, href });
    from = m.index + found.length;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}

const START = 40;
const END = 16;
/** Direction marks, spaces and control characters could make an address look like another one. */
const UNSAFE = /[\s\p{C}]/u;

/** An address as people read it: no https://, Arabic letters instead of %D8%A7, and the middle left out when long. */
export function shortAddress(href: string): string {
  let s = href.replace(/^(?:https?:\/\/(?:www\.)?|mailto:)/i, '').replace(/\/$/, '');
  try {
    const read = decodeURI(s);
    if (!UNSAFE.test(read)) s = read;
  } catch {
    // Not valid UTF-8 behind the percent signs: shown as it is.
  }
  const chars = [...s];
  return chars.length > START + END + 3
    ? `${chars.slice(0, START).join('')}…${chars.slice(-END).join('')}`
    : s;
}

/** The site a link really goes to, when its words name another one. */
export function otherSite(words: string, href: string): string | null {
  const named = linkParts(words.trim());
  const claimed = named.length === 1 ? named[0]!.href : undefined;
  if (!claimed || !/^https?:/i.test(claimed) || !URL.canParse(href)) return null;
  const site = (u: string) => new URL(u).hostname.replace(/^www\./, '');
  return site(claimed) === site(href) ? null : site(href);
}
