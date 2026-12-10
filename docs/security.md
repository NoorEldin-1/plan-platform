# Security

Baseline controls from spec p.16.

- **Identity**: OIDC via Keycloak; verify issuer, audience, signature, expiry; MFA for privileged roles by policy; secure session cookies and CSRF controls.
- **Tenant isolation**: membership + scoped permission checked in the API; runtime role without BYPASSRLS; RLS with FORCE ROW LEVEL SECURITY; separate migration role (ADR-002).
- **Input/files**: validate input (zod), sanitize rich text, rate limits, file size/type/scan policies, short-lived signed URLs after authorization, recheck access on search and export.
- **OAuth/integration secrets**: state tied to transaction, strict callbacks, PKCE, encrypted tokens, keys in the secret store, redacted logs.
- **Audit**: append-only; record actor, organization, operation, resource, revision, before/after summary, outcome, correlation ID. Restrict exports.
- **External communications**: respect org policy for messages, publishing, AI tool actions; validate webhook signatures.
- **Backups/privacy**: encrypted backups, tested restores, defined retention and deletion.
- **Support access**: explicit, time-limited, scoped, audited.

Rules for contributors: no secrets in the repo (`.env.example` holds placeholders only), demo credentials are local-only and synthetic, never bypass RLS in application code.

References: PostgreSQL row security docs; RFC 9700 (OAuth 2.0 Security BCP).
