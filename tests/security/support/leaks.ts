const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Ids of `tenant` that appear in `text` but were not part of the request (`sent`): a request may legitimately be
 * echoed back (an error naming the id it was given), anything else is another tenant's data.
 */
export function leakedIds(text: string, tenant: ReadonlySet<string>, sent: string): string[] {
  const given = new Set((sent.match(UUID) ?? []).map((s) => s.toLowerCase()));
  const out = new Set<string>();
  for (const m of text.match(UUID) ?? []) {
    const id = m.toLowerCase();
    if (tenant.has(id) && !given.has(id)) out.add(id);
  }
  return [...out].sort();
}
