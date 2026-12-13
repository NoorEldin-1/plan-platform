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
- TODO(4.5): search scale limits and Meilisearch status.
- TODO(4.4): AI feature limits (summaries, suggestions).
- TODO(4.2): automation builder UI limits.
- TODO(4.6b): admin and integrations screen limits.
- TODO(4.8a): security limits. TODO(4.8b): penetration test residual risks.
- TODO(4.9): performance envelope and tested volumes.
- TODO(4.11): backup and recovery objectives actually measured.
