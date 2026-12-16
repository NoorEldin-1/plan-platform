/**
 * Orders @mention candidates for the text typed after `@`. The search also matches e-mail addresses, and in one
 * organization those usually share a domain (`@acme.com`), so typing part of the domain matches everybody: people
 * whose name starts with the text come first, then names that contain it, then e-mail-only matches; ties stay in
 * name order.
 */
export function rankMentionCandidates<T extends { displayName: string }>(
  q: string | undefined,
  items: T[],
): T[] {
  const needle = (q ?? '').trim().toLowerCase();
  if (!needle) return items;
  const rank = (name: string) => {
    const n = name.toLowerCase();
    if (n.startsWith(needle)) return 0;
    if (n.split(/\s+/).some((w) => w.startsWith(needle))) return 1;
    if (n.includes(needle)) return 2;
    return 3;
  };
  return items
    .map((item, i) => ({ item, i, r: rank(item.displayName) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item);
}
