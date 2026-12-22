#!/usr/bin/env node
// Applies the Plane login theme to a realm that already exists (Keycloak imports realm-*.json only when the realm is
// created, so the loginTheme in those files does not reach a running installation). Idempotent.
//
//   node infrastructure/keycloak/login-theme.mjs [--url http://localhost:8081] [--realm plan] [--registration on|off]
//   (admin credentials: KEYCLOAK_ADMIN / KEYCLOAK_ADMIN_PASSWORD)
//
// Production: open the SSH tunnel to the loopback admin listener (docs/deployment.md), restart Keycloak once so it
// loads the mounted theme (themes are cached at start), then run this against http://localhost:8081.
// `--registration on|off` sets self-registration (the "Create an account" link on the sign-in page, plus the web app's
// AUTH_REGISTRATION_ENABLED flag); without it the realm's setting is left as it is. Production is invitation-only
// (off). `on` is refused while the realm requires e-mail verification but has no SMTP server (new accounts could never
// verify); pass --allow-without-smtp to override.
import { adminToken } from './mfa-policy.mjs';

export const THEME_SETTINGS = {
  loginTheme: 'plan',
  internationalizationEnabled: true,
  supportedLocales: ['en', 'ar'],
  defaultLocale: 'en',
};

/** `on` -> true, `off` -> false, nothing -> undefined (leave as is); anything else is an error. */
export function parseRegistration(flag) {
  if (flag === undefined) return undefined;
  if (flag === 'on') return true;
  if (flag === 'off') return false;
  throw new Error(`--registration must be "on" or "off" (got ${JSON.stringify(flag)})`);
}

export async function applyLoginTheme({
  origin,
  realm = 'plan',
  token,
  registration,
  allowWithoutSmtp = false,
}) {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const url = `${origin}/admin/realms/${realm}`;
  const body = { ...THEME_SETTINGS };
  if (registration !== undefined) {
    if (registration && !allowWithoutSmtp) {
      const before = await (await fetch(url, { headers })).json();
      if (before.verifyEmail && !before.smtpServer?.host)
        throw new Error(
          `realm ${realm} requires e-mail verification but has no SMTP server: configure SMTP first, or pass --allow-without-smtp`,
        );
    }
    body.registrationAllowed = registration;
    if (registration) body.registrationEmailAsUsername = true;
  }
  const put = await fetch(url, { method: 'PUT', headers, body: JSON.stringify(body) });
  if (!put.ok) throw new Error(`could not update realm ${realm} (HTTP ${put.status})`);
  const current = await (await fetch(url, { headers })).json();
  if (current.loginTheme !== THEME_SETTINGS.loginTheme)
    throw new Error('the realm did not keep the login theme');
  if (registration !== undefined && current.registrationAllowed !== registration)
    throw new Error('the realm did not keep the registration setting');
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
  const registration = parseRegistration(arg('registration', undefined));
  const allowWithoutSmtp = process.argv.includes('--allow-without-smtp');
  const token = await adminToken(origin);
  const result = await applyLoginTheme({ origin, realm, token, registration, allowWithoutSmtp });
  console.log(
    `[login-theme] ${realm}: loginTheme=${result.loginTheme}, registrationAllowed=${result.registrationAllowed}`,
  );
}
