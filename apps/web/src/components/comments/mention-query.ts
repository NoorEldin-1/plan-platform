/** True when a suggestion update answers the query typed last (older, late answers are dropped). */
export function isLatestAnswer(query: string | undefined, latest: string): boolean {
  return query === undefined || query === latest;
}

/** A name has a few words; what is longer, or starts with a space, is a sentence with an "@" in it. */
const MAX_WORDS = 4;
const MAX_LENGTH = 60;

export const isNameLike = (query: string): boolean =>
  !/^\s/.test(query) && query.length <= MAX_LENGTH && query.trim().split(/\s+/).length <= MAX_WORDS;

/**
 * The people of an answer that still fit what is typed now. Once the query has a space in it, Enter must never put a
 * person in the place of a sentence ("@Sara thanks") because an older answer is still shown.
 */
export function stillFitting<T extends { displayName: string }>(
  people: readonly T[],
  query: string,
): T[] {
  if (!/\s/.test(query)) return [...people];
  if (!isNameLike(query)) return [];
  const q = query.trim().replace(/\s+/g, ' ').toLowerCase();
  return people.filter((p) => p.displayName.toLowerCase().includes(q));
}
