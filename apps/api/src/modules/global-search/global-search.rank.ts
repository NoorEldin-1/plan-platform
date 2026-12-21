/** Reciprocal rank fusion constant (the usual 60: a rank-1 hit in one list is worth about one rank-1 in another). */
export const RRF_K = 60;

/**
 * Merges ranked id lists with reciprocal rank fusion: score(id) = sum over lists of 1 / (K + rank). Ties keep the
 * order of first appearance (the keyword list is passed first, so it wins ties). Duplicates inside a list count once.
 */
export function rrfMerge(lists: readonly (readonly string[])[], k = RRF_K): string[] {
  const score = new Map<string, number>();
  const first = new Map<string, number>();
  let seq = 0;
  for (const list of lists) {
    const seen = new Set<string>();
    list.forEach((id, i) => {
      if (seen.has(id)) return;
      seen.add(id);
      score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1));
      if (!first.has(id)) first.set(id, seq++);
    });
  }
  return [...score.keys()].sort(
    (a, b) => score.get(b)! - score.get(a)! || first.get(a)! - first.get(b)!,
  );
}
