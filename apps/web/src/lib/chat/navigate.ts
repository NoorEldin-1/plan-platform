/** What is open beside the messages: a thread (the id of its first message) or one of the panels. */
export type Side = 'pins' | 'files' | 'search' | 'summary' | (string & {});

const PANELS = new Set(['pins', 'files', 'search', 'summary']);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Only what the screen knows; anything else in the address is ignored. */
export const readSide = (value: string | null): Side | null =>
  value && (PANELS.has(value) || UUID.test(value)) ? value : null;
export const threadOf = (side: Side | null): string | null =>
  side && !PANELS.has(side) ? side : null;
export const readSeq = (value: string | null): number | null =>
  value && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : null;

const watchers = new Set<() => void>();
/** Told at once when the screen changes its own address; the router follows a moment later. */
export const watchAddress = (fn: () => void): (() => void) => {
  watchers.add(fn);
  return () => void watchers.delete(fn);
};
const tell = () => watchers.forEach((fn) => fn());

/** `/chat/<id>` is the whole state of the screen: a conversation or a thread can be linked, and Back works. */
export function openChannel(
  id: string | null,
  at: { side?: Side | null; seq?: number } = {},
): void {
  const q = new URLSearchParams();
  if (at.side) q.set('side', at.side);
  if (at.seq) q.set('m', String(at.seq));
  const url = `${id ? `/chat/${id}` : '/chat'}${q.size ? `?${q.toString()}` : ''}`;
  if (window.location.pathname + window.location.search === url) return;
  window.history.pushState(null, '', url);
  tell();
}

/** The message in the address was shown: a reload stays here, and the same link works again. */
export function forgetSeq(side: Side | null): void {
  window.history.replaceState(
    null,
    '',
    window.location.pathname + (side ? `?side=${encodeURIComponent(side)}` : ''),
  );
  tell();
}
