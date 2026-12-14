import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as forgotPassword } from '../../app/forgot-password/route';
import { GET as signup } from '../../app/signup/route';

afterEach(() => vi.unstubAllEnvs());

describe('design routes that belong to the identity provider', () => {
  it('/forgot-password redirects to the Keycloak reset flow through /auth/login', () => {
    const res = forgotPassword(new NextRequest('http://localhost:3000/forgot-password'));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('http://localhost:3000/auth/login?step=reset');
  });

  it('/signup redirects to the Keycloak registration flow while registration is enabled', () => {
    vi.stubEnv('AUTH_REGISTRATION_ENABLED', 'true');
    const res = signup(new NextRequest('http://localhost:3000/signup'));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('http://localhost:3000/auth/login?step=register');
  });

  it('/signup goes to /login while registration is off (the default)', () => {
    const res = signup(new NextRequest('http://localhost:3000/signup'));
    expect(res.headers.get('location')).toBe('http://localhost:3000/login');
  });

  it('uses the configured public origin, not the (proxy-internal) request host', () => {
    vi.stubEnv('AUTH_REGISTRATION_ENABLED', 'true');
    vi.stubEnv('APP_URL', 'https://plan.example.com');
    vi.stubEnv('OIDC_ISSUER', 'https://auth.example.com/realms/plan');
    vi.stubEnv('OIDC_CLIENT_ID', 'plan-web');
    vi.stubEnv('OIDC_CLIENT_SECRET', 's');
    vi.stubEnv('SESSION_SECRET', 'x'.repeat(40));
    const res = signup(new NextRequest('http://0.0.0.0:3000/signup'));
    expect(res.headers.get('location')).toBe('https://plan.example.com/auth/login?step=register');
  });
});
