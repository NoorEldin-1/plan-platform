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

/** A semantic candidate: its id and its cosine similarity to the query. */
export interface ScoredId {
  id: string;
  score: number;
}

/**
 * Similarity a semantic-only hit (one with no keyword match) must reach to be shown. The retrieval floor
 * (`SEMANTIC_MIN_SCORE`, 0.3) only keeps the vector query from returning everything; on its own a hit between that
 * floor and these values is often a loosely related record ("leave requests" finding a clinic booking app).
 * Projects are stricter: a project's text is broad, so it is "somewhat similar" to many queries.
 */
export const SEMANTIC_ONLY_MIN_SCORE = {
  project: 0.55,
  task: 0.5,
  article: 0.5,
} as const;

/**
 * Fuses keyword ids with semantic candidates. A candidate the keyword list also found always counts (it only
 * raises that hit); a semantic-only candidate counts only at `minScore` or above. Keyword hits keep priority on
 * ties (see {@link rrfMerge}).
 */
export function fuseHybrid(
  keyword: readonly string[],
  semantic: readonly ScoredId[],
  minScore: number,
): string[] {
  const kw = new Set(keyword);
  const kept = semantic.filter((h) => kw.has(h.id) || h.score >= minScore).map((h) => h.id);
  return rrfMerge([keyword, kept]);
}
