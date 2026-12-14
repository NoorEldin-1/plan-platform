#!/usr/bin/env node
// Applies the PLAN login theme to a realm that already exists (Keycloak imports realm-*.json only when the realm is
// created, so the loginTheme in those files does not reach a running installation). Idempotent.
//
//   node infrastructure/keycloak/login-theme.mjs [--url http://localhost:8081] [--realm plan] [--registration on|off]
//   (admin credentials: KEYCLOAK_ADMIN / KEYCLOAK_ADMIN_PASSWORD)
//
// Production: open the SSH tunnel to the loopback admin listener (docs/deployment.md), restart Keycloak once so it
// loads the mounted theme (themes are cached at start), then run this against http://localhost:8081.
// `--registration on` also enables self-registration (the "Create an account" link on the sign-in page); without the
// flag the realm's setting is left as it is.
import { adminToken } from './mfa-policy.mjs';

export const THEME_SETTINGS = {
  loginTheme: 'plan',
  internationalizationEnabled: true,
  supportedLocales: ['en', 'ar'],
  defaultLocale: 'en',
};

export async function applyLoginTheme({ origin, realm = 'plan', token, registration }) {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const url = `${origin}/admin/realms/${realm}`;
  const body = { ...THEME_SETTINGS };
  if (registration !== undefined) {
    body.registrationAllowed = registration;
    if (registration) body.registrationEmailAsUsername = true;
  }
  const put = await fetch(url, { method: 'PUT', headers, body: JSON.stringify(body) });
  if (!put.ok) throw new Error(`could not update realm ${realm} (HTTP ${put.status})`);
  const current = await (await fetch(url, { headers })).json();
  if (current.loginTheme !== THEME_SETTINGS.loginTheme)
    throw new Error('the realm did not keep the login theme');
  return current;
}

const isMain =
  process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
  };
  const origin = arg('url', process.env.KEYCLOAK_URL ?? 'http://localhost:8080').replace(
    /\/+$/,
    '',
  );
  const realm = arg('realm', 'plan');
  const flag = arg('registration', undefined);
  const registration = flag === undefined ? undefined : flag === 'on';
  const token = await adminToken(origin);
  const result = await applyLoginTheme({ origin, realm, token, registration });
  console.log(
    `[login-theme] ${realm}: loginTheme=${result.loginTheme}, registrationAllowed=${result.registrationAllowed}`,
  );
}
