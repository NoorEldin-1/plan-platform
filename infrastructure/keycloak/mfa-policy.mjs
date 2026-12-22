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
//     user holding `plan-mfa-required` (through plan-owner, plan-admin or plan-finance). Built-in flows cannot be
//     changed, so a copy of the browser flow (`plan-browser-mfa`) is made and bound as the realm's browser flow;
//     without `enforce` the built-in flow is bound again. In the copy, a conditional subflow
//     "PLAN - Required second factor" (Condition - user role -> OTP Form) runs for those users: one with an
//     authenticator is asked for it, one without must register one before the sign-in completes. The default
//     "Conditional OTP" step gets a negated role condition so nobody is asked twice. Idempotent either way.
// The realm export (realm-plan.json) holds the OTP policy, the `plan-platform-ops` role and the `amr` mapper;
// execution configs cannot be expressed there without replacing every built-in flow, hence this script.

const REFERENCES = { 'auth-username-password-form': 'pwd', 'auth-otp-form': 'otp' };

/**
 * How long after the step a token may still carry its reference. Keycloak's default is 0 seconds: a token issued in
 * the clock second after the code was accepted loses `otp`, so a correct sign-in was at times refused with
 * MFA_REQUIRED. One minute covers the redirect back and the token exchange, and no more.
 */
export const REFERENCE_MAX_AGE_SECONDS = 60;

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

export async function applyMfaPolicy({ origin, realm = 'plan', token, flow = 'browser' }) {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const base = `${origin}/admin/realms/${realm}`;
  const executions = await (
    await fetch(`${base}/authentication/flows/${encodeURIComponent(flow)}/executions`, { headers })
  ).json();
  if (!Array.isArray(executions)) throw new Error('browser flow executions not readable');
  const applied = [];
  for (const execution of executions) {
    const reference = REFERENCES[execution.providerId];
    if (!reference) continue;
    const config = {
      'default.reference.value': reference,
      'default.reference.maxAge': String(REFERENCE_MAX_AGE_SECONDS),
    };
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
        body: JSON.stringify({
          alias: `plan-amr-${reference}-${execution.id.slice(0, 8)}`,
          config,
        }),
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
/** Built-in flows cannot be changed: enforcement binds a copy of the browser flow instead. */
export const ENFORCED_FLOW = 'plan-browser-mfa';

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
    if (!res.ok)
      throw new Error(`${method} ${path} failed (HTTP ${res.status}): ${await res.text()}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };
  const bind = (alias) => call('PUT', '', { realm, browserFlow: alias });

  if (!enforce) {
    // Back to the built-in browser flow (the copy stays, unused).
    await bind('browser');
    return;
  }

  const flowPath = `/authentication/flows/${encodeURIComponent(ENFORCED_FLOW)}`;
  const flows = await call('GET', '/authentication/flows');
  if (!flows.some((f) => f.alias === ENFORCED_FLOW)) {
    await call('POST', '/authentication/flows/browser/copy', { newName: ENFORCED_FLOW });
  }
  const read = async () => withParents(await call('GET', `${flowPath}/executions`), ENFORCED_FLOW);
  // `parent` is ours (withParents), not part of Keycloak's representation.
  const setRequirement = ({ parent: _parent, ...execution }, requirement) =>
    call('PUT', `${flowPath}/executions`, { ...execution, requirement });
  const configure = (id, alias, negate) =>
    call('POST', `/authentication/executions/${id}/config`, {
      alias,
      config: { condUserRole: MFA_ROLE, negate: String(negate) },
    });

  let list = await read();
  // The copied conditional OTP subflow: the subflow that holds an OTP form, other than ours.
  const builtInOtp = list.find(
    (e) => e.providerId === 'auth-otp-form' && e.parent !== REQUIRED_SUBFLOW,
  );
  if (!builtInOtp) throw new Error('browser flow has no OTP form');
  const builtIn = builtInOtp.parent;
  const forms = list.find((e) => e.authenticationFlow && e.displayName === builtIn)?.parent;
  if (!forms) throw new Error('conditional OTP subflow not found');

  if (!list.some((e) => e.parent === builtIn && e.providerId === 'conditional-user-role')) {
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
  if (!list.some((e) => e.authenticationFlow && e.displayName === REQUIRED_SUBFLOW)) {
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
  }
  // amr references on every password and OTP form of the copy (ours included), then use it for browser sign-in.
  await applyMfaPolicy({ origin, realm, token, flow: ENFORCED_FLOW });
  await bind(ENFORCED_FLOW);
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
