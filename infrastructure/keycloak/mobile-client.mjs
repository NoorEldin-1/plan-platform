// Creates or updates the `plan-mobile` client: a PUBLIC OIDC client for the native mobile app (authorization code +
// PKCE S256, no client secret, no password grant). Its access tokens carry the `plan-api` audience, so the app calls
// the same REST API and opens the same realtime socket as the web app. Idempotent.
//
//   node infrastructure/keycloak/mobile-client.mjs [--url http://localhost:8081] [--realm plan]
//        [--redirect com.autoaimagix.plan:/oauth2redirect]
//   (admin credentials: KEYCLOAK_ADMIN / KEYCLOAK_ADMIN_PASSWORD)
//
// realm-*.json carry the same client for new installations; this script brings an existing realm in line. The
// redirect URI is the app's custom scheme (its package / bundle id); change it with --redirect when the app id differs.
import { adminToken } from './mfa-policy.mjs';

export const DEFAULT_REDIRECT = 'com.autoaimagix.plan:/oauth2redirect';

/** The client representation (the realm files hold the same one). */
export function mobileClient(redirect = DEFAULT_REDIRECT) {
  if (
    !/^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+:\/[A-Za-z0-9/_-]*$/.test(redirect) ||
    redirect.includes('*')
  )
    throw new Error(
      `--redirect must be an exact custom-scheme URI like ${DEFAULT_REDIRECT} (got ${redirect})`,
    );
  return {
    clientId: 'plan-mobile',
    name: 'Plane Mobile',
    enabled: true,
    protocol: 'openid-connect',
    publicClient: true,
    bearerOnly: false,
    standardFlowEnabled: true,
    implicitFlowEnabled: false,
    directAccessGrantsEnabled: false,
    serviceAccountsEnabled: false,
    frontchannelLogout: false,
    fullScopeAllowed: false,
    redirectUris: [redirect],
    webOrigins: [],
    attributes: {
      'pkce.code.challenge.method': 'S256',
      'post.logout.redirect.uris': redirect,
    },
    defaultClientScopes: ['acr', 'profile', 'roles', 'email', 'basic'],
    optionalClientScopes: ['offline_access'],
    protocolMappers: [
      {
        name: 'plan-api-audience',
        protocol: 'openid-connect',
        protocolMapper: 'oidc-audience-mapper',
        consentRequired: false,
        config: {
          'included.client.audience': 'plan-api',
          'id.token.claim': 'false',
          'access.token.claim': 'true',
          'introspection.token.claim': 'true',
        },
      },
    ],
  };
}

export async function applyMobileClient({
  origin,
  realm = 'plan',
  token,
  redirect = DEFAULT_REDIRECT,
}) {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const base = `${origin}/admin/realms/${realm}/clients`;
  const wanted = mobileClient(redirect);
  const found = await (await fetch(`${base}?clientId=plan-mobile`, { headers })).json();
  if (!Array.isArray(found)) throw new Error(`clients of realm ${realm} are not readable`);
  let id = found[0]?.id;
  if (id) {
    // Mappers are managed separately: update the client, then add the audience mapper if it is missing.
    const { protocolMappers, ...client } = wanted;
    const put = await fetch(`${base}/${id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ...found[0], ...client }),
    });
    if (!put.ok) throw new Error(`could not update plan-mobile (HTTP ${put.status})`);
    const mappers = await (
      await fetch(`${base}/${id}/protocol-mappers/models`, { headers })
    ).json();
    for (const m of protocolMappers) {
      if (Array.isArray(mappers) && mappers.some((x) => x.name === m.name)) continue;
      const add = await fetch(`${base}/${id}/protocol-mappers/models`, {
        method: 'POST',
        headers,
        body: JSON.stringify(m),
      });
      if (!add.ok) throw new Error(`could not add mapper ${m.name} (HTTP ${add.status})`);
    }
  } else {
    const post = await fetch(base, { method: 'POST', headers, body: JSON.stringify(wanted) });
    if (!post.ok) throw new Error(`could not create plan-mobile (HTTP ${post.status})`);
    id = (await (await fetch(`${base}?clientId=plan-mobile`, { headers })).json())[0]?.id;
  }
  const current = await (await fetch(`${base}/${id}`, { headers })).json();
  if (
    !current.publicClient ||
    current.directAccessGrantsEnabled ||
    current.redirectUris?.[0] !== redirect
  )
    throw new Error('plan-mobile did not keep its settings');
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
  const redirect = arg('redirect', DEFAULT_REDIRECT);
  const token = await adminToken(origin);
  const result = await applyMobileClient({ origin, realm, token, redirect });
  console.log(
    `[mobile-client] ${realm}: ${result.clientId} public=${result.publicClient} redirect=${result.redirectUris.join(',')}`,
  );
}
