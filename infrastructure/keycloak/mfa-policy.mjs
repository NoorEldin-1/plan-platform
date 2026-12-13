#!/usr/bin/env node
// MFA policy for the PLAN realm (task 4.8a), applied through the Keycloak admin API. Idempotent.
//
//   node infrastructure/keycloak/mfa-policy.mjs [--url http://localhost:8080] [--realm plan]
//   (admin credentials: KEYCLOAK_ADMIN / KEYCLOAK_ADMIN_PASSWORD, defaults admin/admin for the local stack)
//
// What it does:
//  1. Gives the browser flow's password form and OTP form an "authentication method reference", so access tokens
//     carry `amr: ["pwd"]` or `amr: ["pwd","otp"]` (the realm's plan-web client has the `amr` mapper). The API's
//     MFA step-up (MFA_ENFORCEMENT=enforce) accepts a token whose `amr` proves a second factor.
//  2. Keeps the default "Conditional OTP" step: a user with a registered authenticator is always asked for it.
//     Privileged users without one are sent by the web app to `/auth/login?step=mfa-setup`, which asks Keycloak to
//     register one (`kc_action=CONFIGURE_TOTP`).
// The realm export (realm-plan.json) holds the OTP policy, the `plan-platform-ops` role and the `amr` mapper;
// execution configs cannot be expressed there without replacing every built-in flow, hence this script.

const REFERENCES = { 'auth-username-password-form': 'pwd', 'auth-otp-form': 'otp' };

export async function adminToken(origin, env = process.env) {
  const res = await fetch(`${origin}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: env.KEYCLOAK_ADMIN ?? 'admin',
      password: env.KEYCLOAK_ADMIN_PASSWORD ?? 'admin',
    }),
  });
  if (!res.ok) throw new Error(`keycloak admin login failed (HTTP ${res.status})`);
  return (await res.json()).access_token;
}

export async function applyMfaPolicy({ origin, realm = 'plan', token }) {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const base = `${origin}/admin/realms/${realm}`;
  const executions = await (
    await fetch(`${base}/authentication/flows/browser/executions`, { headers })
  ).json();
  if (!Array.isArray(executions)) throw new Error('browser flow executions not readable');
  const applied = [];
  for (const execution of executions) {
    const reference = REFERENCES[execution.providerId];
    if (!reference) continue;
    const config = { 'default.reference.value': reference };
    if (execution.authenticationConfig) {
      const current = await (
        await fetch(`${base}/authentication/config/${execution.authenticationConfig}`, { headers })
      ).json();
      const put = await fetch(`${base}/authentication/config/${execution.authenticationConfig}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ ...current, config: { ...current.config, ...config } }),
      });
      if (!put.ok)
        throw new Error(`could not update ${execution.providerId} config (HTTP ${put.status})`);
    } else {
      const post = await fetch(`${base}/authentication/executions/${execution.id}/config`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ alias: `plan-amr-${reference}`, config }),
      });
      if (!post.ok)
        throw new Error(`could not configure ${execution.providerId} (HTTP ${post.status})`);
    }
    applied.push(execution.providerId);
  }
  for (const id of Object.keys(REFERENCES)) {
    if (!applied.includes(id)) throw new Error(`browser flow has no ${id} execution`);
  }
  return applied;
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
  const token = await adminToken(origin);
  const applied = await applyMfaPolicy({ origin, realm, token });
  console.log(`[mfa-policy] ${realm}: amr references set on ${applied.join(', ')}`);
}
