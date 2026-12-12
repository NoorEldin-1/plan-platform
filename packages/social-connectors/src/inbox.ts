import type { InboxEvent } from './types.js';

/** Deduplicates API-polled and webhook-delivered events by provider event id (first delivery wins). */
export function dedupeEvents(
  events: readonly InboxEvent[],
  seen: ReadonlySet<string> = new Set(),
): InboxEvent[] {
  const ids = new Set(seen);
  const out: InboxEvent[] = [];
  for (const e of events) {
    if (ids.has(e.id)) continue;
    ids.add(e.id);
    out.push(e);
  }
  return out;
}

/** Walks every page of a cursor-paginated fetch, with a hard page cap (provider quotas). */
export async function collectPages<T>(
  fetchPage: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>,
  maxPages = 20,
): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < maxPages; i += 1) {
    const page = await fetchPage(cursor);
    out.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return out;
}
