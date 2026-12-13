import { describe, expect, it } from 'vitest';
import type { Variant } from '../../lib/api/content';
import {
  canSubmit,
  canWithdraw,
  errorKey,
  isDirty,
  isReadOnly,
  isResubmit,
  isStaleCode,
  issuesFor,
  needsTargetSelection,
  paginate,
  patchFromDraft,
  setVariantCopy,
  toggleTarget,
  variantInputs,
} from './content-logic';

const post = (status: string, canWrite = true, allowedNext: string[] = ['in_production']) =>
  ({ status, canWrite, allowedNext }) as never;

describe('paginate', () => {
  const items = Array.from({ length: 45 }, (_, i) => i);
  it('slices pages and clamps out-of-range pages', () => {
    expect(paginate(items, 1).rows).toHaveLength(20);
    expect(paginate(items, 3).rows).toEqual([40, 41, 42, 43, 44]);
    expect(paginate(items, 99).page).toBe(3);
    expect(paginate(items, -4).page).toBe(1);
    expect(paginate(items, Number.NaN).page).toBe(1);
  });
  it('has one empty page for no items', () => {
    expect(paginate([], 1)).toEqual({ rows: [], page: 1, pages: 1 });
  });
});

describe('post state rules', () => {
  it('is read-only while frozen, queued or final, and without write permission', () => {
    for (const s of ['in_review', 'approved', 'scheduled', 'publishing', 'published', 'cancelled'])
      expect(isReadOnly(post(s))).toBe(true);
    for (const s of ['draft', 'in_production', 'changes_requested', 'failed'])
      expect(isReadOnly(post(s))).toBe(false);
    expect(isReadOnly(post('draft', false))).toBe(true);
  });
  it('submits from draft, production and changes requested; the last is a resubmit', () => {
    expect(canSubmit(post('draft'))).toBe(true);
    expect(canSubmit(post('in_review'))).toBe(false);
    expect(canSubmit(post('draft', false))).toBe(false);
    expect(isResubmit(post('changes_requested'))).toBe(true);
    expect(isResubmit(post('draft'))).toBe(false);
  });
  it('withdraws only a submission or an approved post the user can write', () => {
    expect(canWithdraw(post('in_review'))).toBe(true);
    expect(canWithdraw(post('approved'))).toBe(true);
    expect(canWithdraw(post('draft'))).toBe(false);
    expect(canWithdraw(post('in_review', false))).toBe(false);
    expect(canWithdraw(post('in_review', true, []))).toBe(false);
  });
});

describe('errors', () => {
  it('maps contract codes to friendly keys and falls back', () => {
    expect(errorKey('CONTENT_APPROVAL_NO_CHANGES')).toBe('noChanges');
    expect(errorKey('CONTENT_VERSION_STALE')).toBe('versionStale');
    expect(errorKey('STALE_VERSION')).toBe('versionStale');
    expect(errorKey('SOMETHING_ELSE')).toBe('generic');
    expect(isStaleCode('CONTENT_VERSION_STALE')).toBe(true);
    expect(isStaleCode('FORBIDDEN')).toBe(false);
  });
  it('recognises a social grant that needs a target selection', () => {
    expect(needsTargetSelection({ lastErrorCode: 'target_selection_required' })).toBe(true);
    expect(needsTargetSelection({ lastErrorCode: null })).toBe(false);
  });
});

describe('variants', () => {
  const variants = [
    {
      socialAccountId: 'a',
      copy: 'own',
      mediaMode: 'custom',
      effectiveMedia: [{ assetVersionId: 'v1' }],
    },
    {
      socialAccountId: 'b',
      copy: null,
      mediaMode: 'inherit',
      effectiveMedia: [{ assetVersionId: 'v9' }],
    },
  ] as unknown as Variant[];

  it('rebuilds inputs: custom media is pinned, inherited media stays inherited', () => {
    expect(variantInputs(variants)).toEqual([
      { socialAccountId: 'a', copy: 'own', media: [{ assetVersionId: 'v1' }] },
      { socialAccountId: 'b', copy: null, media: null },
    ]);
  });
  it('toggles a target on and off without touching the others', () => {
    const inputs = variantInputs(variants);
    expect(toggleTarget(inputs, 'c').map((v) => v.socialAccountId)).toEqual(['a', 'b', 'c']);
    expect(toggleTarget(inputs, 'a').map((v) => v.socialAccountId)).toEqual(['b']);
  });
  it('sets and clears the copy of one variant', () => {
    const inputs = variantInputs(variants);
    expect(setVariantCopy(inputs, 'b', 'hello')[1]?.copy).toBe('hello');
    expect(setVariantCopy(inputs, 'a', '')[0]?.copy).toBeNull();
  });
  it('filters validation issues per account (post-level ones have none)', () => {
    const issues = [
      { code: 'NO_TARGETS', severity: 'error' as const },
      { code: 'TEXT_TOO_LONG', severity: 'error' as const, socialAccountId: 'a' },
    ];
    expect(issuesFor(issues)).toHaveLength(1);
    expect(issuesFor(issues, 'a')).toHaveLength(1);
    expect(issuesFor(issues, 'z')).toHaveLength(0);
  });
});

describe('draft', () => {
  const p = { title: 'T', brief: null, caption: 'c', campaignId: null };
  it('detects changes and ignores whitespace-only ones', () => {
    expect(isDirty(p, { title: ' T ', brief: '', caption: 'c', campaignId: '' })).toBe(false);
    expect(isDirty(p, { title: 'T', brief: 'x', caption: 'c', campaignId: '' })).toBe(true);
    expect(isDirty(p, { title: 'T', brief: '', caption: 'c2', campaignId: '' })).toBe(true);
    expect(isDirty(p, { title: 'T', brief: '', caption: 'c', campaignId: 'k' })).toBe(true);
  });
  it('builds a patch with nulls for empty optionals', () => {
    expect(patchFromDraft({ title: ' T ', brief: ' ', caption: 'c', campaignId: '' })).toEqual({
      title: 'T',
      brief: null,
      caption: 'c',
      campaignId: null,
    });
  });
});
