import { describe, expect, it } from 'vitest';
import {
  CONTENT_STATUSES,
  canSubmit,
  canTransition,
  isEditLocked,
  isFinal,
  nextStatuses,
  statusAfterMaterialEdit,
} from './content.lifecycle.js';
import { buildSnapshot, canonicalJson, hashSnapshot } from './content.snapshot.js';
import {
  hasBlockingIssues,
  kindOfMime,
  validateForChannels,
  type ValidationAccount,
} from './content.validation.js';

describe('content lifecycle', () => {
  it('knows the ten spec states', () => {
    expect(CONTENT_STATUSES).toHaveLength(10);
  });
  it('only the approval engine decides reviews, only the publisher schedules and publishes', () => {
    expect(canTransition('in_review', 'approved', 'approval')).toBe(true);
    expect(canTransition('in_review', 'approved', 'author')).toBe(false);
    expect(canTransition('in_review', 'changes_requested', 'approval')).toBe(true);
    expect(canTransition('approved', 'scheduled', 'publisher')).toBe(true);
    expect(canTransition('approved', 'scheduled', 'author')).toBe(false);
    expect(canTransition('scheduled', 'publishing', 'publisher')).toBe(true);
    expect(canTransition('publishing', 'published', 'publisher')).toBe(true);
    expect(canTransition('publishing', 'failed', 'publisher')).toBe(true);
  });
  it('rejects shortcuts and anything out of a final state', () => {
    expect(canTransition('draft', 'approved', 'approval')).toBe(false);
    expect(canTransition('draft', 'published', 'publisher')).toBe(false);
    expect(canTransition('publishing', 'cancelled', 'author')).toBe(false);
    for (const s of ['published', 'cancelled'] as const) {
      expect(nextStatuses(s)).toEqual([]);
      expect(isFinal(s)).toBe(true);
    }
  });
  it('locks editing while publishing and after the end', () => {
    for (const s of CONTENT_STATUSES)
      expect(isEditLocked(s)).toBe(['publishing', 'published', 'cancelled'].includes(s));
  });
  it('a material edit sends anything past draft back to production', () => {
    expect(statusAfterMaterialEdit('draft')).toBe('draft');
    for (const s of [
      'in_production',
      'in_review',
      'changes_requested',
      'approved',
      'scheduled',
      'failed',
    ] as const)
      expect(statusAfterMaterialEdit(s)).toBe('in_production');
  });
  it('submits from draft, in production and changes requested only', () => {
    expect(CONTENT_STATUSES.filter(canSubmit)).toEqual([
      'draft',
      'in_production',
      'changes_requested',
    ]);
  });
});

describe('snapshot', () => {
  it('canonical JSON ignores key order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe(
      canonicalJson({ a: [{ c: 2, d: 1 }], b: 1 }),
    );
  });
  const base = {
    postId: 'p',
    brandId: 'b',
    revision: 1,
    title: 't',
    brief: null,
    caption: 'c',
    variants: [
      {
        socialAccountId: 'b',
        provider: 'mock',
        accountType: 'test',
        accountName: 'B',
        copy: 'x',
        media: [],
      },
      {
        socialAccountId: 'a',
        provider: 'mock',
        accountType: 'test',
        accountName: 'A',
        copy: 'x',
        media: [],
      },
    ],
  };
  it('hash is stable across variant order and changes with the copy', () => {
    const h1 = hashSnapshot(buildSnapshot(base));
    const h2 = hashSnapshot(buildSnapshot({ ...base, variants: [...base.variants].reverse() }));
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    const changed = { ...base, variants: base.variants.map((v) => ({ ...v, copy: 'y' })) };
    expect(hashSnapshot(buildSnapshot(changed))).not.toBe(h1);
  });
});

describe('channel validation', () => {
  const acc = (over: Partial<ValidationAccount> = {}): ValidationAccount => ({
    id: 'a1',
    provider: 'mock',
    accountType: 'test',
    status: 'connected',
    brandId: 'b1',
    testMode: true,
    ...over,
  });
  const run = (
    a: ValidationAccount,
    copy: string,
    media: { kind: 'image' | 'video' | 'document'; fileStatus?: string; sizeBytes?: number }[] = [],
  ) =>
    validateForChannels({
      brandId: 'b1',
      accounts: new Map([[a.id, a]]),
      variants: [
        {
          socialAccountId: a.id,
          copy,
          media: media.map((m, i) => ({
            assetId: `m${i}`,
            kind: m.kind,
            sizeBytes: m.sizeBytes ?? 1,
            fileStatus: m.fileStatus ?? 'clean',
            assetArchived: false,
          })),
        },
      ],
    });
  const codes = (r: ReturnType<typeof run>) => r.map((i) => i.code);

  it('classifies mime types', () => {
    expect(kindOfMime('image/png')).toBe('image');
    expect(kindOfMime('Video/mp4')).toBe('video');
    expect(kindOfMime('application/pdf')).toBe('document');
  });
  it('needs targets', () => {
    expect(validateForChannels({ brandId: 'b', accounts: new Map(), variants: [] })).toEqual([
      { code: 'NO_TARGETS', severity: 'error' },
    ]);
  });
  it('mock account with text passes (with a test-mode warning)', () => {
    const r = run(acc(), 'hello');
    expect(hasBlockingIssues(r)).toBe(false);
    expect(codes(r)).toContain('TEST_MODE_ACCOUNT');
  });
  it('blocks disconnected, foreign-brand, unknown and unsupported accounts', () => {
    expect(codes(run(acc({ status: 'revoked' }), 'x'))).toContain('ACCOUNT_NOT_CONNECTED');
    expect(codes(run(acc({ brandId: 'other' }), 'x'))).toContain('ACCOUNT_BRAND_MISMATCH');
    expect(codes(run(acc({ accountType: 'nope' }), 'x'))).toContain('UNKNOWN_CHANNEL');
    expect(
      codes(run(acc({ provider: 'facebook', accountType: 'profile', testMode: false }), 'x')),
    ).toContain('PUBLISH_UNSUPPORTED');
  });
  it('blocks empty content, documents and media the channel cannot take', () => {
    expect(codes(run(acc(), '  '))).toContain('EMPTY_CONTENT');
    expect(codes(run(acc(), 'x', [{ kind: 'document' }]))).toContain('MEDIA_TYPE_NOT_ALLOWED');
    const yt = acc({ provider: 'youtube', accountType: 'channel', testMode: false });
    expect(codes(run(yt, 'x', [{ kind: 'image' }]))).toContain('MEDIA_TYPE_NOT_ALLOWED');
    expect(codes(run(yt, 'x'))).toContain('MEDIA_REQUIRED');
    expect(hasBlockingIssues(run(yt, 'x', [{ kind: 'video' }]))).toBe(false);
    expect(codes(run(yt, 'x', [{ kind: 'video' }]))).toContain('CAPABILITY_NOT_VERIFIED');
  });
  it('blocks media whose file is not clean yet', () => {
    expect(codes(run(acc(), 'x', [{ kind: 'image', fileStatus: 'uploaded' }]))).toContain(
      'MEDIA_NOT_READY',
    );
  });

  it('enforces the channel text, media-count and media-size limits', () => {
    const x = acc({ provider: 'x', accountType: 'profile', testMode: false });
    expect(codes(run(x, 'a'.repeat(281)))).toContain('TEXT_TOO_LONG');
    expect(codes(run(x, 'a'.repeat(280)))).not.toContain('TEXT_TOO_LONG');
    expect(codes(run(x, '\u{1F600}'.repeat(280)))).not.toContain('TEXT_TOO_LONG');
    const five = Array.from({ length: 5 }, () => ({ kind: 'image' as const }));
    expect(codes(run(x, 'x', five))).toContain('TOO_MANY_MEDIA');
    expect(codes(run(x, 'x', [{ kind: 'image', sizeBytes: 6 * 1024 * 1024 }]))).toContain(
      'MEDIA_TOO_LARGE',
    );
    expect(codes(run(acc(), 'a'.repeat(5001)))).toContain('TEXT_TOO_LONG');
  });
});
