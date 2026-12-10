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

describe('Keycloak realm import vs. seed data', () => {
  it('gives every seeded user the fixed seed UUID as Keycloak id (= token subject)', () => {
    for (const seeded of SEED.users) {
      const kc = realm.users.find((u) => u.email.toLowerCase() === seeded.email);
      expect(kc, seeded.email).toBeDefined();
      expect(kc!.id).toBe(seeded.id);
    }
  });

  it('has no realm user without a seeded counterpart (and vice versa)', () => {
    expect(realm.users.map((u) => u.email.toLowerCase()).sort()).toEqual(
      SEED.users.map((u) => u.email).sort(),
    );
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

  it('keeps the built-in client scopes: defining `clientScopes` would make Keycloak skip them (no profile/email, no sub)', () => {
    expect(realm.clientScopes).toBeUndefined();
    const web = realm.clients.find((c) => c.clientId === 'plan-web');
    // `basic` carries the `sub` claim in Keycloak 26; `profile`/`email` are requested by the web app.
    expect(web?.defaultClientScopes).toEqual(expect.arrayContaining(['basic', 'profile', 'email']));
  });
});
