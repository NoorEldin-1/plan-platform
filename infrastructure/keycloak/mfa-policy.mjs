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
//  3. With `enforce` (MFA_ENFORCEMENT=enforce, off by default until readiness R5): REQUIRES a second factor of every
//     user holding `plan-mfa-required` (through plan-owner, plan-admin or plan-finance). A conditional subflow
//     "PLAN - Required second factor" (Condition - user role -> OTP Form) runs for those users: one with an
//     authenticator is asked for it, one without must register one before the sign-in completes. The default
//     "Conditional OTP" step gets a negated role condition so nobody is asked twice. Without `enforce` both
//     changes are removed again (idempotent either way).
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

/** Realm role whose holders must use a second factor (composite of plan-owner, plan-admin, plan-finance). */
export const MFA_ROLE = 'plan-mfa-required';
export const REQUIRED_SUBFLOW = 'PLAN - Required second factor';

/** The browser flow as a list, each entry with the alias of the subflow it belongs to (`parent`). */
function withParents(executions, topAlias) {
  const stack = [{ level: -1, alias: topAlias }];
  return executions.map((e) => {
    while (stack.length > 1 && stack[stack.length - 1].level >= e.level) stack.pop();
    const entry = { ...e, parent: stack[stack.length - 1].alias };
    if (e.authenticationFlow) stack.push({ level: e.level, alias: e.displayName });
    return entry;
  });
}

export async function applyRequiredSecondFactor({ origin, realm = 'plan', token, enforce }) {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const base = `${origin}/admin/realms/${realm}`;
  const call = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new Error(`${method} ${path} failed (HTTP ${res.status})`);
    return res.status === 204 || res.status === 201 ? null : res.json();
  };
  const read = async () =>
    withParents(await call('GET', '/authentication/flows/browser/executions'), 'browser');
  const setRequirement = (execution, requirement) =>
    call('PUT', '/authentication/flows/browser/executions', { ...execution, requirement });
  const configure = (id, alias, negate) =>
    call('POST', `/authentication/executions/${id}/config`, {
      alias,
      config: { condUserRole: MFA_ROLE, negate: String(negate) },
    });

  let list = await read();
  // The built-in conditional OTP subflow: the subflow that holds an OTP form, other than ours.
  const builtInOtp = list.find(
    (e) => e.providerId === 'auth-otp-form' && e.parent !== REQUIRED_SUBFLOW,
  );
  if (!builtInOtp) throw new Error('browser flow has no OTP form');
  const builtIn = builtInOtp.parent;
  const forms = list.find((e) => e.authenticationFlow && e.displayName === builtIn)?.parent;
  if (!forms) throw new Error('conditional OTP subflow not found');
  const negated = list.find(
    (e) => e.parent === builtIn && e.providerId === 'conditional-user-role',
  );
  const ours = list.find((e) => e.authenticationFlow && e.displayName === REQUIRED_SUBFLOW);

  if (!enforce) {
    if (negated) await call('DELETE', `/authentication/executions/${negated.id}`);
    if (ours) await call('DELETE', `/authentication/executions/${ours.id}`);
    return;
  }

  if (!negated) {
    await call(
      'POST',
      `/authentication/flows/${encodeURIComponent(builtIn)}/executions/execution`,
      {
        provider: 'conditional-user-role',
      },
    );
    list = await read();
    const added = list.find(
      (e) => e.parent === builtIn && e.providerId === 'conditional-user-role',
    );
    await setRequirement(added, 'REQUIRED');
    await configure(added.id, 'plan-not-mfa-required', true);
  }
  if (!ours) {
    await call('POST', `/authentication/flows/${encodeURIComponent(forms)}/executions/flow`, {
      alias: REQUIRED_SUBFLOW,
      type: 'basic-flow',
      provider: 'registration-page-form',
      description: 'Second factor required for privileged users (task 4.8a)',
    });
    const sub = encodeURIComponent(REQUIRED_SUBFLOW);
    await call('POST', `/authentication/flows/${sub}/executions/execution`, {
      provider: 'conditional-user-role',
    });
    await call('POST', `/authentication/flows/${sub}/executions/execution`, {
      provider: 'auth-otp-form',
    });
    list = await read();
    const flow = list.find((e) => e.authenticationFlow && e.displayName === REQUIRED_SUBFLOW);
    await setRequirement(flow, 'CONDITIONAL');
    const condition = list.find(
      (e) => e.parent === REQUIRED_SUBFLOW && e.providerId === 'conditional-user-role',
    );
    const otp = list.find((e) => e.parent === REQUIRED_SUBFLOW && e.providerId === 'auth-otp-form');
    await setRequirement(condition, 'REQUIRED');
    await configure(condition.id, 'plan-mfa-required', false);
    await setRequirement(otp, 'REQUIRED');
    // Same amr reference as the built-in OTP form, so the API sees `otp` in the token.
    await call('POST', `/authentication/executions/${otp.id}/config`, {
      alias: 'plan-amr-otp-required',
      config: { 'default.reference.value': 'otp' },
    });
  }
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
  const enforce = (process.env.MFA_ENFORCEMENT ?? 'off').trim().toLowerCase() === 'enforce';
  await applyRequiredSecondFactor({ origin, realm, token, enforce });
  console.log(
    `[mfa-policy] ${realm}: second factor ${enforce ? 'REQUIRED' : 'not required'} for ${MFA_ROLE}`,
  );
}
