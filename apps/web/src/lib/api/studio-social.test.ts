import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import {
  accountNeedsAttention,
  capabilityTone,
  createHttpStudioSocialApi,
  humanize,
  safeAuthorizationUrl,
} from './studio-social';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpStudioSocialApi', () => {
  it('unwraps provider and account lists and sends only the set filters', async () => {
    const { t, request } = transport(200, { items: [{ provider: 'x' }] });
    const api = createHttpStudioSocialApi(t);
    expect(await api.listProviders()).toEqual([{ provider: 'x' }]);
    expect(request).toHaveBeenLastCalledWith('GET', '/social/providers', undefined);
    await api.listAccounts({ brandId: 'b1', status: 'connected' });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/social/accounts?status=connected&brandId=b1',
      undefined,
    );
  });

  it('posts the OAuth handshake: connect, callback, reauthorize, disconnect', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpStudioSocialApi(t);
    await api.connect({ provider: 'mock', brandId: null });
    expect(request).toHaveBeenLastCalledWith('POST', '/social/accounts/connect', {
      provider: 'mock',
      brandId: null,
    });
    await api.callback({ state: 's'.repeat(20), code: 'c' });
    expect(request).toHaveBeenLastCalledWith('POST', '/social/accounts/callback', {
      state: 's'.repeat(20),
      code: 'c',
    });
    await api.reauthorize('a/1');
    expect(request).toHaveBeenLastCalledWith('POST', '/social/accounts/a%2F1/reauthorize', {});
    await api.check('a/1');
    expect(request).toHaveBeenLastCalledWith('POST', '/social/accounts/a%2F1/check', {});
    await api.disconnect('a1', 4);
    expect(request).toHaveBeenLastCalledWith('POST', '/social/accounts/a1/disconnect', {
      expectedVersion: 4,
    });
  });

  it('keeps the stable error code of a refused callback', async () => {
    const { t } = transport(400, { error: { code: 'SOCIAL_INVALID_OAUTH_STATE', message: 'x' } });
    const err = await createHttpStudioSocialApi(t)
      .callback({ state: 's'.repeat(20) })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 400, code: 'SOCIAL_INVALID_OAUTH_STATE' });
  });
});

describe('capability helpers', () => {
  it('only verified is green; not_verified is a warning', () => {
    expect(capabilityTone('verified')).toBe('green');
    expect(capabilityTone('not_verified')).toBe('amber');
    expect(capabilityTone('unsupported')).toBe('gray');
  });
  it('flags every account that is not connected', () => {
    expect(accountNeedsAttention({ status: 'connected' })).toBe(false);
    expect(accountNeedsAttention({ status: 'reauthorization_required' })).toBe(true);
  });
});

describe('safeAuthorizationUrl', () => {
  it('allows https and plain http only on loopback', () => {
    expect(safeAuthorizationUrl('https://www.facebook.com/dialog/oauth?x=1')).toContain('facebook');
    expect(safeAuthorizationUrl('http://localhost:4900/oauth/authorize')).toBeTruthy();
    expect(safeAuthorizationUrl('http://evil.example/oauth')).toBeNull();
    expect(safeAuthorizationUrl('javascript:alert(1)')).toBeNull();
    expect(safeAuthorizationUrl('data:text/html,x')).toBeNull();
    expect(safeAuthorizationUrl('not a url')).toBeNull();
  });
  it('humanizes an enum without a translation', () => {
    expect(humanize('business_page')).toBe('Business page');
  });
});
