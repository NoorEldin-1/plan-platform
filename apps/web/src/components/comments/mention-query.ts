/** True when a suggestion update answers the query typed last (older, late answers are dropped). */
export function isLatestAnswer(query: string | undefined, latest: string): boolean {
  return query === undefined || query === latest;
}
