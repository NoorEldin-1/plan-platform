import { z } from 'zod';

export const SEARCH_TYPES = ['projects', 'tasks', 'people', 'articles'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];
export const SEARCH_GROUP_MAX = 25;

/**
 * `GET /search`: one query across the groups the caller may read; `type` narrows it to one group. `semantic=1` adds
 * the meaning-based half (one embedding call): clients send it only on a deliberate search (submit, or a pause in
 * typing), never per keystroke. Without it the search is keyword only.
 */
export const globalSearchQuery = z.strictObject({
  q: z.string().trim().min(1).max(100),
  type: z.enum(SEARCH_TYPES).optional(),
  /** Results per group. */
  limit: z.coerce.number().int().min(1).max(SEARCH_GROUP_MAX).default(10),
  semantic: z.enum(['0', '1']).optional(),
});
export type GlobalSearchQuery = z.output<typeof globalSearchQuery>;

export interface ProjectHitDto {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: string;
}

export interface TaskHitDto {
  id: string;
  code: string;
  title: string;
  status: string;
  project: { id: string; code: string; title: string; titleAr: string | null };
}

export interface PersonHitDto {
  membershipId: string;
  displayName: string;
  email: string;
}

export interface ArticleHitDto {
  id: string;
  title: string;
  kind: string;
  status: string;
  snippet: string;
}

export interface GlobalSearchDto {
  q: string;
  groups: {
    projects: ProjectHitDto[];
    tasks: TaskHitDto[];
    people: PersonHitDto[];
    articles: ArticleHitDto[];
  };
}
