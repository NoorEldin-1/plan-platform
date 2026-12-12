/**
 * The content lifecycle (spec "State rules"): Draft, In Production, In Review, Changes Requested, Approved,
 * Scheduled, Publishing, Published, Failed, Cancelled. Per-target job status is kept separately (task 3.6).
 *
 * Pure rules, no I/O. The database repeats the invariants it can (checks and the post guard trigger).
 */
export const CONTENT_STATUSES = [
  'draft',
  'in_production',
  'in_review',
  'changes_requested',
  'approved',
  'scheduled',
  'publishing',
  'published',
  'failed',
  'cancelled',
] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];

/** Who is allowed to drive a transition: a person (HTTP), the approval engine (3.3) or the publisher (3.6). */
export type TransitionActor = 'author' | 'submission' | 'approval' | 'publisher';

const ALLOWED: Record<ContentStatus, Partial<Record<ContentStatus, readonly TransitionActor[]>>> = {
  draft: { in_production: ['author'], in_review: ['submission'], cancelled: ['author'] },
  in_production: { in_review: ['submission'], cancelled: ['author'] },
  in_review: {
    changes_requested: ['approval'],
    approved: ['approval'],
    // a reviewer pulling the submission back, or an author withdrawing it
    in_production: ['author', 'approval'],
    cancelled: ['author'],
  },
  changes_requested: {
    in_production: ['author'],
    in_review: ['submission'],
    cancelled: ['author'],
  },
  approved: {
    scheduled: ['publisher'],
    in_production: ['author'],
    cancelled: ['author'],
  },
  scheduled: {
    approved: ['publisher'],
    publishing: ['publisher'],
    in_production: ['author'],
    cancelled: ['author', 'publisher'],
  },
  publishing: { published: ['publisher'], failed: ['publisher'] },
  failed: { scheduled: ['publisher'], in_production: ['author'], cancelled: ['author'] },
  published: {},
  cancelled: {},
};

export function canTransition(
  from: ContentStatus,
  to: ContentStatus,
  by: TransitionActor,
): boolean {
  return ALLOWED[from][to]?.includes(by) ?? false;
}

export function nextStatuses(from: ContentStatus): ContentStatus[] {
  return Object.keys(ALLOWED[from]) as ContentStatus[];
}

/** Terminal: nothing may change any more (published content keeps its original version). */
export const isFinal = (s: ContentStatus): boolean => s === 'published' || s === 'cancelled';

/** The content cannot be edited while a provider call is in flight or after it went out. */
export const isEditLocked = (s: ContentStatus): boolean =>
  s === 'publishing' || s === 'published' || s === 'cancelled';

/** Statuses that carry a frozen version (a submission or its approval). */
export const hasFrozenVersion = (s: ContentStatus): boolean =>
  s === 'in_review' ||
  s === 'approved' ||
  s === 'scheduled' ||
  s === 'publishing' ||
  s === 'published';

/**
 * Where a post lands after a material edit. Anything that had been submitted, approved or scheduled loses that
 * standing (fresh approval is required); a draft stays a draft.
 */
export function statusAfterMaterialEdit(from: ContentStatus): ContentStatus {
  switch (from) {
    case 'draft':
      return 'draft';
    default:
      return 'in_production';
  }
}

/** A submission can be frozen from these statuses. */
export const canSubmit = (s: ContentStatus): boolean =>
  s === 'draft' || s === 'in_production' || s === 'changes_requested';
