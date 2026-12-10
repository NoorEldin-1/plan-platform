# Integrations and Readiness Register

Mirror of `PLAN.md` section 7. Each item is fully prepared in code and tested against local doubles; it becomes ACTIVE only after the owner provides input and a live verification passes.

| # | Item | Prepared in | Owner provides | Activation | Status |
|---|---|---|---|---|---|
| R1 | Production/staging server, domain, TLS | 4.10, 4.11 | Server access, domain, DNS | Fill prod env, deploy script, smoke test | READY-PENDING |
| R2 | Social provider apps (9) + app review | 3.4, 3.5 | OAuth IDs/secrets, approved scopes, test accounts | Set env, connect, live check per account type | READY-PENDING |
| R3 | Real email transport | 2.11 | SMTP credentials, sender domain (SPF/DKIM) | Set env, send test | READY-PENDING |
| R4 | External LLM provider keys | 4.3 | API keys + provider policy | Gateway config, AI smoke suite | READY-PENDING |
| R5 | Production identity (Keycloak/SSO, MFA) | 1.7, 4.8 | IdP decision, SSO details | Import prod realm | READY-PENDING |
| R6 | Object storage + backup destination | 2.7, 4.11 | S3 bucket/creds, offsite target | Set env, restore drill | READY-PENDING |
| R7 | Monitoring/alert routes | 4.7 | Alert channels | Configure Alertmanager | READY-PENDING |
| R8 | Business decisions | ADRs | License, hosting jurisdiction, approval thresholds, export roles, work calendars, retention/RTO/RPO | Record in ADR, set config | PENDING DECISION |
| R9 | Provider webhooks | 3.4, 4.1 | Public URL + webhook secrets | Register endpoints, verify signatures | READY-PENDING |

## R8 notes (pending business decisions)
- Project license and distribution model.
- MVP hosting and jurisdiction.
- First supported social account types.
- Moderation and approval thresholds (e.g. budget limit triggering finance/executive step).
- Roles allowed to export reports and audit logs.
- Work calendars and holidays.
- Retention, RTO, and RPO targets.

## Local substitutes
Mailpit (email), mock social provider server, mock LLM gateway (optional Ollama), local Keycloak, SeaweedFS (S3). Capabilities stay `not_verified` until a live check passes.
