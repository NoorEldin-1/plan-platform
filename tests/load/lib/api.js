/* global __ENV */
// k6 helpers for the PLAN load test (task 4.9): password-grant login per identity (Keycloak, the E2E stack's dev-only
// direct access grant), token refresh before expiry, and tagged API calls. Every request is tagged `kind` = read |
// write so the thresholds in main.js can hold reads and writes to their own documented targets.
import http from 'k6/http';
import exec from 'k6/execution';

export const API = __ENV.API_URL || 'http://localhost:4000';
/** Every API route lives under the global prefix (apps/api app.setup.ts). */
const BASE = `${API}/api/v1`;
export const ISSUER = __ENV.OIDC_ISSUER || 'http://localhost:8080/realms/plan';
export const ORG_ID = __ENV.PERF_ORG_ID;
const CLIENT_ID = __ENV.OIDC_CLIENT_ID || 'plan-web';
const CLIENT_SECRET = __ENV.OIDC_CLIENT_SECRET || 'plan-web-dev-secret';
const PASSWORD = __ENV.PERF_PASSWORD || 'PerfPassw0rd!';

const pad = (n) => String(n).padStart(2, '0');
/** One owner identity per VU: idInTest is unique across all scenarios (see VU_OWNERS in scripts/perf/lib.mjs). */
export const ownerEmail = () => `perf-vu-${pad(exec.vu.idInTest)}@orga.test`;
export const approverEmail = () => `perf-approver-${pad(1 + (exec.vu.idInTest % 5))}@orga.test`;

const sessions = {};

function login(email) {
  const res = http.post(
    `${ISSUER}/protocol/openid-connect/token`,
    {
      grant_type: 'password',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      username: email,
      password: PASSWORD,
      scope: 'openid email profile',
    },
    { tags: { kind: 'auth', name: 'keycloak token' } },
  );
  if (res.status !== 200)
    exec.test.abort(`login failed for ${email}: HTTP ${res.status} ${res.body}`);
  const body = res.json();
  return { token: body.access_token, expiresAt: Date.now() + (body.expires_in - 30) * 1000 };
}

function token(email) {
  const s = sessions[email];
  if (s && s.expiresAt > Date.now()) return s.token;
  sessions[email] = login(email);
  return sessions[email].token;
}

function headers(email) {
  return {
    authorization: `Bearer ${token(email)}`,
    'x-org-id': ORG_ID,
    'content-type': 'application/json',
  };
}

/**
 * `name` groups URLs with ids into one metric series (k6 `name` tag). `expect` lists the statuses that are a correct
 * answer for this call (e.g. 409 for a lost optimistic-concurrency race); anything else counts as a failed request.
 */
export function get(email, path, name, expect = [200]) {
  return http.get(`${BASE}${path}`, {
    headers: headers(email),
    tags: { kind: 'read', name },
    responseCallback: http.expectedStatuses(...expect),
  });
}

export function send(method, email, path, body, name, expect = [200, 201]) {
  return http.request(method, `${BASE}${path}`, body === undefined ? null : JSON.stringify(body), {
    headers: headers(email),
    tags: { kind: 'write', name },
    responseCallback: http.expectedStatuses(...expect),
  });
}

/** Deterministic per-VU pick (no Math.random: two runs walk the same rows). */
export function pick(list, salt = 0) {
  if (!list.length) return undefined;
  const i = (exec.vu.idInTest * 7919 + exec.vu.iterationInScenario * 104729 + salt) % list.length;
  return list[i];
}
