export interface TextPart {
  text: string;
  /** Set when the part is an address somebody wrote as plain text. */
  href?: string;
}

const ADDRESS = /(?:https?:\/\/|www\.)[^\s<>"«»“”]+/giu;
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

/** Splits plain text into words and web addresses, in order and without losing a character. */
export function linkParts(text: string): TextPart[] {
  const out: TextPart[] = [];
  let from = 0;
  for (const m of text.matchAll(ADDRESS)) {
    const before = text[m.index - 1];
    if (before && /[\p{L}\p{N}@/]/u.test(before)) continue;
    const found = trim(m[0]);
    const href = /^www\./i.test(found) ? `https://${found}` : found;
    if (!URL.canParse(href) || !/\.|localhost/.test(new URL(href).hostname)) continue;
    if (m.index > from) out.push({ text: text.slice(from, m.index) });
    out.push({ text: found, href });
    from = m.index + found.length;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}
