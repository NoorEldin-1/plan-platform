import { describe, expect, it } from 'vitest';
import type { InvitePreview, PreviewResult } from './api';
import { deriveScreen, screenForAcceptError } from './state';

const base: InvitePreview = {
  status: 'pending',
  organization: { name: 'Org A' },
  invitedBy: null,
  role: { key: 'employee', name: 'Employee' },
  scope: { type: 'organization', name: null },
  email: 'n•••@orga.test',
  expiresAt: '2026-12-17T00:00:00.000Z',
};
const ok = (status: InvitePreview['status']): PreviewResult => ({
  kind: 'ok',
  preview: { ...base, status },
});

describe('deriveScreen', () => {
  it('maps the preview outcomes', () => {
    expect(deriveScreen({ kind: 'not_found' }, null)).toBe('notfound');
    expect(deriveScreen({ kind: 'unavailable' }, null)).toBe('unavailable');
    expect(deriveScreen(ok('expired'), null)).toBe('expired');
    expect(deriveScreen(ok('revoked'), { email: 'newhire@orga.test' })).toBe('revoked');
    expect(deriveScreen(ok('accepted'), null)).toBe('used');
  });

  it('pending: sign in, accept, or wrong account', () => {
    expect(deriveScreen(ok('pending'), null)).toBe('signin');
    expect(deriveScreen(ok('pending'), { email: 'NewHire@orga.test' })).toBe('accept');
    expect(deriveScreen(ok('pending'), { email: 'sarah@nile.agency' })).toBe('wrong');
  });
});

describe('screenForAcceptError', () => {
  it.each([
    ['INVITATION_EMAIL_MISMATCH', 'wrong'],
    ['EMAIL_NOT_VERIFIED', 'unverified'],
    ['ALREADY_MEMBER', 'member'],
    ['INVITATION_EXPIRED', 'expired'],
    ['INVITATION_REVOKED', 'revoked'],
    ['ORGANIZATION_UNAVAILABLE', 'revoked'],
    ['INVITATION_ALREADY_USED', 'used'],
    ['INVITATION_NOT_FOUND', 'notfound'],
  ])('%s -> %s', (code, screen) => {
    expect(screenForAcceptError(code)).toBe(screen);
  });
  it('is null for anything else', () => {
    expect(screenForAcceptError('RATE_LIMITED')).toBeNull();
    expect(screenForAcceptError('HTTP_500')).toBeNull();
  });
});
