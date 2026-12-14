# Known Limitations

Status: in progress; completed when Phase 4 closes. Each item names its source so a reader can judge the impact.

- Live provider checks: social providers, external LLM providers, real e-mail transport and alert routes are verified only against local test doubles. Capabilities stay `not_verified` until the owner supplies credentials and a live check passes (see the readiness register in `docs/integrations.md`).
- AI budget is a soft cap. Token counts for a request are estimated before the call, and the estimate can undercount non-Latin text such as Arabic. Treat the monthly budget as a guard rail, not a billing limit.
- Embeddings are fixed at 768 dimensions. A provider whose embedding model returns another size is refused.
- Automation schedules use 5-field cron in UTC with a minimum interval of 5 minutes.
- Automation outbound HTTP reaches only approved https destinations; private addresses, redirects and bodies over 64 KB are refused by design.
- Social inbox and some provider features (LinkedIn organizations, Instagram carousels, inbox for providers other than Facebook, Instagram and YouTube, provider webhooks) are deferred until live checks.
- Delivery is at-least-once (outbox plus BullMQ); consumers are idempotent but a notification can arrive late after a queue outage.
- Temporal is not used; long-running durable workflows rely on the database-backed automation and approval engines (ADR-006).
- Search: PostgreSQL full-text search is the default. Meilisearch is optional, per tenant (flag `search.meilisearch` plus `MEILISEARCH_URL`); it was verified in CI against a service container only, not at production scale or on a hosted instance. Snippets come from the index and can lag; titles and permissions always come from the database. PostgreSQL answers while an index is being built.
- AI: results depend on the configured provider; the built-in mock provider only returns fixed text. Meeting summaries take pasted notes, not audio. The budget is a soft cap (token estimates can undercount non-Latin text). Proposals expire after 30 minutes and are re-checked against the current version of their target when applied.
- Automation: schedules use 5-field cron in UTC, at least 5 minutes apart; outbound HTTP goes only to destinations an administrator approved; there is no visual flow editor beyond trigger, conditions and an ordered list of actions.
- Admin screens: The integration owner is set in the environment, not editable in the UI. Integration status for webhooks needs `automation.read`.
- Security: see `security.md` (Known limitations): rate limits multiply per instance while Valkey is down, and stale encryption keys are re-sealed one blob at a time. The penetration suite covers the API, RLS, realtime and jobs; it does not cover the identity provider's own pages or the reverse proxy.
- Performance: measured on one GitHub-hosted runner with 500 members, 2,000 projects, 200,000 tasks and 1,000,000 audit rows in the largest organization at about 47 requests/s (`performance.md`). Larger organizations have not been measured. Reads met the p95 target of 300 ms in one of three runs: global search over tasks scans 200,000 rows with ILIKE (no index is usable under row-level security), about 400 ms on average. Serving task search from Meilisearch for large organizations is the open fix.
- Backup and recovery: RPO 24 h and RTO 2 h are proposed targets (owner decision R8); the restore drill is measured in CI on a small dataset, not on production volume. Offsite backup stays READY-PENDING until the owner provides the bucket (`integrations.md`).
