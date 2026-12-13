import type {
  Post,
  PostPatch,
  ValidationIssue,
  Variant,
  VariantInput,
} from '../../lib/api/content';

/** Client-side page size of the post list (the API returns at most 200 posts per query). */
export const PAGE_SIZE = 20;

export function paginate<T>(
  items: readonly T[],
  page: number,
  size = PAGE_SIZE,
): { rows: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
  return { rows: items.slice((current - 1) * size, current * size), page: current, pages };
}

/** A post whose content cannot be changed from the editor (frozen for review, approved, queued or final). */
const READ_ONLY = new Set([
  'in_review',
  'approved',
  'scheduled',
  'publishing',
  'published',
  'cancelled',
]);
export const isReadOnly = (post: Pick<Post, 'status' | 'canWrite'>): boolean =>
  !post.canWrite || READ_ONLY.has(post.status);

const SUBMITTABLE = new Set(['draft', 'in_production', 'changes_requested']);
export const canSubmit = (post: Pick<Post, 'status' | 'canWrite'>): boolean =>
  post.canWrite && SUBMITTABLE.has(post.status);
export const isResubmit = (post: Pick<Post, 'status'>): boolean =>
  post.status === 'changes_requested';
/** Withdrawing a submission (or reopening an approved post) sends it back to production. */
export const canWithdraw = (post: Pick<Post, 'status' | 'canWrite' | 'allowedNext'>): boolean =>
  post.canWrite &&
  (post.status === 'in_review' || post.status === 'approved') &&
  post.allowedNext.includes('in_production');

/** The API error code -> key under `studioContent.errors`. Unknown codes fall back to `generic`. */
const ERROR_KEYS: Record<string, string> = {
  CONTENT_APPROVAL_NO_CHANGES: 'noChanges',
  CONTENT_VERSION_STALE: 'versionStale',
  STALE_VERSION: 'versionStale',
  CONTENT_POST_LOCKED: 'locked',
  CONTENT_VALIDATION_BLOCKED: 'validationBlocked',
  CONTENT_INVALID_TRANSITION: 'invalidTransition',
  CONTENT_IDEA_NOT_OPEN: 'ideaNotOpen',
  CONTENT_APPROVAL_NO_BRAND_APPROVER: 'noBrandApprover',
  CONTENT_APPROVAL_NO_CLIENT_APPROVER: 'noClientApprover',
  CONTENT_APPROVAL_ROUTE_MISMATCH: 'routeMismatch',
  MEDIA_ASSET_ARCHIVED: 'assetArchived',
  MEDIA_ASSET_NOT_IN_BRAND: 'assetNotInBrand',
  MEDIA_KIND_MISMATCH: 'kindMismatch',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'notFound',
  VALIDATION_FAILED: 'validation',
};
export const errorKey = (code: string): string => ERROR_KEYS[code] ?? 'generic';
/** Errors after which the screen must reload the post (someone moved it on). */
export const isStaleCode = (code: string): boolean =>
  code === 'STALE_VERSION' || code === 'CONTENT_VERSION_STALE';

/** The editable variant list the API expects, rebuilt from what the post currently holds. */
export function variantInputs(variants: readonly Variant[]): VariantInput[] {
  return variants.map((v) => ({
    socialAccountId: v.socialAccountId,
    copy: v.copy,
    media:
      v.mediaMode === 'custom'
        ? v.effectiveMedia.map((m) => ({ assetVersionId: m.assetVersionId }))
        : null,
  }));
}

/** Adds or removes one target account; the remaining variants keep their copy and media. */
export function toggleTarget(inputs: readonly VariantInput[], accountId: string): VariantInput[] {
  return inputs.some((v) => v.socialAccountId === accountId)
    ? inputs.filter((v) => v.socialAccountId !== accountId)
    : [...inputs, { socialAccountId: accountId, copy: null, media: null }];
}

/** Sets (or clears, with an empty string) the account-specific copy of one variant. */
export function setVariantCopy(
  inputs: readonly VariantInput[],
  accountId: string,
  copy: string,
): VariantInput[] {
  return inputs.map((v) =>
    v.socialAccountId === accountId ? { ...v, copy: copy === '' ? null : copy } : v,
  );
}

export const mediaInputs = (refs: readonly { assetVersionId: string }[]) =>
  refs.map((m) => ({ assetVersionId: m.assetVersionId }));

export function issuesFor(
  issues: readonly ValidationIssue[],
  accountId?: string,
): ValidationIssue[] {
  return issues.filter((i) => i.socialAccountId === accountId);
}

/**
 * A grant that covers more than one page / location / board makes connecting (and publishing) fail with
 * `target_selection_required`; the account then records it as its last error.
 */
export const needsTargetSelection = (account: { lastErrorCode: string | null }): boolean =>
  account.lastErrorCode === 'target_selection_required';

/** True when a patch changes nothing that the editor tracks (so Save can stay disabled). */
export function isDirty(
  post: Pick<Post, 'title' | 'brief' | 'caption' | 'campaignId'>,
  draft: { title: string; brief: string; caption: string; campaignId: string },
): boolean {
  return (
    draft.title.trim() !== post.title ||
    (draft.brief.trim() || null) !== (post.brief?.trim() || null) ||
    draft.caption !== post.caption ||
    (draft.campaignId || null) !== post.campaignId
  );
}

export function patchFromDraft(draft: {
  title: string;
  brief: string;
  caption: string;
  campaignId: string;
}): PostPatch {
  return {
    title: draft.title.trim(),
    brief: draft.brief.trim() || null,
    caption: draft.caption,
    campaignId: draft.campaignId || null,
  };
}
