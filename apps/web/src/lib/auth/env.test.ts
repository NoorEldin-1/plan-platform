import { describe, expect, it } from 'vitest';
import { AuthEnvError, readAuthEnv, tryReadAuthEnv } from './env';

type Env = Record<string, string | undefined>;
const read = (env: Env) => readAuthEnv(env as NodeJS.ProcessEnv);
const tryRead = (env: Env) => tryReadAuthEnv(env as NodeJS.ProcessEnv);

const base = {
  OIDC_ISSUER: 'http://localhost:8080/realms/plan',
  OIDC_CLIENT_ID: 'plan-web',
  OIDC_CLIENT_SECRET: 'secret',
  SESSION_SECRET: 'a-development-session-secret-0123456789',
};

describe('readAuthEnv', () => {
  it('applies development defaults for the URLs', () => {
    const env = read(base);
    expect(env).toMatchObject({
      appOrigin: 'http://localhost:3000',
      apiBaseUrl: 'http://localhost:4000/api/v1',
      issuer: 'http://localhost:8080/realms/plan',
      redirectUri: 'http://localhost:3000/auth/callback',
      postLogoutRedirectUri: 'http://localhost:3000/login',
      sessionTtlSeconds: 8 * 3600,
      secureCookies: false,
    });
  });

  it('keeps the issuer exactly as configured (it is compared literally with the iss claim)', () => {
    expect(read({ ...base, OIDC_ISSUER: 'http://localhost:8080/realms/plan/' }).issuer).toBe(
      'http://localhost:8080/realms/plan/',
    );
  });

  it.each(['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'SESSION_SECRET'] as const)(
    'requires %s',
    (name) => {
      expect(() => read({ ...base, [name]: '' })).toThrow(AuthEnvError);
      const { [name]: _removed, ...rest } = base;
      expect(() => read(rest)).toThrow(AuthEnvError);
    },
  );

  it('refuses a short session secret', () => {
    expect(() => read({ ...base, SESSION_SECRET: 'short' })).toThrow(/32/);
  });

  it('validates URLs', () => {
    expect(() => read({ ...base, APP_URL: 'nope' })).toThrow(AuthEnvError);
    expect(() => read({ ...base, API_URL: 'ftp://x' })).toThrow(AuthEnvError);
    expect(() => read({ ...base, API_BASE_PATH: 'C:/Program Files/Git/api/v1' })).toThrow(
      /API_BASE_PATH/,
    );
    expect(read({ ...base, API_BASE_PATH: '/api/v2/' }).apiBaseUrl).toBe(
      'http://localhost:4000/api/v2',
    );
  });

  it('forwards nothing by default: no proxy secret, no trusted proxies', () => {
    expect(read(base)).toMatchObject({ internalProxySecret: undefined, trustedProxyHops: 0 });
  });

  it('reads the internal proxy secret and the number of trusted proxies', () => {
    const secret = 'internal-proxy-secret-0123456789-abcdef';
    expect(read({ ...base, INTERNAL_PROXY_SECRET: secret, TRUSTED_PROXY_HOPS: '1' })).toMatchObject(
      {
        internalProxySecret: secret,
        trustedProxyHops: 1,
      },
    );
    expect(read({ ...base, INTERNAL_PROXY_SECRET: '   ' }).internalProxySecret).toBeUndefined();
  });

  it('refuses a short or development-valued proxy secret and a nonsensical hop count', () => {
    expect(() => read({ ...base, INTERNAL_PROXY_SECRET: 'short' })).toThrow(/at least 32/);
    expect(() =>
      read({
        ...base,
        NODE_ENV: 'production',
        APP_URL: 'https://plan.example.com',
        API_URL: 'https://api.example.com',
        OIDC_ISSUER: 'https://sso.example.com/realms/plan',
        INTERNAL_PROXY_SECRET: 'dev-only-internal-proxy-secret-change-me-0123456789',
      }),
    ).toThrow(/development value/);
    for (const hops of ['-1', '6', '1.5', 'many']) {
      expect(() => read({ ...base, TRUSTED_PROXY_HOPS: hops })).toThrow(/TRUSTED_PROXY_HOPS/);
    }
  });

  it('bounds the session lifetime', () => {
    expect(read({ ...base, SESSION_TTL_SECONDS: '3600' }).sessionTtlSeconds).toBe(3600);
    expect(() => read({ ...base, SESSION_TTL_SECONDS: '5' })).toThrow(AuthEnvError);
    expect(() => read({ ...base, SESSION_TTL_SECONDS: 'abc' })).toThrow(AuthEnvError);
  });

  describe('production', () => {
    const prod = {
      ...base,
      NODE_ENV: 'production',
      APP_URL: 'https://plan.example.com',
      API_URL: 'https://api.plan.example.com',
      OIDC_ISSUER: 'https://id.example.com/realms/plan',
      SESSION_SECRET: 'x7Gq2Zp9Lm4Vt8Rk1Ws6Yd3Hb5Nc0Jf-prod-secret',
      OIDC_CLIENT_SECRET: 'x7Gq2Zp9Lm4Vt8Rk1Ws6Yd3Hb5Nc0Jf-prod-secret',
    };

    it('refuses a weak client secret', () => {
      expect(() => read({ ...prod, OIDC_CLIENT_SECRET: 'plan-web-dev-secret' })).toThrow(
        /OIDC_CLIENT_SECRET must be at least 32/,
      );
    });

    it('uses Secure cookies and accepts a complete configuration', () => {
      expect(read(prod).secureCookies).toBe(true);
    });

    it('does not guess URLs', () => {
      const { APP_URL: _a, ...noApp } = prod;
      expect(() => read(noApp)).toThrow(/APP_URL/);
      const { API_URL: _b, ...noApi } = prod;
      expect(() => read(noApi)).toThrow(/API_URL/);
    });

    it('requires an https issuer', () => {
      expect(() => read({ ...prod, OIDC_ISSUER: 'http://id.example.com/realms/plan' })).toThrow(
        /https/,
      );
      expect(() =>
        read({ ...prod, OIDC_ISSUER: 'http://localhost.evil.example/realms/plan' }),
      ).toThrow(/https/);
    });

    it('allows a plain http issuer only on loopback (a single-host stack, never over a network)', () => {
      for (const issuer of [
        'http://localhost:8080/realms/plan',
        'http://127.0.0.1:8080/realms/plan',
      ]) {
        expect(read({ ...prod, OIDC_ISSUER: issuer }).issuer).toBe(issuer);
      }
    });

    it('refuses the development session secret', () => {
      expect(() =>
        read({
          ...prod,
          SESSION_SECRET: 'dev-only-session-secret-change-me-0123456789abcdef',
        }),
      ).toThrow(/development value/);
    });
  });

  it('serves Secure cookies in any environment when the app is on https', () => {
    expect(read({ ...base, APP_URL: 'https://plan.test' }).secureCookies).toBe(true);
  });
});

describe('tryReadAuthEnv', () => {
  it('returns undefined instead of throwing when sign-in is not configured', () => {
    expect(tryRead({})).toBeUndefined();
    expect(tryRead(base)).toBeDefined();
  });
});
