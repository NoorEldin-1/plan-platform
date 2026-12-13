# Security

Baseline controls from spec p.16, and how each one is implemented and checked (hardening: task 4.8a).

- **Identity**: OIDC via Keycloak; verify issuer, audience, signature, expiry; MFA for privileged roles by policy; secure session cookies and CSRF controls.
- **Tenant isolation**: membership + scoped permission checked in the API; runtime role without BYPASSRLS; RLS with FORCE ROW LEVEL SECURITY; separate migration role (ADR-002).
- **Input/files**: validate input (zod), sanitize rich text, rate limits, file size/type/scan policies, short-lived signed URLs after authorization, recheck access on search and export.
- **OAuth/integration secrets**: state tied to transaction, strict callbacks, PKCE, encrypted tokens, keys in the secret store, redacted logs.
- **Audit**: append-only; record actor, organization, operation, resource, revision, before/after summary, outcome, correlation ID. Restrict exports.
- **External communications**: respect org policy for messages, publishing, AI tool actions; validate webhook signatures.
- **Backups/privacy**: encrypted backups, tested restores, defined retention and deletion.
- **Support access**: explicit, time-limited, scoped, audited.

Rules for contributors: no secrets in the repo (`.env.example` holds placeholders only), demo credentials are local-only and synthetic, never bypass RLS in application code.

## Rate limits

Fixed one-minute windows in Valkey (`plan:rl:*`, one Lua `INCR`+`PEXPIRE`); if Valkey is unreachable the API falls back to a per-process in-memory window and logs a throttled warning. Every refusal is `429` with the standard error body (`code: RATE_LIMITED`, `details.scope`, `details.retryAfterSeconds`) and a `Retry-After` header.

| Bucket | Key | Default / min | Env |
|---|---|---|---|
| Global per IP | client IP | 1200 | `RATE_LIMIT_IP_PER_MINUTE` |
| Per user | user id | 600 | `RATE_LIMIT_USER_PER_MINUTE` |
| Per organization | organization id | 6000 | `RATE_LIMIT_ORG_PER_MINUTE` |
| AI (`@RateLimit('ai')`) | user (or IP) | 30 | `RATE_LIMIT_AI_PER_MINUTE` |
| Exports (`@RateLimit('export')`) | user (or IP) | 10 | `RATE_LIMIT_EXPORT_PER_MINUTE` |
| Invitations | existing invite throttle, now on the shared store | unchanged | unchanged |
| Provider webhooks | existing webhook throttle (4.1), now on the shared store | 300 | `WEBHOOK_RATE_LIMIT_PER_MINUTE` |
| Web sign-in (`/auth/login`, `/auth/callback`) | client IP, in the web proxy | 30 | `WEB_AUTH_RATE_LIMIT_PER_MINUTE` |

- `RATE_LIMIT_ENABLED` defaults on (off only under `NODE_ENV=test`); production refuses to start with it off.
- `/health`, `/ready` and `/metrics` are exempt. `/metrics` stays protected by `METRICS_TOKEN` and is never public.
- The client IP is the socket address unless the request carries `x-plan-client-ip` together with the correct `x-internal-proxy-secret` (`INTERNAL_PROXY_SECRET`, see `apps/api/src/common/client-ip.ts`). A spoofed `X-Forwarded-For` is ignored.
- AI budget refusals (`AI_BUDGET_EXCEEDED`, also 429) are a separate control in the AI gateway.

## Security headers

- **API** (every response class: 2xx, 4xx, 5xx, 429, health): `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, a deny-all CSP (`default-src 'none'; frame-ancestors 'none'`), `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy: same-site`, `Cache-Control: no-store`, no `X-Powered-By`. HSTS when `HSTS_ENABLED=true`, by default in production, or when the request arrived over TLS.
- **Web** (`apps/web/src/proxy.ts`): a per-request CSP nonce (`script-src 'self' 'nonce-…' 'strict-dynamic'`, no `unsafe-inline` for scripts), `frame-ancestors 'none'`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `nosniff`. Extra connect/img origins: `CSP_EXTRA_ORIGINS`; violation reports: `CSP_REPORT_URI`. Static headers are also set in `next.config.ts` (kept equal by a test).

## CSRF

The web session is a cookie; the API accepts bearer tokens only (a request carrying only cookies is `401`, tested). Cookie-authenticated endpoints are the web app's own route handlers and server actions: every non-safe request must come from the app origin (`Origin`, else `Referer`), otherwise `403 CSRF_REJECTED`. Session cookies are `HttpOnly`, `Secure` in production, `SameSite=Lax`.

## MFA for privileged actions

- Keycloak: OTP policy (TOTP, 6 digits, 30 s) and an `amr` mapper on the `plan-web` client; `infrastructure/keycloak/mfa-policy.mjs` sets the step-up levels on the browser flow (password = `pwd`, OTP = `otp`).
- API: `MfaGuard`. With `MFA_ENFORCEMENT=enforce`, a mutating request that needs a permission in `MFA_PRIVILEGED_PERMISSIONS`, or comes from a member with a role in `MFA_PRIVILEGED_ROLES` (default `owner`), must carry an `amr` value in `MFA_ACCEPTED_AMR` (or an `acr` in `MFA_ACCEPTED_ACR`), else `403 MFA_REQUIRED`. Routes marked `@RequireMfa(permission)` are checked on every method.
- Web: `MFA_REQUIRED` sends the user to `/mfa-required`, which offers step-up sign-in (`prompt=login`) or OTP setup (`kc_action=CONFIGURE_TOTP`).
- Default is `off` until production identity is activated (readiness R5, see docs/integrations.md).

## Support access

Operators (realm role `SUPPORT_ACCESS_OPERATOR_ROLE`, default `plan-platform-ops`) request read-only access to one organization with a reason, a scope (read permissions only) and a duration. An owner or a member with `support_access.manage` approves (MFA step-up), denies or revokes. Grants last at most `SUPPORT_ACCESS_MAX_HOURS` (default 8, hard cap 72, also a database check). While a grant is active:

- the operator can only make safe (GET) requests within the granted scope; anything else is `403 SUPPORT_ACCESS_READ_ONLY` and audited;
- every request is audited as `support_access.use` with the grant id and outcome;
- every member sees a banner in the app.

The worker expires grants (`SUPPORT_ACCESS_EXPIRY_INTERVAL_MS`), writing `support_access.expired`. Table `support_access_grants` is tenant-scoped with FORCE RLS; the worker reaches expired rows only through the `plan_support_access_expire` SECURITY DEFINER function.

## Secrets in logs, errors and audit

- Request logs hold method, route template, status and duration only, never the URL, query, headers or body.
- 5xx bodies are always `Internal server error`; details go to the server log with the correlation id.
- Provider tokens and automation secrets are stored sealed (AES-256-GCM, bound to their row); errors and audit rows hold ids and outcomes, never plaintext.
- Checked by `apps/api/src/common/security/secrets.unit.test.ts` (no log call in API or worker references a credential-bearing value; 5xx bodies do not echo messages), and by gitleaks in CI.

## Token encryption key rotation

Keyrings: `SOCIAL_TOKEN_ENCRYPTION_KEYS` (provider tokens) and `AUTOMATION_SECRET_KEYS` (automation secrets), format `id:base64key,id:base64key`; the first key seals, every key opens.

1. Generate a key (`openssl rand -base64 32`) and put it FIRST: `new:<key>,old:<key>`. Deploy API and worker.
2. New writes use the new key; old blobs still open. Provider tokens are re-sealed on their next refresh; any remaining blob can be re-sealed with `resealIfStale` from `@plan/social-connectors` (a no-op for blobs already on the active key).
3. When no stored blob references the old key id (the key id is the blob prefix), remove the old key and deploy. A missed blob fails loudly (`key … is not configured`), never silently.

Tested in `packages/social-connectors/src/rotation.test.ts`.

## Rich-text and HTML sinks

| Sink | Input | Control | Test |
|---|---|---|---|
| Comment bodies, knowledge pages (API) | Tiptap JSON | `sanitizeRichText` allow-list rebuild | `packages/validation/src/comments/sinks.security.test.ts` |
| Rich-text HTML | sanitized doc | `renderRichTextHtml` escapes every value, `safeHref` | same |
| Web rendering | sanitized doc | `RichView` builds React elements, re-checks links | `apps/web/src/lib/security/sinks.test.tsx` |
| Any other web component | - | raw-HTML APIs forbidden (`dangerouslySetInnerHTML`, `innerHTML`, ...) | same (source scan) |
| Invitation and notification e-mails | names, titles, bodies | `escapeHtml`, `singleLine` | `packages/notifications/src/templates/sinks.security.test.ts` |
| Automation run errors | action messages | `sanitize.ts` strips stacks, SQL, hosts | `automation.unit.test.ts` |

There is no Markdown renderer in the product.

## Supply chain (CI job `security-audit`)

- `node scripts/security/dependency-audit.mjs`: `pnpm audit --prod`, fails on high/critical unless allowlisted in `scripts/security/allowlist.json` (each entry has a reason and an expiry date).
- `node scripts/security/license-check.mjs`: production licenses against the allowed list in the same file.
- gitleaks (`.gitleaks.toml`) over the tree; Trivy over the lockfile and over any Dockerfile image.

## Notes for the reverse proxy (task 4.10)

Application-level headers stay in the apps. The proxy should: terminate TLS and add HSTS; set `x-plan-client-ip` and `x-internal-proxy-secret` (`INTERNAL_PROXY_SECRET`) towards the API and strip client-supplied copies; forward a single trusted `X-Forwarded-For` hop to the web app; add a coarse request limit on `/auth/*` and the webhook paths; never expose `/metrics` publicly.

References: PostgreSQL row security docs; RFC 9700 (OAuth 2.0 Security BCP); OWASP ASVS 4.0.
