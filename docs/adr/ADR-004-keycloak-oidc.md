# ADR-004: Keycloak OIDC authentication

Status: Accepted. Date: 2026-12-10.

## Context
The spec requires OIDC sign-in, SSO and MFA support, multi-organization users, and request-time membership checks.

## Decision
- Keycloak realm `plan`; clients `plan-web` (confidential) and `plan-api` (audience). Local realm imported from `infrastructure/`.
- API verifies issuer, audience, signature, and expiry. Identities map by issuer + subject to `users`.
- Web uses secure session cookies with CSRF controls.
- The selected organization membership is validated on every request; suspension or removal revokes access for that org immediately (identity alone grants nothing).
- MFA for privileged roles is a Keycloak policy (task 4.8). Production identity details are pending (R5).

## Consequences
Authorization stays in PLAN (memberships, grants), authentication in Keycloak. Adds a service to run locally and in production.

## Amendment (task 1.7): identity mapping and web session
- API: `@plan/auth` verifies bearer tokens from OIDC discovery (RS256/ES256 only, `iss`, `aud`=`plan-api`, `exp`, `nbf`, 5 s skew). A global guard maps `(issuer, subject)` to `users`; unknown identities are created on first login.
- Linking to a seeded user (provisional row): only when the token's email is verified, the row has no real identity yet (`oidc_subject` equals its own id, same issuer), and exactly one row matches. The update is compare-and-set so two concurrent first logins cannot both claim it. Unverified email never links; it creates a separate user.
- Organization comes from `X-Org-Id`, validated against `memberships` under tenant context on every request. Non-member and non-existent organizations both return 403 `NOT_A_MEMBER` (existence is not leaked); suspended returns 403; missing header on an org-scoped route returns 400. Routes are org-scoped by default; `@Public` and `@IdentityOnly` opt out.
- Web: confidential client, code + PKCE (S256), `state`, `nonce`, RFC 9207 `iss` check. The session is an encrypted (JWE, key derived from `SESSION_SECRET`) httpOnly SameSite=Lax cookie, `__Host-` prefixed and Secure in production. Tokens never reach the browser. State-changing requests need a same-origin check plus an HMAC CSRF token. Suspension takes effect on the next request because the API re-checks membership each time.
- Not covered here: rate limiting and security headers (task 4.8), MFA policy (task 4.8). CI's e2e job does not start Keycloak/API, so `tests/e2e/auth` skips itself there; run it locally with the dev stack up.
