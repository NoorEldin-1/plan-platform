import { describe, expect, it } from 'vitest';
import { AuthConfigError, loadAuthConfig } from './auth.config.js';

const base = { OIDC_ISSUER: 'http://localhost:8080/realms/plan', OIDC_AUDIENCE: 'plan-api' };

describe('loadAuthConfig', () => {
  it('reads issuer and audience with a 5 second default skew', () => {
    expect(loadAuthConfig(base)).toEqual({
      issuer: base.OIDC_ISSUER,
      audience: 'plan-api',
      clockToleranceSeconds: 5,
    });
  });

  it('refuses to start without issuer or audience (never "accept everything")', () => {
    expect(() => loadAuthConfig({ OIDC_AUDIENCE: 'plan-api' })).toThrow(AuthConfigError);
    expect(() => loadAuthConfig({ OIDC_ISSUER: base.OIDC_ISSUER })).toThrow(AuthConfigError);
    expect(() => loadAuthConfig({ ...base, OIDC_AUDIENCE: '  ' })).toThrow(AuthConfigError);
  });

  it('rejects issuers that are not http(s) URLs', () => {
    expect(() => loadAuthConfig({ ...base, OIDC_ISSUER: 'not a url' })).toThrow(AuthConfigError);
    expect(() => loadAuthConfig({ ...base, OIDC_ISSUER: 'file:///etc/passwd' })).toThrow(
      AuthConfigError,
    );
  });

  it('requires https in production', () => {
    expect(() =>
      loadAuthConfig({
        ...base,
        OIDC_ISSUER: 'http://id.example.com/realms/plan',
        NODE_ENV: 'production',
      }),
    ).toThrow(/https/);
    expect(() =>
      loadAuthConfig({
        ...base,
        OIDC_ISSUER: 'http://localhost.evil.example/realms/plan',
        NODE_ENV: 'production',
      }),
    ).toThrow(/https/);
    expect(
      loadAuthConfig({
        ...base,
        OIDC_ISSUER: 'https://id.example.com/realms/plan',
        NODE_ENV: 'production',
      }).issuer,
    ).toBe('https://id.example.com/realms/plan');
  });

  it('allows plain http in production only for an issuer on this machine (loopback)', () => {
    for (const issuer of [
      'http://localhost:8080/realms/plan',
      'http://127.0.0.1:8080/realms/plan',
    ]) {
      expect(loadAuthConfig({ ...base, OIDC_ISSUER: issuer, NODE_ENV: 'production' }).issuer).toBe(
        issuer,
      );
    }
  });

  it('bounds the clock tolerance', () => {
    expect(
      loadAuthConfig({ ...base, OIDC_CLOCK_TOLERANCE_SECONDS: '10' }).clockToleranceSeconds,
    ).toBe(10);
    expect(() => loadAuthConfig({ ...base, OIDC_CLOCK_TOLERANCE_SECONDS: '600' })).toThrow(
      AuthConfigError,
    );
    expect(() => loadAuthConfig({ ...base, OIDC_CLOCK_TOLERANCE_SECONDS: '-1' })).toThrow(
      AuthConfigError,
    );
    expect(() => loadAuthConfig({ ...base, OIDC_CLOCK_TOLERANCE_SECONDS: 'abc' })).toThrow(
      AuthConfigError,
    );
  });
});
