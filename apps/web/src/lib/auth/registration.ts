/**
 * Whether self-registration is offered (`AUTH_REGISTRATION_ENABLED=true`). It must match the identity provider's own
 * switch (the realm's "User registration"): the "Create an account" links only exist while this is on, so the web app
 * never sends a visitor to a Keycloak "registration not allowed" page. Off unless set (production keeps it off until
 * the realm has SMTP and sign-up is deliberately opened; the dev realm and the CI stack turn it on).
 */
export function isRegistrationEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const value = env.AUTH_REGISTRATION_ENABLED?.trim().toLowerCase();
  return value === 'true' || value === '1';
}
