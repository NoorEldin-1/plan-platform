import { describe, expect, it, vi } from 'vitest';
import { OrgApiError } from './org';
import { createHttpSupportAccessApi, mfaRequiredHref } from './support-access';

describe('support access client', () => {
  it('calls the API routes and turns errors into OrgApiError (MFA_REQUIRED included)', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ status: 200, body: { grants: [], maxHours: 8, scopable: [] } })
      .mockResolvedValueOnce({
        status: 403,
        body: { error: { code: 'MFA_REQUIRED', message: 'Sign in again' } },
      });
    const api = createHttpSupportAccessApi({ request });
    expect(await api.list()).toEqual({ grants: [], maxHours: 8, scopable: [] });
    const error = await api.approve('a/b', { hours: 2 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OrgApiError);
    expect((error as OrgApiError).code).toBe('MFA_REQUIRED');
    expect(request).toHaveBeenLastCalledWith('POST', '/support-access/grants/a%2Fb/approve', {
      hours: 2,
    });
  });

  it('builds a safe MFA-required link (no open redirect)', () => {
    expect(mfaRequiredHref('/admin/support-access')).toBe(
      '/mfa-required?returnTo=%2Fadmin%2Fsupport-access',
    );
    expect(mfaRequiredHref('https://evil.example')).toBe('/mfa-required?returnTo=%2Fdashboard');
    expect(mfaRequiredHref('//evil.example')).toBe('/mfa-required?returnTo=%2Fdashboard');
  });
});
