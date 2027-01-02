import { readFileSync } from 'node:fs';
import { SEED } from '@plan/database';
import { describe, expect, it } from 'vitest';

interface Realm {
  users: {
    id?: string;
    username: string;
    email: string;
    emailVerified?: boolean;
    enabled?: boolean;
  }[];
  clients: {
    clientId: string;
    defaultClientScopes?: string[];
    publicClient?: boolean;
    bearerOnly?: boolean;
    protocolMappers?: { protocolMapper: string; config: Record<string, string> }[];
  }[];
  clientScopes?: unknown[];
}

const realm = JSON.parse(
  readFileSync(
    new URL('../../../../infrastructure/keycloak/realm-plan.json', import.meta.url),
    'utf8',
  ),
) as Realm;

/** Client-portal e2e identity (task 3.11): the spec creates its provisional user and membership. */
const E2E_ONLY_IDENTITIES = ['clienta@orga.test'];

describe('Keycloak realm import vs. seed data', () => {
  it('gives every seeded user the fixed seed UUID as Keycloak id (= token subject)', () => {
    for (const seeded of SEED.users) {
      const kc = realm.users.find((u) => u.email.toLowerCase() === seeded.email);
      expect(kc, seeded.email).toBeDefined();
      expect(kc!.id).toBe(seeded.id);
    }
  });

  it('has no realm user without a seeded counterpart (and vice versa), except the declared e2e-only identities', () => {
    const seeded: string[] = SEED.users.map((u) => u.email);
    const extra = realm.users.map((u) => u.email.toLowerCase()).filter((e) => !seeded.includes(e));
    // Identities that a Playwright spec provisions itself (user + membership rows), so they must stay out of the seed.
    expect(extra.sort()).toEqual([...E2E_ONLY_IDENTITIES].sort());
    for (const email of seeded) {
      expect(
        realm.users.some((u) => u.email.toLowerCase() === email),
        email,
      ).toBe(true);
    }
  });

  it('issues verified e-mail addresses, which the API requires for account linking', () => {
    expect(realm.users.every((u) => u.emailVerified === true && u.enabled === true)).toBe(true);
  });

  it('adds the plan-api audience to access tokens of the confidential web client', () => {
    const web = realm.clients.find((c) => c.clientId === 'plan-web');
    expect(web?.publicClient).toBe(false);
    const mapper = web?.protocolMappers?.find((m) => m.protocolMapper === 'oidc-audience-mapper');
    expect(mapper?.config['included.client.audience']).toBe('plan-api');
    expect(mapper?.config['access.token.claim']).toBe('true');
  });

  it('has a public PKCE client for MCP clients that issues plan-api tokens (no direct grants)', () => {
    for (const file of ['realm-plan.json', 'realm-prod.json']) {
      const r = JSON.parse(
        readFileSync(
          new URL(`../../../../infrastructure/keycloak/${file}`, import.meta.url),
          'utf8',
        ),
      ) as {
        clients: (Realm['clients'][number] & {
          consentRequired?: boolean;
          directAccessGrantsEnabled?: boolean;
          redirectUris?: string[];
          attributes?: Record<string, string>;
        })[];
      };
      const mcp = r.clients.find((c) => c.clientId === 'plan-mcp');
      expect(mcp?.publicClient, file).toBe(true);
      expect(mcp?.directAccessGrantsEnabled, file).toBe(false);
      // The person allows the app on a page of its own, and the connection ends after 30 days.
      expect(mcp?.consentRequired, file).toBe(true);
      expect(mcp?.attributes?.['client.offline.session.max.lifespan'], file).toBe('2592000');
      expect(mcp?.attributes?.['pkce.code.challenge.method'], file).toBe('S256');
      expect(mcp?.redirectUris, file).toContain('https://claude.ai/api/mcp/auth_callback');
      expect(mcp?.redirectUris, file).toContain('https://agent.meta.ai/api/hatch/oauth/callback');
      // Loopback redirects (RFC 8252) for Claude Code, Claude Desktop and MCP Inspector, in BOTH realms (VIDEO-2).
      expect(mcp?.redirectUris, file).toEqual(
        expect.arrayContaining(['http://127.0.0.1/*', 'http://localhost/*']),
      );
      const mapper = mcp?.protocolMappers?.find((m) => m.protocolMapper === 'oidc-audience-mapper');
      expect(mapper?.config['included.client.audience'], file).toBe('plan-api');
    }
  });

  it('keeps the built-in client scopes: defining `clientScopes` would make Keycloak skip them (no profile/email, no sub)', () => {
    expect(realm.clientScopes).toBeUndefined();
    const web = realm.clients.find((c) => c.clientId === 'plan-web');
    // `basic` carries the `sub` claim in Keycloak 26; `profile`/`email` are requested by the web app.
    expect(web?.defaultClientScopes).toEqual(expect.arrayContaining(['basic', 'profile', 'email']));
  });
});
