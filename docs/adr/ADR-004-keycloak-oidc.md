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
