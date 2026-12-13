import { describe, expect, it } from 'vitest';
import type { FrozenVersion, Variant } from '../../lib/api/content';
import {
  canSubmit,
  canWithdraw,
  dateForColumn,
  diffSnapshots,
  draftOf,
  errorKey,
  fromDateTimeInput,
  ideaColumn,
  isDirty,
  reconcileDraft,
  isReadOnly,
  isResubmit,
  isStaleCode,
  issuesFor,
  needsTargetSelection,
  pageCount,
  patchFromDraft,
  setVariantCopy,
  setVariantMedia,
  shiftMonth,
  publishedAccounts,
  targetSelectionAccounts,
  toDateTimeInput,
  toggleTarget,
  validMonth,
  variantHasData,
  variantInputs,
  weekColumns,
  type Draft,
} from './content-logic';

const post = (status: string, canWrite = true, allowedNext: string[] = ['in_production']) =>
  ({ status, canWrite, allowedNext }) as never;

describe('pageCount', () => {
  it('has at least one page and rounds up', () => {
    expect(pageCount(0)).toBe(1);
    expect(pageCount(20)).toBe(1);
    expect(pageCount(21)).toBe(2);
    expect(pageCount(45, 20)).toBe(3);
    expect(pageCount(100, 100)).toBe(1);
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
  it('maps contract codes to friendly keys and falls back on the status', () => {
    expect(errorKey('CONTENT_APPROVAL_NO_CHANGES')).toBe('noChanges');
    expect(errorKey('CONTENT_VERSION_STALE')).toBe('versionStale');
    expect(errorKey('STALE_VERSION')).toBe('versionStale');
    expect(errorKey('CONTENT_APPROVAL_VERSION_MISMATCH')).toBe('versionMismatch');
    expect(errorKey('CONTENT_APPROVAL_NOT_IN_REVIEW')).toBe('notInReview');
    expect(errorKey('CONTENT_APPROVAL_NOT_SUBMITTER')).toBe('notSubmitter');
    expect(errorKey('CONTENT_APPROVAL_APPROVER_INVALID')).toBe('approverInvalid');
    expect(errorKey('CONTENT_TYPE_MISMATCH')).toBe('typeMismatch');
    expect(errorKey('MEDIA_NOT_READY')).toBe('mediaNotReadyError');
    expect(errorKey('MEDIA_ARCHIVED')).toBe('assetArchived');
    expect(errorKey('MEDIA_TYPE_NOT_ALLOWED')).toBe('mediaTypeNotAllowed');
    expect(errorKey('MEDIA_TOO_LARGE')).toBe('mediaTooLarge');
    expect(errorKey('SOCIAL_TARGET_SELECTION_REQUIRED')).toBe('targetSelection');
    expect(errorKey('SOMETHING_ELSE')).toBe('generic');
    expect(errorKey('HTTP_401', 401)).toBe('signedOut');
    expect(errorKey('HTTP_429', 429)).toBe('rateLimited');
    expect(errorKey('HTTP_502', 502)).toBe('unavailable');
    expect(errorKey('UNAVAILABLE', 503)).toBe('unavailable');
  });
  it('reloads the post when someone or a decision moved it on', () => {
    for (const c of [
      'CONTENT_VERSION_STALE',
      'STALE_VERSION',
      'CONTENT_APPROVAL_VERSION_MISMATCH',
      'CONTENT_APPROVAL_NOT_IN_REVIEW',
    ])
      expect(isStaleCode(c)).toBe(true);
    expect(isStaleCode('FORBIDDEN')).toBe(false);
    expect(isStaleCode('MEDIA_NOT_READY')).toBe(false);
  });
  it('recognises an account whose publish needs a target selection', () => {
    expect(needsTargetSelection({ targetSelectionRequired: true })).toBe(true);
    expect(needsTargetSelection({ targetSelectionRequired: false })).toBe(false);
  });
});

describe('publishedAccounts', () => {
  it('lists accounts with a published job at any revision, once each', () => {
    const jobs = [
      { socialAccountId: 'a', status: 'published' },
      { socialAccountId: 'a', status: 'published' },
      { socialAccountId: 'b', status: 'failed' },
      { socialAccountId: 'c', status: 'cancelled' },
    ];
    expect([...publishedAccounts(jobs)]).toEqual(['a']);
  });
});

describe('targetSelectionAccounts', () => {
  const accounts = [
    { id: 'a', targetSelectionRequired: false },
    { id: 'b', targetSelectionRequired: true },
    { id: 'c', targetSelectionRequired: false },
  ];
  it('flags accounts the API marks and accounts whose newest job failed with it', () => {
    const jobs = [
      { socialAccountId: 'a', lastErrorCode: 'target_selection_required', updatedAt: '2027-01-02' },
      { socialAccountId: 'c', lastErrorCode: 'target_selection_required', updatedAt: '2027-01-01' },
      { socialAccountId: 'c', lastErrorCode: null, updatedAt: '2027-01-03' },
    ];
    expect([...targetSelectionAccounts(accounts, jobs)].sort()).toEqual(['a', 'b']);
    expect([...targetSelectionAccounts(accounts, [])]).toEqual(['b']);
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
  it('pins the media of one channel or goes back to the post media', () => {
    const inputs = variantInputs(variants);
    expect(setVariantMedia(inputs, 'b', [{ assetVersionId: 'v2' }])[1]?.media).toEqual([
      { assetVersionId: 'v2' },
    ]);
    expect(setVariantMedia(inputs, 'a', null)[0]?.media).toBeNull();
    expect(setVariantMedia(inputs, 'a', [])[0]?.media).toEqual([]);
  });
  it('knows which variants hold work that dropping would lose', () => {
    expect(variantHasData(variants[0] as Variant)).toBe(true);
    expect(variantHasData(variants[1] as Variant)).toBe(false);
    expect(
      variantHasData({ copy: '  ', mediaMode: 'custom', effectiveMedia: [] } as unknown as Variant),
    ).toBe(false);
    expect(
      variantHasData({ copy: 'x', mediaMode: 'inherit', effectiveMedia: [] } as unknown as Variant),
    ).toBe(true);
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
  const p = {
    title: 'T',
    brief: null,
    caption: 'c',
    campaignId: null,
    ownerMembershipId: 'm1',
    dueAt: null,
  };
  it('detects changes and ignores whitespace-only ones', () => {
    const same = draftOf(p);
    expect(isDirty(p, { ...same, title: ' T ' })).toBe(false);
    expect(isDirty(p, { ...same, brief: 'x' })).toBe(true);
    expect(isDirty(p, { ...same, caption: 'c2' })).toBe(true);
    expect(isDirty(p, { ...same, campaignId: 'k' })).toBe(true);
    expect(isDirty(p, { ...same, ownerMembershipId: 'm2' })).toBe(true);
    expect(isDirty(p, { ...same, dueAt: '2027-01-02T10:30' })).toBe(true);
  });
  it('builds a patch with nulls for empty optionals and a UTC due date', () => {
    expect(
      patchFromDraft({
        title: ' T ',
        brief: ' ',
        caption: 'c',
        campaignId: '',
        ownerMembershipId: 'm1',
        dueAt: '2027-01-02T10:30',
      }),
    ).toEqual({
      title: 'T',
      brief: null,
      caption: 'c',
      campaignId: null,
      ownerMembershipId: 'm1',
      dueAt: '2027-01-02T10:30:00.000Z',
    });
  });
  it('round-trips the due date as UTC wall time', () => {
    expect(toDateTimeInput('2027-01-02T10:30:00.000Z')).toBe('2027-01-02T10:30');
    expect(toDateTimeInput(null)).toBe('');
    expect(fromDateTimeInput('')).toBeNull();
    expect(fromDateTimeInput(toDateTimeInput('2027-01-02T10:30:00.000Z'))).toBe(
      '2027-01-02T10:30:00.000Z',
    );
  });
});

describe('diffSnapshots', () => {
  const snap = (over: Partial<NonNullable<FrozenVersion['snapshot']>> = {}) =>
    ({
      title: 'T',
      brief: null,
      caption: 'c',
      variants: [
        {
          socialAccountId: 'a',
          provider: 'mock',
          accountName: 'Page',
          copy: 'hello',
          media: [{ assetId: 'x', versionNo: 1, fileName: 'a.png' }],
        },
      ],
      ...over,
    }) as NonNullable<FrozenVersion['snapshot']>;

  it('reports nothing for identical versions', () => {
    expect(diffSnapshots(snap(), snap())).toEqual([]);
  });
  it('reports the text fields, the channel copy and the channel media', () => {
    const next = snap({
      caption: 'c2',
      variants: [
        {
          socialAccountId: 'a',
          provider: 'mock',
          accountName: 'Page',
          copy: 'hello again',
          media: [{ assetId: 'x', versionNo: 2, fileName: 'a.png' }],
        },
      ],
    });
    const fields = diffSnapshots(snap(), next).map((c) => c.field);
    expect(fields).toEqual(['caption', 'channel:a:copy', 'channel:a:media']);
    expect(diffSnapshots(snap(), next)[2]).toMatchObject({
      accountName: 'Page',
      before: 'a.png v1',
      after: 'a.png v2',
    });
  });
  it('reports a change of channels', () => {
    const next = snap({
      variants: [
        { socialAccountId: 'b', provider: 'mock', accountName: 'Other', copy: 'x', media: [] },
      ],
    });
    expect(diffSnapshots(snap(), next).map((c) => c.field)).toEqual(['channels']);
  });
});

describe('monthly idea plan', () => {
  it('validates months and shifts across year ends', () => {
    expect(validMonth('2027-02')).toBe(true);
    expect(validMonth('2027-13')).toBe(false);
    expect(validMonth('27-02')).toBe(false);
    expect(shiftMonth('2027-12', 1)).toBe('2028-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
  });
  it('splits a month into four weeks that end on its last day', () => {
    const cols = weekColumns('2027-02');
    expect(cols.map((c) => c.id)).toEqual(['w1', 'w2', 'w3', 'w4']);
    expect(cols[3]).toEqual({ id: 'w4', start: '2027-02-22', end: '2027-02-28' });
    expect(weekColumns('2028-02')[3]?.end).toBe('2028-02-29');
  });
  it('places ideas by their date', () => {
    expect(ideaColumn(null, '2027-02')).toBe('unscheduled');
    expect(ideaColumn('2027-02-01', '2027-02')).toBe('w1');
    expect(ideaColumn('2027-02-14', '2027-02')).toBe('w2');
    expect(ideaColumn('2027-02-28', '2027-02')).toBe('w4');
    expect(ideaColumn('2027-03-01', '2027-02')).toBe('other');
  });
  it('moves an idea to the first day of a week or back to unscheduled', () => {
    expect(dateForColumn('w3', '2027-02')).toBe('2027-02-15');
    expect(dateForColumn('unscheduled', '2027-02')).toBeNull();
  });
});

describe('reconcileDraft', () => {
  const base: Draft = {
    title: 'T',
    brief: '',
    caption: 'c',
    campaignId: '',
    ownerMembershipId: 'm1',
    dueAt: '',
  };
  it('our own save arriving is not a conflict', () => {
    const typed = { ...base, caption: 'new' };
    expect(reconcileDraft(base, typed, typed)).toEqual({ draft: typed, conflict: false });
  });
  it('a clean draft follows a newer post', () => {
    const next = { ...base, caption: 'theirs' };
    expect(reconcileDraft(base, base, next)).toEqual({ draft: next, conflict: false });
  });
  it('unsaved edits survive a different concurrent change and are flagged', () => {
    const typed = { ...base, caption: 'mine' };
    const next = { ...base, title: 'theirs' };
    expect(reconcileDraft(base, typed, next)).toEqual({ draft: typed, conflict: true });
  });
  it('an unrelated refresh changes nothing', () => {
    const typed = { ...base, caption: 'mine' };
    expect(reconcileDraft(base, typed, base)).toEqual({ draft: typed, conflict: false });
  });
});
