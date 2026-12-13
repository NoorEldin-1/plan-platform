import type {
  FrozenVersion,
  Post,
  PostPatch,
  PublishJob,
  ValidationIssue,
  Variant,
  VariantInput,
} from '../../lib/api/content';

/** Rows per page of the post and media lists (the API pages with the same size). */
export const PAGE_SIZE = 20;
/** Ideas are planned on one board, so the board loads a larger page. */
export const IDEA_PAGE_SIZE = 100;

export const pageCount = (total: number, size = PAGE_SIZE): number =>
  Math.max(1, Math.ceil(total / size));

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
  CONTENT_APPROVAL_VERSION_MISMATCH: 'versionMismatch',
  CONTENT_APPROVAL_NOT_IN_REVIEW: 'notInReview',
  CONTENT_APPROVAL_NOT_SUBMITTER: 'notSubmitter',
  CONTENT_APPROVAL_APPROVER_INVALID: 'approverInvalid',
  CONTENT_APPROVAL_NO_BRAND_APPROVER: 'noBrandApprover',
  CONTENT_APPROVAL_NO_CLIENT_APPROVER: 'noClientApprover',
  CONTENT_APPROVAL_ROUTE_MISMATCH: 'routeMismatch',
  CONTENT_APPROVAL_TEMPLATE_INVALID: 'templateInvalid',
  CONTENT_VERSION_STALE: 'versionStale',
  STALE_VERSION: 'versionStale',
  CONTENT_POST_LOCKED: 'locked',
  CONTENT_VALIDATION_BLOCKED: 'validationBlocked',
  CONTENT_INVALID_TRANSITION: 'invalidTransition',
  CONTENT_IDEA_NOT_OPEN: 'ideaNotOpen',
  CONTENT_TYPE_MISMATCH: 'typeMismatch',
  MEDIA_ASSET_ARCHIVED: 'assetArchived',
  MEDIA_ASSET_NOT_IN_BRAND: 'assetNotInBrand',
  MEDIA_KIND_MISMATCH: 'kindMismatch',
  MEDIA_NOT_READY: 'mediaNotReadyError',
  MEDIA_ARCHIVED: 'assetArchived',
  MEDIA_TYPE_NOT_ALLOWED: 'mediaTypeNotAllowed',
  MEDIA_TOO_LARGE: 'mediaTooLarge',
  SOCIAL_TARGET_SELECTION_REQUIRED: 'targetSelection',
  UNAUTHENTICATED: 'signedOut',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'notFound',
  REFERENCE_INVALID: 'referenceInvalid',
  VALIDATION_FAILED: 'validation',
  UNAVAILABLE: 'unavailable',
};
/** Falls back on the HTTP status for codes the API does not name (rate limits, gateway and server errors). */
export function errorKey(code: string, status?: number): string {
  const known = ERROR_KEYS[code];
  if (known) return known;
  if (status === 401) return 'signedOut';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'notFound';
  if (status === 429) return 'rateLimited';
  if (status !== undefined && status >= 500) return 'unavailable';
  return 'generic';
}
/** Errors after which the post must be reloaded: someone (or a decision) moved it on. */
const RELOAD_CODES = new Set([
  'STALE_VERSION',
  'CONTENT_VERSION_STALE',
  'CONTENT_APPROVAL_VERSION_MISMATCH',
  'CONTENT_APPROVAL_NOT_IN_REVIEW',
  'CONTENT_INVALID_TRANSITION',
  'CONTENT_POST_LOCKED',
]);
export const isStaleCode = (code: string): boolean => RELOAD_CODES.has(code);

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
/** A variant that holds work of its own (copy or its own media): dropping it loses that work. */
export const variantHasData = (
  v: Pick<Variant, 'copy' | 'mediaMode' | 'effectiveMedia'>,
): boolean =>
  (v.copy ?? '').trim() !== '' || (v.mediaMode === 'custom' && v.effectiveMedia.length > 0);

/** Pins the media of one channel (`null` goes back to the post's common media). */
export function setVariantMedia(
  inputs: readonly VariantInput[],
  accountId: string,
  media: { assetVersionId: string }[] | null,
): VariantInput[] {
  return inputs.map((v) => (v.socialAccountId === accountId ? { ...v, media } : v));
}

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
 * A grant that covers more than one page / location / board makes connecting fail with its own error code, and
 * publishing fail with `target_selection_required`; the API reports the second as `targetSelectionRequired` on
 * the account (derived from its newest publish attempt).
 */
export const needsTargetSelection = (account: { targetSelectionRequired: boolean }): boolean =>
  account.targetSelectionRequired;

/**
 * The accounts whose publishing needs a target selection: the account says so (newest send attempt) or the newest
 * publishing job of this post for that account failed with it.
 */
/** Accounts that already carry this post (a published job at any revision): scheduling leaves them out by default. */
export function publishedAccounts(
  jobs: readonly Pick<PublishJob, 'socialAccountId' | 'status'>[],
): Set<string> {
  return new Set(jobs.filter((j) => j.status === 'published').map((j) => j.socialAccountId));
}

export function targetSelectionAccounts(
  accounts: readonly { id: string; targetSelectionRequired: boolean }[],
  jobs: readonly Pick<PublishJob, 'socialAccountId' | 'lastErrorCode' | 'updatedAt'>[],
): Set<string> {
  const out = new Set(accounts.filter(needsTargetSelection).map((a) => a.id));
  const newest = new Map<string, (typeof jobs)[number]>();
  for (const j of jobs) {
    const cur = newest.get(j.socialAccountId);
    if (!cur || j.updatedAt > cur.updatedAt) newest.set(j.socialAccountId, j);
  }
  for (const [id, j] of newest) if (j.lastErrorCode === 'target_selection_required') out.add(id);
  return out;
}

export interface Draft {
  title: string;
  brief: string;
  caption: string;
  campaignId: string;
  ownerMembershipId: string;
  /** `YYYY-MM-DDTHH:mm` in UTC, or empty. */
  dueAt: string;
}

export const draftOf = (
  post: Pick<Post, 'title' | 'brief' | 'caption' | 'campaignId' | 'ownerMembershipId' | 'dueAt'>,
): Draft => ({
  title: post.title,
  brief: post.brief ?? '',
  caption: post.caption,
  campaignId: post.campaignId ?? '',
  ownerMembershipId: post.ownerMembershipId,
  dueAt: toDateTimeInput(post.dueAt),
});

export const sameDraft = (a: Draft, b: Draft): boolean =>
  a.title.trim() === b.title.trim() &&
  a.brief.trim() === b.brief.trim() &&
  a.caption === b.caption &&
  a.campaignId === b.campaignId &&
  a.ownerMembershipId === b.ownerMembershipId &&
  a.dueAt === b.dueAt;

/**
 * A newer post arrived. `baseline` is what the draft was last in step with, `next` what the post holds now.
 * Our own save lands as `draft === next` (no conflict); a real concurrent change while the user has unsaved edits
 * is a conflict and keeps the draft.
 */
export function reconcileDraft(
  baseline: Draft,
  draft: Draft,
  next: Draft,
): { draft: Draft; conflict: boolean } {
  if (sameDraft(draft, next) || sameDraft(baseline, next)) return { draft, conflict: false };
  if (sameDraft(draft, baseline)) return { draft: next, conflict: false };
  return { draft, conflict: true };
}

/** True when the draft differs from what the post holds (so Save can stay disabled). */
export const isDirty = (post: Parameters<typeof draftOf>[0], draft: Draft): boolean =>
  !sameDraft(draftOf(post), draft);

/** UTC wall time for a `datetime-local` input; the editor labels the field as UTC. */
export const toDateTimeInput = (iso: string | null): string => (iso ? iso.slice(0, 16) : '');
export const fromDateTimeInput = (value: string): string | null =>
  value ? `${value}:00.000Z` : null;

export function patchFromDraft(draft: Draft): PostPatch {
  return {
    title: draft.title.trim(),
    brief: draft.brief.trim() || null,
    caption: draft.caption,
    campaignId: draft.campaignId || null,
    ownerMembershipId: draft.ownerMembershipId,
    dueAt: fromDateTimeInput(draft.dueAt),
  };
}

// ---- frozen versions -----------------------------------------------------------------------------------

type Snapshot = NonNullable<FrozenVersion['snapshot']>;
export interface SnapshotChange {
  /** `title`, `brief`, `caption`, `channel:<accountId>:copy` / `:media`, `channels`. */
  field: string;
  accountName?: string;
  before: string;
  after: string;
}

/** What differs between two frozen versions (older first): the text fields, each channel's copy and media. */
export function diffSnapshots(before: Snapshot, after: Snapshot): SnapshotChange[] {
  const out: SnapshotChange[] = [];
  const text = (field: string, a: string | null, b: string | null) => {
    if ((a ?? '') !== (b ?? '')) out.push({ field, before: a ?? '', after: b ?? '' });
  };
  text('title', before.title, after.title);
  text('brief', before.brief, after.brief);
  text('caption', before.caption, after.caption);
  const names = (s: Snapshot) =>
    s.variants
      .map((v) => v.accountName)
      .sort()
      .join(', ');
  text('channels', names(before), names(after));
  const prev = new Map(before.variants.map((v) => [v.socialAccountId, v]));
  for (const v of after.variants) {
    const p = prev.get(v.socialAccountId);
    if (!p) continue;
    const copy = (a: string, b: string) => {
      if (a !== b)
        out.push({
          field: `channel:${v.socialAccountId}:copy`,
          accountName: v.accountName,
          before: a,
          after: b,
        });
    };
    copy(p.copy, v.copy);
    const media = (x: Snapshot['variants'][number]) =>
      x.media.map((m) => `${m.fileName} v${m.versionNo}`).join(', ');
    if (media(p) !== media(v))
      out.push({
        field: `channel:${v.socialAccountId}:media`,
        accountName: v.accountName,
        before: media(p),
        after: media(v),
      });
  }
  return out;
}

// ---- the monthly idea plan -------------------------------------------------------------------------------

export interface WeekColumn {
  id: 'w1' | 'w2' | 'w3' | 'w4';
  /** First and last day (`YYYY-MM-DD`). */
  start: string;
  end: string;
}

const pad = (n: number): string => String(n).padStart(2, '0');
export const validMonth = (m: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
export const monthOf = (date: string): string => date.slice(0, 7);

export function weekColumns(month: string): WeekColumn[] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = (d: number) => `${month}-${pad(d)}`;
  return [
    { id: 'w1', start: day(1), end: day(7) },
    { id: 'w2', start: day(8), end: day(14) },
    { id: 'w3', start: day(15), end: day(21) },
    { id: 'w4', start: day(22), end: day(last) },
  ];
}

/** The column an idea sits in: `unscheduled` without a date, a week of the month, or `other` (another month). */
export function ideaColumn(
  targetDate: string | null,
  month: string,
): 'unscheduled' | WeekColumn['id'] | 'other' {
  if (!targetDate) return 'unscheduled';
  if (monthOf(targetDate) !== month) return 'other';
  return (
    weekColumns(month).find((c) => targetDate >= c.start && targetDate <= c.end)?.id ?? 'other'
  );
}

/** The date an idea gets when it is moved into a column: the week's first day (null = unscheduled). */
export function dateForColumn(column: string, month: string): string | null {
  return weekColumns(month).find((c) => c.id === column)?.start ?? null;
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}
